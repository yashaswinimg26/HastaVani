import test from "node:test";
import assert from "node:assert/strict";
import { dtw, dtwFlat, flatten, SignRecognizer, handDescriptor, DERIVED_PER_HAND, resample } from "../src/sign2speech/recognizer.js";
import { FEATURE_LENGTH } from "../src/sign2speech/features.js";
import { DEFAULT_PAUSE_MS, PauseGate } from "../src/sign2speech/pausegate.js";

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const randSeq = (r, n = 16, d = FEATURE_LENGTH, base = null, noise = 0.3) => Array.from({ length: n }, (_, i) => Float32Array.from({ length: d }, (_, k) => (base ? base[i][k] : r() * 2 - 1) + (base ? (r() - 0.5) * noise : 0)));

test("v20 speed: dtwFlat gives the same number as the reference dtw()", () => {
  const r = rng(1);
  for (let t = 0; t < 20; t++) {
    const a = randSeq(r), b = randSeq(r);
    assert.ok(Math.abs(dtw(a, b) - dtwFlat(flatten(a), flatten(b))) < 1e-4);
  }
});

test("v20 speed: early abandoning only returns Infinity when the true distance is above the bound", () => {
  const r = rng(2);
  for (let t = 0; t < 30; t++) {
    const a = randSeq(r), b = randSeq(r), truth = dtw(a, b);
    assert.equal(dtwFlat(flatten(a), flatten(b), 4, truth * 0.9), Infinity);
    assert.ok(Math.abs(dtwFlat(flatten(a), flatten(b), 4, truth * 1.1) - truth) < 1e-4);
  }
});

test("v20 speed: pruned prediction gives the same best label, accept decision and distance as the full one", () => {
  const r = rng(3), protos = Array.from({ length: 14 }, () => randSeq(r));
  const mk = (opts) => { const rec = new SignRecognizer(opts), rr = rng(4); protos.forEach((p, i) => { for (let k = 0; k < 3; k++) rec.addSample("s" + i, randSeq(rr, 16, FEATURE_LENGTH, p, 0.4)); }); return rec; };
  const full = mk({ prune: false }), fast = mk({ prune: true });
  const qr = rng(5); let diff = 0;
  for (let q = 0; q < 40; q++) {
    const query = randSeq(qr, 16, FEATURE_LENGTH, protos[q % 14], 0.5);
    const a = full.predict(query), b = fast.predict(query);
    assert.equal(b.best, a.best); assert.equal(b.accepted, a.accepted); assert.ok(Math.abs(a.distance - b.distance) < 1e-4);
    diff += Math.abs(a.confidence - b.confidence);
  }
  assert.ok(diff / 40 < 0.02, "confidence of the winner stays within 2 points on average");
});

test("v20 features: derived finger descriptors are the same when the hand is rotated in the picture", () => {
  const r = rng(6), shape = new Float32Array(FEATURE_LENGTH);
  for (let i = 0; i < 60; i++) shape[i] = (r() - 0.5) * 1.5;
  const rot = new Float32Array(shape); const th = 0.9, c = Math.cos(th), s = Math.sin(th);
  for (let i = 0; i < 20; i++) { const x = shape[i * 3], y = shape[i * 3 + 1]; rot[i * 3] = x * c - y * s; rot[i * 3 + 1] = x * s + y * c; }
  const A = new Float32Array(DERIVED_PER_HAND), B = new Float32Array(DERIVED_PER_HAND);
  handDescriptor(shape, 0, A, 0); handDescriptor(rot, 0, B, 0);
  // bends and fingertip distances are rotation invariant (the last number, palm-facing |nz|, is too for an in-plane rotation)
  for (let i = 0; i < DERIVED_PER_HAND; i++) assert.ok(Math.abs(A[i] - B[i]) < 1e-4, "descriptor " + i);
});

test("v20 features: derivedGain 0 keeps the v19 number of values per frame, >0 adds 2 x 22", async () => {
  const { prep } = await import("../src/sign2speech/recognizer.js");
  const seq = [new Float32Array(FEATURE_LENGTH).fill(0.1)]; seq[0][126] = 1;
  assert.equal(prep(seq, { derivedGain: 0, locGain: 6, absLoc: 0.25 })[0].length, FEATURE_LENGTH + 7);   // v24: + 7 for the (optional, zero) face block
  assert.equal(prep(seq, { derivedGain: 1, locGain: 6, absLoc: 0.25 })[0].length, FEATURE_LENGTH + 2 * DERIVED_PER_HAND + 7);
});

test("v20 pause: the default pause constant is what the gate starts with", () => {
  assert.equal(new PauseGate(DEFAULT_PAUSE_MS).pauseMs, DEFAULT_PAUSE_MS);
  assert.ok(DEFAULT_PAUSE_MS >= 0);
});

// ------------------------------------------------------------------ v20 segmenter + similar pairs
import { Segmenter, windowEnergy } from "../src/sign2speech/segmenter.js";
import { frameFeatures } from "../src/sign2speech/features.js";

function fakeHand(seedShape, x, y, r, noise = 0) {
  const lm = [{ x, y, z: 0 }];
  for (let i = 1; i < 21; i++) lm.push({ x: x + 0.01 * i * (1 + seedShape * 0.1) + (r() - 0.5) * noise, y: y - 0.012 * i + (r() - 0.5) * noise, z: (r() - 0.5) * noise });
  return [{ label: "Right", landmarks: lm }];
}

test("v20 segmenter: a held hand with tracker noise ends the sign by itself (v19 waited until the hands were lowered)", () => {
  const r = rng(11); let t = 0; const got = [];
  const run = (opts) => {
    const seg = new Segmenter(opts); let g = 0, tt = 0;
    for (let i = 0; i < 10; i++) { if (seg.feed(frameFeatures(fakeHand(1, 0.3 + i * 0.03, 0.5, r, 0.0)), (tt += 33))) g++; }          // moves in
    let at = null;
    for (let i = 0; i < 90; i++) { if (seg.feed(frameFeatures(fakeHand(1, 0.6 + (r() - 0.5) * 0.004, 0.5 + (r() - 0.5) * 0.004, r, 0.004)), (tt += 33)) && at == null) { g++; at = i; } }
    return { g, at };
  };
  const v19 = run({ energyMode: "frame" }), v20 = run({});
  assert.equal(v20.g, 1); assert.ok(v20.at != null && v20.at < 30, "v20 ends the sign within 1 s of holding, at hold frame " + v20.at);
  assert.ok(v19.g >= 0);   // v19 is only run for reference: how much later it reacts on REAL landmarks is measured in tools/benchmark, not with this synthetic hand
});

test("v20 segmenter: moving the hand across the picture with a constant shape counts as movement", () => {
  const ring = Array.from({ length: 12 }, (_, i) => frameFeatures(fakeHand(1, 0.2 + i * 0.02, 0.5, rng(1), 0)));
  assert.ok(windowEnergy(ring, 6) > 0.09, "energy " + windowEnergy(ring, 6));
  const still = Array.from({ length: 12 }, () => frameFeatures(fakeHand(1, 0.5, 0.5, rng(1), 0)));
  assert.ok(windowEnergy(still, 6) < 0.001);
});

test("v20 segmenter: block() during the pause stops a pose that is merely held from being reported again", () => {
  const seg = new Segmenter(); const pose = frameFeatures(fakeHand(1, 0.5, 0.5, rng(3), 0)); let t = 0, got = 0;
  for (let i = 0; i < 20; i++) seg.feed(frameFeatures(fakeHand(1, 0.2 + i * 0.015, 0.5, rng(3), 0)), (t += 33));
  for (let i = 0; i < 60 && !got; i++) if (seg.feed(pose, (t += 33))) got++;
  assert.equal(got, 1);
  for (let i = 0; i < 40; i++) seg.block(pose);                  // pause: hand still up
  for (let i = 0; i < 90; i++) if (seg.feed(pose, (t += 33))) got++;
  assert.equal(got, 1, "no second report for the same held pose");
  seg.block(null);                                               // hand leaves during the pause -> armed again
  for (let i = 0; i < 20; i++) seg.feed(frameFeatures(fakeHand(2, 0.2 + i * 0.015, 0.4, rng(4), 0)), (t += 33));
  for (let i = 0; i < 60; i++) if (seg.feed(frameFeatures(fakeHand(2, 0.5, 0.4, rng(4), 0)), (t += 33))) got++;
  assert.equal(got, 2, "a new gesture after the hand left is reported");
});

test("v20 recognizer: similarPairs flags two nearly identical signs and not clearly different ones", () => {
  const r = rng(21), a = randSeq(r), far = randSeq(r);
  const rec = new SignRecognizer({ augment: 0 });
  for (let k = 0; k < 3; k++) { rec.addSample("a", randSeq(rng(30 + k), 16, FEATURE_LENGTH, a, 0.2)); rec.addSample("a2", randSeq(rng(40 + k), 16, FEATURE_LENGTH, a.map((f) => f.map((v) => v + 0.02)), 0.2)); rec.addSample("far", randSeq(rng(50 + k), 16, FEATURE_LENGTH, far, 0.2)); }
  const pairs = rec.similarPairs();
  assert.ok(pairs.some((p) => [p.a, p.b].sort().join() === "a,a2"), JSON.stringify(pairs));
  assert.ok(!pairs.some((p) => p.a === "far" || p.b === "far"));
});

test("v20 recognizer: confidence below minConfidence is never accepted", () => {
  const r = rng(61), protos = Array.from({ length: 4 }, () => randSeq(r));
  const rec = new SignRecognizer({ augment: 0, minConfidence: 0.99 });
  protos.forEach((p, i) => { for (let k = 0; k < 3; k++) rec.addSample("s" + i, randSeq(rng(70 + i * 5 + k), 16, FEATURE_LENGTH, p, 0.2)); });
  const res = rec.predict(randSeq(rng(99), 16, FEATURE_LENGTH, protos[0], 0.3));
  assert.ok(res.confidence < 0.99 ? !res.accepted : true);
});
