import test from "node:test";
import assert from "node:assert/strict";
import { RollingRecognizer } from "../src/sign2speech/rolling.js";

const F = () => new Float32Array(4);
// scripted predictor: returns the next answer each call
const scripted = (answers) => { let i = 0; return () => answers[Math.min(i++, answers.length - 1)]; };
const ok = (label, c = 0.9) => ({ accepted: true, label, confidence: c });
const no = { accepted: false, label: null, confidence: 0.2 };
function run(rr, ms, step = 40, feature = true, t0 = 0) {
  const out = [];
  for (let t = t0; t < t0 + ms; t += step) { const r = rr.feed(feature ? F() : null, t); if (r) out.push({ ...r, t }); }
  return out;
}

test("one noisy window does not speak; three agreeing windows do", () => {
  const rr = new RollingRecognizer(scripted([ok("HELLO"), no, ok("HELLO"), ok("HELLO"), ok("HELLO")]));
  const out = run(rr, 3000);
  assert.equal(out.length, 1);
  assert.equal(out[0].label, "HELLO");
});

test("a held sign is reported once, not again and again", () => {
  const rr = new RollingRecognizer(() => ok("YES"));
  assert.equal(run(rr, 6000).length, 1);
});

test("after the hands leave, the same word can be said again", () => {
  const rr = new RollingRecognizer(() => ok("YES"));
  assert.equal(run(rr, 2000).length, 1);
  run(rr, 1000, 40, false, 2000);                        // hands down 1 s (> releaseMs)
  assert.equal(run(rr, 2000, 40, true, 3000).length, 1);
});

test("a different word follows without lowering the hands", () => {
  const rr = new RollingRecognizer((frames) => ok(rr._w));
  rr._w = "A"; const a = run(rr, 1500);
  rr._w = "B"; const b = run(rr, 1500, 40, true, 1500);
  assert.deepEqual([a.map((x) => x.label), b.map((x) => x.label)], [["A"], ["B"]]);
});

test("flip-flopping predictions never reach the vote count", () => {
  let n = 0;
  const rr = new RollingRecognizer(() => ok(n++ % 2 ? "X" : "Y"));
  assert.equal(run(rr, 5000).length, 0);
});

test("too few frames or low mean confidence: nothing is said", () => {
  const few = new RollingRecognizer(() => ok("Z"), { minFrames: 100 });
  assert.equal(run(few, 3000).length, 0);
  const low = new RollingRecognizer(() => ok("Z", 0.5), { minMeanConfidence: 0.8 });
  assert.equal(run(low, 3000).length, 0);
});

test("window is limited to windowMs and the predictor gets the latest frames", () => {
  let seen = 0;
  const rr = new RollingRecognizer((fr) => { seen = Math.max(seen, fr.length); return no; }, { windowMs: 1000 });
  run(rr, 4000, 40);
  assert.ok(seen <= 26 && seen >= 20, seen);
});
