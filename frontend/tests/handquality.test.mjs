// Hand-quality hints. Real MediaPipe landmarks of 24 letter photos are used as "good hands"; shrinking / shifting / low scores are SIMULATED.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handQuality } from "../src/sign2speech/handquality.js";

const photos = JSON.parse(readFileSync(new URL("../../tests-e2e/fixtures/photo_landmarks.json", import.meta.url))).cropped;
const good = Object.values(photos).filter((h) => h.length).map((h) => h);
const tf = (hands, f) => hands.map((h) => ({ ...h, landmarks: h.landmarks.map(f) }));

test("normal hands (real landmarks from the photo set) are fine", () => {
  assert.ok(good.length >= 12);
  for (const hands of good) { const q = handQuality(hands); assert.equal(q.ok, true, JSON.stringify(q)); }
});
test("a hand far from the camera is reported 'small' and blocks guessing", () => {
  const q = handQuality(tf(good[0], (p) => ({ ...p, x: 0.5 + (p.x - 0.5) * 0.2, y: 0.5 + (p.y - 0.5) * 0.2 })));
  assert.equal(q.issue, "small"); assert.equal(q.blocking, true);
});
test("a hand pushed out of the picture is reported 'cut'", () => {
  const q = handQuality(tf(good[0], (p) => ({ ...p, x: p.x + 0.9 })));
  assert.equal(q.issue, "cut"); assert.equal(q.blocking, true);
});
test("a weakly detected hand is only a warning", () => {
  const q = handQuality(good[0].map((h) => ({ ...h, score: 0.5 })));
  assert.equal(q.issue, "weak"); assert.equal(q.blocking, false);
});
test("worst problem wins; no hands is not a quality problem", () => {
  const two = [good.find((h) => h.length === 2)][0] ?? good[0];
  const mixed = [two[0], { ...two[0], landmarks: two[0].landmarks.map((p) => ({ ...p, x: p.x * 0.1 + 0.4, y: p.y * 0.1 + 0.4 })) }];
  assert.equal(handQuality(mixed).issue, "small"); assert.equal(handQuality(mixed).hand, 1);
  assert.deepEqual(handQuality([]), { ok: true, blocking: false, issue: null, hand: null });
});
