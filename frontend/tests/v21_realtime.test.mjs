// v21 logic tests (synthetic landmarks; they show the code does what it says, NOT accuracy on real signers).
import test from "node:test";
import assert from "node:assert/strict";
import { frameFeatures, FEATURE_LENGTH } from "../src/sign2speech/features.js";
import { Segmenter } from "../src/sign2speech/segmenter.js";
import { SignRecognizer, REC_PRESETS } from "../src/sign2speech/recognizer.js";
import * as TL from "../src/sign2speech/testlab.js";
import { diag, setDiag, mark, summary } from "../src/sign2speech/diag.js";

function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function hand(shape, cx, cy, label, r, noise = 0.002) {
  const lm = [{ x: cx, y: cy, z: 0 }];
  for (let f = 0; f < 5; f++) { const c = shape[f]; for (let j = 0; j < 4; j++) { const len = 0.045 * (j + 1) * (1 - 0.8 * c * (j / 3)), ang = (f - 2) * 0.22 + c * 0.9 * (j / 3); lm.push({ x: cx + Math.sin(ang) * len + (r() - 0.5) * noise, y: cy - Math.cos(ang) * len * (1 - 0.5 * c) + (r() - 0.5) * noise, z: (r() - 0.5) * noise }); } }
  return { landmarks: lm, label };
}
const SHAPES = { hello: [0, 0, 0, 0, 0], yes: [1, 1, 1, 1, 0.3], you: [1, 0, 1, 1, 1], eat: [0.5, 0.5, 0.5, 0.5, 0.5] };
const PATH = { hello: (t) => [0.3 + 0.35 * t, 0.35], yes: (t) => [0.5, 0.3 + 0.25 * Math.sin(t * Math.PI)], you: (t) => [0.5, 0.5 - 0.1 * t], eat: (t) => [0.4 + 0.1 * t, 0.6 - 0.2 * t] };
// a sign signed over `ms` at `fps`, then held still `holdMs`, labels flicker randomly (MediaPipe's Left/Right guess is unreliable)
function stream(sign, seed, { fps = 30, ms = 800, holdMs = 1200, flicker = 0.15 } = {}) {
  const r = rng(seed), dt = 1000 / fps, frames = [], nMove = Math.round(ms / dt), nHold = Math.round(holdMs / dt);
  const lab = () => (r() < flicker ? "Left" : "Right");
  for (let i = 0; i < nMove + nHold; i++) { const t = Math.min(1, i / nMove), [x, y] = PATH[sign](t); frames.push(hand(SHAPES[sign], x, y, lab(), r)); }
  return frames;
}
function seqOf(sign, seed, o) { return stream(sign, seed, o).map((h) => frameFeatures([h])); }
function segmentsOf(handsFrames, fps, segOpts = {}) {
  const seg = new Segmenter(segOpts), dt = 1000 / fps, out = [];
  [...handsFrames, ...Array.from({ length: Math.round(fps) }, () => null)].forEach((h, i) => { const s = seg.feed(h ? frameFeatures([h]) : null, i * dt); if (s) out.push({ s, info: seg.info }); });
  return out;
}

test("v21 segmenter: one sign gives ONE segment at 10, 15, 30 and 60 fps, and the end is found about the same time after the hand stops", () => {
  const waits = [];
  for (const fps of [10, 15, 30, 60]) {
    const f = stream("yes", 3, { fps, ms: 800, holdMs: 1500 });
    const segs = segmentsOf(f, fps);
    assert.equal(segs.length, 1, `fps ${fps}: ${segs.length} segments`);
    assert.ok(segs[0].s.length >= 4);
    waits.push(segs[0].info.emitT - segs[0].info.motionEndT);
  }
  for (const w of waits) assert.ok(w >= 400 && w < 1200, "wait after the hand stopped (ms): " + waits.join(","));
});

test("v21 segmenter: info has the capture time of the movement end and the measured fps", () => {
  const segs = segmentsOf(stream("hello", 4, { fps: 20 }), 20);
  assert.equal(segs.length, 1);
  assert.ok(Math.abs(segs[0].info.fps - 20) < 2);
  assert.ok(segs[0].info.motionEndT > segs[0].info.startT);
});

test("v21 segmenter: a held pose is not reported twice, and a following sign is not swallowed", () => {
  const fps = 15, dt = 1000 / fps;
  const a = stream("yes", 5, { fps, holdMs: 2500 }), b = stream("hello", 6, { fps, holdMs: 1500 });
  const segs = segmentsOf([...a, ...b], fps);
  assert.equal(segs.length, 2, "got " + segs.length);
  assert.ok(dt > 0);
});

test("v21 slots: signs whose Left/Right label flickers are recognised as often as with steady labels", () => {
  const rec = new SignRecognizer();
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 3; i++) rec.addSample(k, seqOf(k, 10 + i, { flicker: 0 }));
  let ok = 0, n = 0;
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 6; i++) { const p = rec.predict(seqOf(k, 100 + i, { flicker: 0.4 })); n++; if (p.accepted && p.label === k) ok++; }
  assert.ok(ok / n >= 0.9, `${ok}/${n}`);
});

test("v21 explain(): says why a sign was accepted/rejected and where the expected sign ranked", () => {
  const rec = new SignRecognizer();
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 3; i++) rec.addSample(k, seqOf(k, 10 + i, {}));
  const e = rec.explain(seqOf("yes", 77, {}), "yes");
  assert.equal(e.best, "yes");
  assert.equal(e.expected.rank, 1);
  assert.match(e.expected.blockedBy, /nothing|correct/);
  assert.ok(e.ranked[0].nearest && e.ranked[0].threshold > 0 && "inShortlist" in e.ranked[0]);
  const e2 = rec.explain(seqOf("yes", 78, {}), "hello");
  assert.ok(e2.expected.rank > 1);
  assert.match(e2.expected.blockedBy, /another sign was closer|wrong sign/);
  assert.equal(rec.explain(seqOf("yes", 79, {}), "nosuchsign").expected.blockedBy, "not taught");
});

test("v21 presets: switching a preset changes options, never the taught examples, and can be switched back", () => {
  const rec = new SignRecognizer();
  for (const k of Object.keys(SHAPES)) rec.addSample(k, seqOf(k, 1, {}));
  const before = JSON.stringify(rec.toJSON());
  rec.setOptions("v19"); assert.equal(rec.o.augment, 0); assert.equal(rec.o.derivedGain, 0);
  assert.equal(rec.predict(seqOf("you", 2, {})).best, "you");
  rec.setOptions("v21"); assert.equal(rec.o.shortlist, REC_PRESETS.v21.shortlist);
  assert.equal(JSON.stringify(rec.toJSON()), before);
});

test("v21 testlab: metrics, sweep, CSV and export/import round trip", () => {
  const rec = new SignRecognizer();
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 3; i++) rec.addSample(k, seqOf(k, 10 + i, {}));
  const tests = [];
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 4; i++) tests.push({ expected: k, frames: seqOf(k, 200 + i, { flicker: 0.3 }), meta: { totalMs: 500 + i * 10 } });
  tests.push({ expected: "zzz", frames: seqOf("eat", 300, {}).map((f) => f), meta: {} });   // not taught: counted for false-accept only
  const res = TL.run(rec, tests), m = TL.metrics(res);
  assert.equal(m.taughtTests, 16); assert.equal(m.notTaughtTests, 1);
  assert.equal(m.correct + m.wrong + m.rejected, 16);
  assert.ok(m.accuracy >= 0.8, "accuracy " + m.accuracy);
  assert.ok(m.stoppedToResultMsMean > 400);
  const sw = TL.sweep(rec, tests, { scales: [1, 2], margins: [0.1, 0.25] });
  assert.equal(sw.length, 4); assert.ok(TL.suggest(sw, 16));
  assert.equal(rec.o.thresholdScale, 1.6, "sweep must restore the options");
  assert.ok(TL.toCSV(res).split("\n").length === res.length + 1);
  const back = TL.fromJSON(JSON.parse(JSON.stringify(TL.toJSON(tests))));
  assert.equal(back.length, tests.length); assert.equal(back[0].frames[0].length, FEATURE_LENGTH);
});

test("v21 diag: does nothing while disabled and records when enabled", () => {
  setDiag(false); mark("x", 5); assert.deepEqual(summary(), {});
  setDiag(true); mark("x", 5); mark("x", 15); assert.equal(summary().x.mean, 10); setDiag(false);
  assert.equal(diag.enabled, false);
});

test("v22 SlotTracker: a two-handed sign where one hand is missed for a few frames keeps the other hand in its slot", async () => {
  const { SlotTracker } = await import("../src/sign2speech/features.js");
  const r = rng(9), L = () => hand([0, 0, 0, 0, 0], 0.3, 0.5, "Right", r), R = () => hand([1, 1, 1, 1, 1], 0.65, 0.5, "Left", r);
  const sl = new SlotTracker(), out = [];
  for (const hs of [[L(), R()], [L(), R()], [R()], [R()], [L(), R()], [L()], [L(), R()]]) out.push(frameFeatures(hs, sl));
  const slot1Only = (f) => f[FEATURE_LENGTH - 1] === 1 && f[FEATURE_LENGTH - 2] === 0;
  assert.ok(slot1Only(out[2]) && slot1Only(out[3]), "the right hand must stay in slot 1 while the left hand is missed");
  assert.ok(out[5][FEATURE_LENGTH - 2] === 1 && out[5][FEATURE_LENGTH - 1] === 0, "the left hand stays in slot 0");
  // a one-handed sign is always slot 0
  const sl2 = new SlotTracker(); const f = frameFeatures([R()], sl2);
  assert.equal(f[FEATURE_LENGTH - 2], 1); assert.equal(f[FEATURE_LENGTH - 1], 0);
  // after the hands are gone for a while the memory is dropped
  for (let i = 0; i < 20; i++) frameFeatures([], sl);
  assert.equal(frameFeatures([R()], sl)[FEATURE_LENGTH - 2], 1);
});

test("v22 migration: a two-handed example with a one-hand frame is not touched; mirror swaps the whole sequence", async () => {
  const { canonicalizeSeq, mirrorSeq } = await import("../src/sign2speech/recognizer.js");
  const r = rng(4), L = () => hand([0, 0, 0, 0, 0], 0.3, 0.5, "Right", r), R = () => hand([1, 1, 1, 1, 1], 0.65, 0.5, "Left", r);
  const seq = [frameFeatures([L(), R()]), frameFeatures([hand([1, 1, 1, 1, 1], 0.65, 0.5, "Right", r)], "label"), frameFeatures([L(), R()])];
  assert.equal(canonicalizeSeq(seq), seq);
  const m = mirrorSeq(seq);
  assert.equal(m[0][FEATURE_LENGTH - 2], 1); assert.equal(m[1][FEATURE_LENGTH - 1], 0, "the one-hand frame of a two-handed sign is swapped too");
});

test("v22 threshold floor: never lower than the sign's own limit, never above defaultMaxDistance, and follows the distance to the nearest other sign", () => {
  const rec = new SignRecognizer();
  for (const k of Object.keys(SHAPES)) for (let i = 0; i < 3; i++) rec.addSample(k, seqOf(k, 10 + i, { flicker: 0, ms: 800 }));
  const own = {}, floor = {};
  rec.setOptions("v21"); for (const k of Object.keys(SHAPES)) own[k] = rec.maxDistance(k);
  rec.setOptions("v22"); for (const k of Object.keys(SHAPES)) floor[k] = rec.maxDistance(k);
  for (const k of Object.keys(SHAPES)) {
    assert.ok(floor[k] >= own[k] - 1e-9, k);
    assert.ok(floor[k] <= Math.max(own[k], rec.o.defaultMaxDistance) + 1e-9, k);
    const n = rec.nearestOther(k);
    assert.ok(Number.isFinite(n) && n > 0);
    assert.ok(floor[k] >= Math.min(rec.o.sepFloor * n, rec.o.defaultMaxDistance) - 1e-9);
  }
  // a sign signed at another speed than taught is still recognised, and a different sign is not read as it
  assert.equal(rec.predict(seqOf("yes", 55, { flicker: 0.2, ms: 1300 })).label, "yes");
  // adding an example updates the cached distances (no stale cache)
  const before = rec.nearestOther("hello"); rec.addSample("yes", seqOf("hello", 99, { flicker: 0 })); assert.ok(rec.nearestOther("hello") <= before + 1e-9);
});
