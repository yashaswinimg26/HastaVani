// Logic tests for the sign -> speech front end, using SYNTHETIC hand landmarks (no camera, no MediaPipe).
// They prove the feature / segmenter / recogniser code behaves; they do NOT prove accuracy on real signers.
import test from "node:test";
import assert from "node:assert/strict";
import { frameFeatures, FEATURE_LENGTH, motionEnergy } from "../src/sign2speech/features.js";
import { Segmenter } from "../src/sign2speech/segmenter.js";
import { SignRecognizer, resample, dtw } from "../src/sign2speech/recognizer.js";

// deterministic pseudo random
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

/** A fake hand: 21 points whose finger-curl pattern depends on `shape`, wrist at (cx,cy). */
function fakeHand(shape, cx, cy, label = "Right", r = rng(1), noise = 0.004, scale = 1) {
  const lm = [{ x: cx, y: cy, z: 0 }];
  for (let f = 0; f < 5; f++) {
    const curl = shape[f] ?? 0;
    for (let j = 0; j < 4; j++) {
      const len = 0.045 * scale * (j + 1) * (1 - 0.8 * curl * (j / 3));
      const ang = (f - 2) * 0.22 + curl * 0.9 * (j / 3);
      lm.push({ x: cx + Math.sin(ang) * len + (r() - 0.5) * noise, y: cy - Math.cos(ang) * len * (1 - 0.5 * curl) + (r() - 0.5) * noise, z: -0.01 * scale * curl * j + (r() - 0.5) * noise });
    }
  }
  return { landmarks: lm, label };
}

/** A sign = hand shape + a path for the wrist; returns frames of features. */
function signSequence(shape, path, seed, n = 24, label = "Right") {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const [x, y] = path(t);
    out.push(frameFeatures([fakeHand(shape, x + (r() - 0.5) * 0.01, y + (r() - 0.5) * 0.01, label, r, 0.004, 1 + (r() - 0.5) * 0.1)]));
  }
  return out;
}
const SIGNS = {
  hello: { shape: [0, 0, 0, 0, 0], path: (t) => [0.3 + 0.35 * t, 0.35] },        // open hand moving right
  yes: { shape: [1, 1, 1, 1, 0.3], path: (t) => [0.5, 0.3 + 0.25 * Math.sin(t * Math.PI)] }, // fist nodding
  you: { shape: [1, 0, 1, 1, 1], path: (t) => [0.5, 0.5 - 0.1 * t] },            // point
};

test("features: length, null when no hands, scale and position invariance of the hand shape", () => {
  assert.equal(frameFeatures([]), null);
  const a = frameFeatures([fakeHand([0, 1, 0, 0, 0], 0.3, 0.5, "Right", rng(3), 0, 1)]);
  const b = frameFeatures([fakeHand([0, 1, 0, 0, 0], 0.7, 0.2, "Right", rng(3), 0, 1.8)]);
  assert.equal(a.length, FEATURE_LENGTH);
  let maxd = 0;
  for (let i = 0; i < 60; i++) maxd = Math.max(maxd, Math.abs(a[i] - b[i])); // v21: a lone hand is always slot 0
  assert.ok(maxd < 1e-4, "shape should not depend on size/position, diff " + maxd);
  assert.ok(Math.abs(a[120] - b[120]) > 0.3, "location features must differ");
});

test("features: two hands fill both slots and the wrist-to-wrist vector", () => {
  const f = frameFeatures([fakeHand([0, 0, 0, 0, 0], 0.3, 0.5, "Left"), fakeHand([1, 1, 1, 1, 1], 0.6, 0.5, "Right")]);
  assert.equal(f[FEATURE_LENGTH - 2], 1);
  assert.equal(f[FEATURE_LENGTH - 1], 1);
  assert.ok(f[124] > 1, "right wrist is to the right of left wrist");
});

test("resample keeps endpoints; dtw is 0 for identical and small for time-stretched copies", () => {
  const s = signSequence(SIGNS.hello.shape, SIGNS.hello.path, 5, 24);
  const r = resample(s, 16);
  assert.equal(r.length, 16);
  assert.deepEqual(Array.from(r[0]), Array.from(s[0]));
  assert.deepEqual(Array.from(r[15]), Array.from(s[23]));
  assert.equal(dtw(r, r), 0);
  const slow = resample(signSequence(SIGNS.hello.shape, SIGNS.hello.path, 5, 48), 16);
  const other = resample(signSequence(SIGNS.yes.shape, SIGNS.yes.path, 5, 24), 16);
  assert.ok(dtw(r, slow) < dtw(r, other) * 0.5);
});

function trained() {
  const rec = new SignRecognizer();
  for (const [name, s] of Object.entries(SIGNS)) for (let k = 0; k < 3; k++) rec.addSample(name, signSequence(s.shape, s.path, 100 + k, 20 + k * 4));
  return rec;
}

test("recogniser: 3 examples per sign -> new noisy repetitions are recognised, different speeds included", () => {
  const rec = trained();
  let ok = 0, total = 0;
  for (const [name, s] of Object.entries(SIGNS)) {
    for (let k = 0; k < 8; k++) {
      const p = rec.predict(signSequence(s.shape, s.path, 900 + k, 16 + (k % 4) * 8));
      total++;
      if (p.accepted && p.label === name) ok++;
    }
  }
  assert.equal(ok, total, `${ok}/${total} recognised`);
});

test("recogniser: an untaught gesture is rejected (unknown), not forced into the nearest label", () => {
  const rec = trained();
  const weird = signSequence([0.5, 1, 0, 1, 0.5], (t) => [0.2 + 0.6 * Math.sin(t * 9), 0.8 - 0.5 * t], 77, 24);
  const p = rec.predict(weird);
  assert.equal(p.accepted, false);
  assert.equal(p.label, null);
});

test("recogniser: empty model says so; JSON round trip predicts identically", () => {
  assert.equal(new SignRecognizer().predict(signSequence([0, 0, 0, 0, 0], SIGNS.hello.path, 1)).accepted, false);
  const rec = trained();
  const rec2 = SignRecognizer.fromJSON(JSON.parse(JSON.stringify(rec.toJSON())));
  const q = signSequence(SIGNS.you.shape, SIGNS.you.path, 321, 22);
  assert.equal(rec.predict(q).label, rec2.predict(q).label);
  assert.throws(() => SignRecognizer.fromJSON({ format: "other" }));
});

test("segmenter: movement then hands leaving gives ONE segment; short flicker gives none", () => {
  const seg = new Segmenter();
  const frames = signSequence(SIGNS.hello.shape, SIGNS.hello.path, 3, 30);
  let t = 0, got = [];
  for (const f of frames) { const r = seg.feed(f, (t += 33)); if (r) got.push(r); }
  for (let i = 0; i < 30; i++) { const r = seg.feed(null, (t += 33)); if (r) got.push(r); }
  assert.equal(got.length, 1);
  assert.equal(got[0].length, 30);
  const s2 = new Segmenter();
  const flick = signSequence(SIGNS.hello.shape, SIGNS.hello.path, 3, 3);
  let t2 = 0, n = 0;
  for (const f of flick) if (s2.feed(f, (t2 += 33))) n++;
  for (let i = 0; i < 30; i++) if (s2.feed(null, (t2 += 33))) n++;
  assert.equal(n, 0);
});

test("segmenter: a held pose ends the sign by itself once, and is not reported again while still held", () => {
  const seg = new Segmenter();
  const pose = frameFeatures([fakeHand([1, 0, 0, 1, 1], 0.5, 0.5, "Right", rng(9), 0)]);
  let t = 0, got = [];
  // move in, then hold for ~4 s
  for (const f of signSequence([1, 0, 0, 1, 1], () => [0.5, 0.5], 4, 5)) { const r = seg.feed(f, (t += 33)); if (r) got.push(r); }
  for (let i = 0; i < 120; i++) { const r = seg.feed(pose, (t += 33)); if (r) got.push(r); }
  assert.equal(got.length, 1, "held pose must be reported once");
  assert.ok(got[0].length <= 5 + 2 * 6 + 6 + 3, "trailing hold trimmed (window mode needs 2 x win frames to see the hand settle), length " + got[0].length);
});

test("motionEnergy: identical frames -> 0", () => {
  const f = frameFeatures([fakeHand([0, 0, 0, 0, 0], 0.5, 0.5)]);
  assert.equal(motionEnergy(f, f), 0);
});

// ---------------------------------------------------------------------------------------------- letters
import { LetterRecognizer, HoldDetector, poseFeatures, poseDistance } from "../src/sign2speech/letters.js";

test("letters: a taught pose is recognised, mirrored pose too, unknown pose rejected", () => {
  const r = new LetterRecognizer();
  const A = [fakeHand([1, 1, 1, 1, 0.2], 0.5, 0.5, "Right", rng(1), 0)];
  const B = [fakeHand([0, 0, 0, 0, 0.8], 0.5, 0.5, "Right", rng(2), 0)];
  r.add("a", A); r.add("b", B);
  const noisyA = [fakeHand([1, 1, 1, 1, 0.2], 0.3, 0.6, "Left", rng(5), 0.004, 1.4)];
  assert.equal(r.predict(noisyA).letter, "A");
  const mirrored = [{ landmarks: noisyA[0].landmarks.map((p) => ({ ...p, x: 1 - p.x })), label: "Right" }];
  assert.equal(r.predict(mirrored).letter, "A");
  const odd = [fakeHand([0.5, 1, 0, 1, 0.5], 0.5, 0.5, "Right", rng(9), 0)];
  assert.equal(r.predict(odd).accepted, false);
  assert.equal(r.predict([]).accepted, false);
});

test("letters: one-hand vs two-hand mismatch costs a penalty; JSON round trip", () => {
  const r = new LetterRecognizer();
  const one = [fakeHand([0, 1, 1, 1, 1], 0.5, 0.5, "Right", rng(1), 0)];
  const two = [...one, fakeHand([0, 1, 1, 1, 1], 0.2, 0.5, "Left", rng(1), 0)];
  const d11 = poseDistance(poseFeatures(one), poseFeatures(one));
  const d12 = poseDistance(poseFeatures(one), poseFeatures(two));
  assert.ok(d12 > d11 + 0.2);
  r.add("L", two);
  const r2 = LetterRecognizer.fromJSON(JSON.parse(JSON.stringify(r.toJSON())));
  assert.equal(r2.predict(two).letter, "L");
  assert.throws(() => r.add("12", one));
});

test("letters: HoldDetector types a letter once after it is held, again only after a break or change", () => {
  const h = new HoldDetector(5);
  const out = [];
  for (const k of ["A", "A", "A", "A", "A", "A", "A", null, "A", "A", "A", "A", "A", "B", "B", "B", "B", "B"]) { const e = h.feed(k); if (e) out.push(e); }
  assert.deepEqual(out, ["A", "A", "B"]);
});

import { PauseGate } from "../src/sign2speech/pausegate.js";
test("PauseGate ignores frames for the pause, then reopens", () => {
  const g = new PauseGate(2000);
  assert.equal(g.open(0), true);
  g.trigger(1000);
  assert.equal(g.open(1500), false);
  assert.equal(g.remaining(1500), 1500);
  assert.equal(g.open(3000), true);
  g.pauseMs = 0; g.trigger(5000);
  assert.equal(g.open(5000), true);
});
test("SignRecognizer.merge adds new words and extends existing ones", async () => {
  const { SignRecognizer } = await import("../src/sign2speech/recognizer.js");
  const seq = (v) => Array.from({ length: 8 }, () => Float32Array.from({ length: 128 }, () => v));
  const a = new SignRecognizer(); a.addSample("home", seq(0.1));
  const b = new SignRecognizer(); b.addSample("home", seq(0.2)); b.addSample("school", seq(0.3));
  assert.equal(a.merge(b), 2);
  assert.deepEqual(a.labels(), ["home", "school"]);
  assert.equal(a.count("home"), 2);
});

test("letters: a held letter survives a frame or two of flicker, but a real change or leaving still counts", () => {
  const h = new HoldDetector(5, 2);
  const out = [];
  const seq = ["A", "A", "A", null, "A", "A", "A", "B", "A", "A", "A", "A"];       // one null, one stray B: still one A
  for (const k of seq) { const e = h.feed(k, true); if (e) out.push(e); }
  assert.deepEqual(out, ["A"]);
  const h2 = new HoldDetector(5, 2); const out2 = [];
  for (const k of ["A", "A", "A", "A", "A", "B", "B", "B", "B", "B", "B"]) { const e = h2.feed(k, true); if (e) out2.push(e); }
  assert.deepEqual(out2, ["A", "B"]);                                               // a real change is not delayed past n frames
  const h3 = new HoldDetector(3, 2); const out3 = [];
  for (const [k, inView] of [["A", true], ["A", true], ["A", true], [null, false], ["A", true], ["A", true], ["A", true]]) { const e = h3.feed(k, inView); if (e) out3.push(e); }
  assert.deepEqual(out3, ["A", "A"]);                                               // hands left = new letter allowed
});

test("letters: scoring from the nearest few examples beats the single nearest when some examples are bad (synthetic hands)", () => {
  const patterns = [[1,1,1,1,0.2],[0,0,0,0,0.8],[1,0,0,0,0.5],[0,1,1,0,0.3],[1,1,0,0,0.9],[0,0,1,1,0.1],[1,0,1,0,0.6],[0,1,0,1,0.4]];
  const mk = (pi, seed, noise) => [fakeHand(patterns[pi], 0.5, 0.5, "Right", rng(seed), noise)];
  const build = (k) => {
    const r = new LetterRecognizer({ k, maxDistance: 9, minMargin: 0 });
    patterns.forEach((_, pi) => { for (let s = 0; s < 12; s++) r.add(String.fromCharCode(65 + pi), mk(pi, 100 * pi + s, 0.006)); });
    // a few badly labelled examples (a wrong hand shape stored under another letter), as happens in real image datasets
    for (let pi = 0; pi < patterns.length; pi++) r.add(String.fromCharCode(65 + pi), mk((pi + 3) % patterns.length, 9000 + pi, 0.0));
    return r;
  };
  const acc = (r) => { let ok = 0, n = 0; for (let pi = 0; pi < patterns.length; pi++) for (let s = 0; s < 15; s++) { n++; if (r.predict(mk(pi, 50000 + 31 * pi + s, 0.008)).best === String.fromCharCode(65 + pi)) ok++; } return ok / n; };
  const a1 = acc(build(1)), a3 = acc(build(3));
  console.log("synthetic accuracy k=1:", a1.toFixed(2), "k=3:", a3.toFixed(2));
  assert.ok(a3 >= a1, `k=3 ${a3} should not be worse than k=1 ${a1}`);
  assert.ok(a3 > 0.9, `accuracy with bad examples present: ${a3}`);
});

// ---- accuracy upgrades (stage 14): synthetic, so they prove the mechanism, not real-world accuracy --------------------
function seqAt(sign, seed, { dx = 0, dy = 0, scale = 1, mirror = false, n = 24 } = {}) {
  const r = rng(seed), out = [];
  for (let i = 0; i < n; i++) {
    const [x, y] = sign.path(i / (n - 1));
    let hand = fakeHand(sign.shape, x * scale + dx + (r() - 0.5) * 0.01, y * scale + dy + (r() - 0.5) * 0.01, "Right", r, 0.004, scale * (1 + (r() - 0.5) * 0.1));
    if (mirror) hand = { label: "Left", landmarks: hand.landmarks.map((p) => ({ ...p, x: 1 - p.x })) }; // a true mirror image of the world
    out.push(frameFeatures([hand]));
  }
  return out;
}
const MOVES = {
  hello: { shape: [0, 0, 0, 0, 0], path: (t) => [0.3 + 0.35 * t, 0.35] },
  wave: { shape: [0, 0, 0, 0, 0], path: (t) => [0.5, 0.25 + 0.3 * t] },                 // same shape, other direction
  yes: { shape: [1, 1, 1, 1, 0.3], path: (t) => [0.5, 0.3 + 0.25 * Math.sin(t * Math.PI)] },
};
function teachAll(opts) {
  const rec = new SignRecognizer(opts);
  for (const [k, s] of Object.entries(MOVES)) for (let i = 0; i < 3; i++) rec.addSample(k, seqAt(s, 10 + i));
  return rec;
}
function score(rec, variant) {
  let ok = 0, n = 0;
  for (const [k, s] of Object.entries(MOVES)) for (let i = 0; i < 6; i++) { n++; if (rec.predict(seqAt(s, 100 + i, variant)).label === k) ok++; }
  return ok / n;
}

test("accuracy: the sign is recognised when the signer sits somewhere else / closer / farther (path, not picture position)", () => {
  const moved = { dx: 0.18, dy: -0.12 };
  const newRec = teachAll();
  const oldLike = teachAll({ locGain: 1, absLoc: 1, mirror: false }); // the previous behaviour
  assert.ok(score(newRec, moved) >= 0.9, "new recogniser: " + score(newRec, moved));
  assert.ok(score(oldLike, moved) < score(newRec, moved), "test must be able to tell old from new: " + score(oldLike, moved));
});

test("accuracy: path matters - same hand shape, different direction are told apart", () => {
  const rec = teachAll();
  assert.equal(rec.predict(seqAt(MOVES.hello, 200)).label, "hello");
  assert.equal(rec.predict(seqAt(MOVES.wave, 201)).label, "wave");
});

test("accuracy: a left-handed signer (true mirror image) is recognised, and only with mirror matching on", () => {
  const lefty = { mirror: true };
  assert.ok(score(teachAll(), lefty) >= 0.9, "mirror on: " + score(teachAll(), lefty));
  assert.ok(score(teachAll({ mirror: false }), lefty) < 0.6, "mirror off should fail: " + score(teachAll({ mirror: false }), lefty));
});

test("accuracy: one bad example cannot decide the answer (mean of the 2 closest examples)", () => {
  const query = seqAt(MOVES.wave, 301);
  const bad = seqAt(MOVES.wave, 301);                 // a wave that was wrongly taught as "hello", identical to the query
  const rec = teachAll({ augment: 0, derivedGain: 0 }); rec.addSample("hello", bad);
  const p = rec.predict(query);
  assert.equal(p.best, "wave");
  assert.notEqual(p.label, "hello", "never confidently wrong: it is either right or says 'too close'");
  const oneNN = teachAll({ kBest: 1, augment: 0, derivedGain: 0 }); oneNN.addSample("hello", bad);
  assert.equal(oneNN.predict(query).label, "hello", "with 1-NN the bad example wins confidently (so the test is meaningful)");
});

test("accuracy (v20): with augmentation on, one wrongly taught example still never produces a confident wrong word", () => {
  const query = seqAt(MOVES.wave, 301), bad = seqAt(MOVES.wave, 301);
  const rec = teachAll({ augment: 2 }); rec.addSample("hello", bad);
  const p = rec.predict(query);
  assert.ok(!(p.accepted && p.label === "hello"), `got ${p.label} accepted=${p.accepted}`);
});

test("accuracy: result carries a confidence and the top-3 suggestions; JSON round trip is unchanged", () => {
  const rec = teachAll();
  const p = rec.predict(seqAt(MOVES.yes, 400));
  assert.equal(p.suggestions.length, 3);
  assert.ok(p.confidence > 0.5 && p.confidence <= 1);
  assert.ok(Math.abs(p.suggestions.reduce((a, s) => a + s.confidence, 0) - 1) < 1e-6);
  const back = SignRecognizer.fromJSON(JSON.parse(JSON.stringify(rec.toJSON())));
  assert.equal(back.predict(seqAt(MOVES.yes, 400)).label, p.label);
});

test("bank: built-in vocabulary is used for recognising but never exported or counted as the user's signs", () => {
  const bank = teachAll();
  const rec = new SignRecognizer();
  assert.equal(rec.predict(seqAt(MOVES.yes, 500)).accepted, false); // nothing known yet
  rec.addBank(bank);
  assert.equal(rec.predict(seqAt(MOVES.yes, 500)).label, "yes");
  assert.deepEqual(rec.labels(), []);                         // the user has taught nothing
  assert.deepEqual(rec.bankLabels(), ["hello", "wave", "yes"]);
  assert.deepEqual(Object.keys(rec.toJSON().signs), []);      // not saved with the user's signs
  rec.addSample("hello", seqAt(MOVES.hello, 600));            // user examples add to the bank's examples of the same word
  assert.equal(rec.count("hello"), 1);
  assert.equal(rec.predict(seqAt(MOVES.hello, 601)).label, "hello");
});

test("v21 slots: a lone hand is slot 0 whatever MediaPipe's Left/Right label says", () => {
  const mk = (label) => frameFeatures([fakeHand([0, 1, 0, 0, 0], 0.4, 0.5, label, rng(3), 0, 1)]);
  const L = mk("Left"), R = mk("Right");
  assert.deepEqual(Array.from(L), Array.from(R));
  assert.equal(L[FEATURE_LENGTH - 2], 1); assert.equal(L[FEATURE_LENGTH - 1], 0);
});

test("v21 slots: two hands use picture order even when both are labelled the same", () => {
  const a = frameFeatures([fakeHand([0, 0, 0, 0, 0], 0.3, 0.5, "Right"), fakeHand([1, 1, 1, 1, 1], 0.6, 0.5, "Right")]);
  const b = frameFeatures([fakeHand([0, 0, 0, 0, 0], 0.3, 0.5, "Left"), fakeHand([1, 1, 1, 1, 1], 0.6, 0.5, "Left")]);
  assert.deepEqual(Array.from(a), Array.from(b));
});

test("v21 migration: old single-hand examples stored in slot 1 are moved to slot 0, others untouched", async () => {
  const { canonicalizeSeq, mirrorSeq } = await import("../src/sign2speech/recognizer.js");
  const old = frameFeatures([fakeHand([0, 1, 0, 0, 0], 0.4, 0.5, "Right", rng(3), 0, 1)], "label");
  assert.equal(old[FEATURE_LENGTH - 1], 1);
  const m = canonicalizeSeq([old])[0];
  const nw = frameFeatures([fakeHand([0, 1, 0, 0, 0], 0.4, 0.5, "Right", rng(3), 0, 1)]);
  assert.deepEqual(Array.from(m), Array.from(nw));
  const two = frameFeatures([fakeHand([0, 0, 0, 0, 0], 0.3, 0.5, "Left"), fakeHand([1, 1, 1, 1, 1], 0.6, 0.5, "Right")]);
  const seq = [two];
  assert.equal(canonicalizeSeq(seq), seq);
  // mirroring a lone hand keeps it in slot 0 and flips x
  const mm = mirrorSeq([nw])[0];
  assert.equal(mm[FEATURE_LENGTH - 2], 1); assert.equal(mm[FEATURE_LENGTH - 1], 0);
  assert.ok(Math.abs(mm[120] - (1 - nw[120])) < 1e-6);
});
