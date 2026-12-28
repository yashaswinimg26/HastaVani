import test from "node:test";
import assert from "node:assert/strict";
import { Segmenter } from "../src/sign2speech/segmenter.js";
import { FEATURE_LENGTH } from "../src/sign2speech/features.js";

const frame = (x, y, shape = 0) => { const f = new Float32Array(FEATURE_LENGTH); for (let k = 0; k < 60; k++) f[k] = Math.sin(k + shape); f[120] = x; f[121] = y; f[126] = 1; return f; };
const moving = (i) => frame(0.3 + 0.03 * i, 0.5 + 0.02 * Math.sin(i), i * 0.3);

test("v24 emitNow ends the sign in progress at once, marks it early, and the same movement is not reported again", () => {
  const s = new Segmenter(); let t = 0, i = 0;
  for (; i < 25; i++) { t += 33; assert.equal(s.feed(moving(i), t), null); }
  assert.equal(s.state, "signing");
  const fr = s.emitNow(t);
  assert.ok(fr && fr.length >= 8, "frames returned");
  assert.equal(s.info.early, true); assert.equal(s.info.emitT - s.info.motionEndT, 0, "no waiting after the early emit");
  // the hands keep moving (the rest of the same sign): nothing new is reported, nothing starts
  for (let k = 0; k < 30; k++, i++) { t += 33; assert.equal(s.feed(moving(i), t), null); assert.notEqual(s.state, "signing"); }
  // hands settle once, then a new sign can start and finish normally
  for (let k = 0; k < 20; k++) { t += 33; s.feed(frame(0.9, 0.5, 1), t); }
  let got = null;
  for (let k = 0; k < 25; k++, i++) { t += 33; s.feed(moving(100 + k), t); }
  assert.equal(s.state, "signing", "a new sign started after the hands were still once");
  for (let k = 0; k < 40 && !got; k++) { t += 33; got = s.feed(frame(0.5, 0.5, 2), t); }
  assert.ok(got, "and ended the normal way");
});

test("v24 emitNow does nothing when no sign is in progress or too little of it was seen", () => {
  const s = new Segmenter();
  assert.equal(s.emitNow(0), null);
  s.feed(moving(0), 0); s.feed(moving(1), 33);
  assert.equal(s.emitNow(66), null);
});

test("v24 a block() (pause gate closed) after an early emit does not leave the segmenter waiting: the first sign after the pause is seen", () => {
  const s = new Segmenter(); let t = 0, i = 0;
  for (; i < 25; i++) { t += 33; s.feed(moving(i), t); }
  assert.ok(s.emitNow(t));
  for (let k = 0; k < 20; k++, i++) { t += 33; s.block(moving(i)); }      // gate closed: frames are blocked
  for (let k = 0; k < 30; k++) { t += 33; s.block(null); }                // hands lowered
  for (let k = 0; k < 25; k++) { t += 33; s.feed(moving(200 + k), t); }
  assert.equal(s.state, "signing", "the next sign is not skipped");
});
