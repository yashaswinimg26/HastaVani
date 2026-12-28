import test from "node:test";
import assert from "node:assert/strict";
import { frameFeatures, faceAnchor, SlotTracker, FEATURE_LENGTH, FEATURE_LENGTH_FACE, FACE_AT, FACE_FLAG, motionEnergy } from "../src/sign2speech/features.js";
import { SignRecognizer, mirrorSeq, resample } from "../src/sign2speech/recognizer.js";

function rnd(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SHAPE = (() => { const r = rnd(5); return Array.from({ length: 60 }, () => (r() - 0.5) * 2); })();

/** synthetic one-hand sign: fixed hand shape, a small wrist path, palm at (dx,dy) face widths from the nose; face = false -> 128-long frames */
function sign(seed, dx, dy, tip, face = true) {
  const r = rnd(seed), out = [];
  for (let i = 0; i < 16; i++) {
    const f = new Float32Array(face ? FEATURE_LENGTH_FACE : FEATURE_LENGTH);
    for (let k = 0; k < 60; k++) f[k] = SHAPE[k] + (r() - 0.5) * 0.04;
    f[120] = 0.5 + 0.02 * Math.sin(i / 3) + (r() - 0.5) * 0.004; f[121] = 0.5 + (r() - 0.5) * 0.004; f[126] = 1;
    if (face) { f[FACE_AT] = dx + (r() - 0.5) * 0.08; f[FACE_AT + 1] = dy + (r() - 0.5) * 0.08; f[FACE_AT + 2] = tip + (r() - 0.5) * 0.05; f[FACE_FLAG] = 1; }
    out.push(f);
  }
  return out;
}
const NEAR = [0.1, -0.2, 0.15], FAR = [0.1, 2.6, 2.2];   // forehead-ish vs chest/far

function lm(x, y) { return Array.from({ length: 21 }, (_, i) => ({ x: x + (i % 5) * 0.004, y: y + Math.floor(i / 5) * 0.004, z: 0 })); }
const face468 = () => { const a = Array.from({ length: 468 }, () => ({ x: 0.5, y: 0.5 })); a[1] = { x: 0.5, y: 0.45 }; a[234] = { x: 0.4, y: 0.45 }; a[454] = { x: 0.6, y: 0.45 }; return a; };

test("v24 faceAnchor: nose and face width; null for a missing/tiny face", () => {
  const a = faceAnchor(face468(), 1);
  assert.ok(Math.abs(a.w - 0.2) < 1e-6 && Math.abs(a.nx - 0.5) < 1e-6 && Math.abs(a.ny - 0.45) < 1e-6);
  assert.equal(faceAnchor(null), null);
  const tiny = face468(); tiny[234] = { x: 0.499, y: 0.45 }; tiny[454] = { x: 0.501, y: 0.45 };
  assert.equal(faceAnchor(tiny, 1), null);
});

test("v24 features: face undefined = 128 numbers (unchanged); null = 135 with flag 0; anchor = 135 with palm-to-nose distances in face widths", () => {
  const hands = [{ landmarks: lm(0.5, 0.45), label: "Left" }];
  assert.equal(frameFeatures(hands, new SlotTracker()).length, FEATURE_LENGTH);
  const none = frameFeatures(hands, new SlotTracker(), null);
  assert.equal(none.length, FEATURE_LENGTH_FACE); assert.equal(none[FACE_FLAG], 0); assert.equal(none[FACE_AT], 0);
  const a = faceAnchor(face468(), 1);
  const at = frameFeatures([{ landmarks: lm(0.5, 0.45 + 0.4), label: "Left" }], new SlotTracker(), a);   // hand 0.4 below the nose = 2 face widths
  assert.equal(at[FACE_FLAG], 1);
  assert.ok(Math.abs(at[FACE_AT + 1] - 2.0) < 0.2, "dy ~ 2 face widths, got " + at[FACE_AT + 1]);
  assert.ok(Math.abs(at[FACE_AT]) < 0.2);
  const farther = frameFeatures([{ landmarks: lm(0.5, 0.45 + 0.4), label: "Left" }], new SlotTracker(), { ...a, w: a.w * 2 });  // same pixels, face twice as big (user closer)
  assert.ok(Math.abs(farther[FACE_AT + 1] - 1.0) < 0.15, "scale-free: bigger face -> smaller distance in face widths");
});

test("v24 motionEnergy ignores the face block (a position, not movement)", () => {
  const a = new Float32Array(FEATURE_LENGTH_FACE), b = new Float32Array(FEATURE_LENGTH_FACE); b[FACE_AT + 1] = 5; b[FACE_FLAG] = 1;
  assert.equal(motionEnergy(a, b), 0);
});

test("v24 mirror: face x flips, hands swap with the shape; old 128-long frames still mirror", () => {
  const s = sign(1, 0.4, 0.3, 0.5);
  const m = mirrorSeq(s);
  assert.equal(m[0].length, FEATURE_LENGTH_FACE);
  assert.ok(Math.abs(m[0][FACE_AT] + s[0][FACE_AT]) < 1e-6 && Math.abs(m[0][FACE_AT + 1] - s[0][FACE_AT + 1]) < 1e-6);
  assert.equal(mirrorSeq(sign(1, 0, 0, 0, false))[0].length, FEATURE_LENGTH);
});

test("v24 face distance separates two signs that differ ONLY in where the hand is relative to the face", () => {
  const train = (gain) => {
    const r = new SignRecognizer({ faceGain: gain, augment: 0 });
    for (let i = 0; i < 3; i++) { r.addSample("near-face", sign(10 + i, ...NEAR)); r.addSample("far-away", sign(20 + i, ...FAR)); }
    return r;
  };
  const withFace = train(1.2), without = train(0);
  const q = sign(99, ...NEAR);
  const a = withFace.predict(q), b = without.predict(q);
  assert.equal(a.label, "near-face"); assert.ok(a.margin > 0.3, "margin with face " + a.margin);
  assert.ok(a.margin > b.margin, `face distance must increase the margin (with ${a.margin.toFixed(2)} vs without ${b.margin.toFixed(2)})`);
  const far = withFace.predict(sign(98, ...FAR));
  assert.equal(far.label, "far-away");
  // the same signing position moved a little still counts as the same sign
  assert.equal(withFace.predict(sign(97, NEAR[0] + 0.15, NEAR[1] + 0.1, NEAR[2] + 0.1)).label, "near-face");
});

test("v24 fallback: examples taught WITHOUT a face (old 128-long data) are matched on hand shape/path as before, even when the query has a face", () => {
  const r = new SignRecognizer({ faceGain: 1.2, augment: 0 });
  for (let i = 0; i < 3; i++) r.addSample("old-sign", sign(30 + i, 0, 0, 0, false));
  const p = r.predict(sign(40, ...FAR));       // query has face numbers far from "0" but the example has none: they must be ignored
  assert.equal(p.label, "old-sign");
  // and a query with no face against face-taught examples
  const r2 = new SignRecognizer({ faceGain: 1.2, augment: 0 });
  for (let i = 0; i < 3; i++) r2.addSample("new-sign", sign(50 + i, ...NEAR));
  assert.equal(r2.predict(sign(60, 0, 0, 0, false)).label, "new-sign");
});

test("v24 save/load keeps the face block", () => {
  const r = new SignRecognizer({ augment: 0 }); r.addSample("a", sign(1, ...NEAR));
  const r2 = SignRecognizer.fromJSON(JSON.parse(JSON.stringify(r.toJSON())), { augment: 0 });
  assert.equal(r2.samples.get("a")[0][0].length, FEATURE_LENGTH_FACE);
  assert.ok(Math.abs(r2.samples.get("a")[0][0][FACE_AT + 1] - NEAR[1]) < 0.1);
});
