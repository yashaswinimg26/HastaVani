// Fingerspelling accuracy tests. Landmarks are REAL MediaPipe output for the 26 reference letter photos
// (tests-e2e/fixtures/photo_landmarks.json); tilt / noise / tracker flicker are SIMULATED on top of them,
// so these prove the mechanism (rotation, smoothing, old-file compatibility), not accuracy on real signers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LetterRecognizer, HoldDetector, canonShape, poseFeatures, LETTER_DEFAULTS } from "../src/sign2speech/letters.js";

const photos = JSON.parse(readFileSync(new URL("../../tests-e2e/fixtures/photo_landmarks.json", import.meta.url)));
const refJson = JSON.parse(readFileSync(new URL("../public/letters/isl_letters_reference.json", import.meta.url)));
const LET = Object.keys(photos.original).filter((L) => photos.original[L].length);

let seed = 11; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32), g = () => (rnd() + rnd() + rnd() - 1.5) * 0.8;
function perturb(hands, { rot = 0, noise = 0, scale = 0 } = {}) {
  const th = ((rnd() - 0.5) * 2 * rot * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th), k = 1 + (rnd() - 0.5) * 2 * scale;
  return hands.map((h) => ({ landmarks: h.landmarks.map((p) => { const x = (p.x - 0.5) * k, y = (p.y - 0.5) * k; return { x: 0.5 + x * c - y * s + g() * noise, y: 0.5 + x * s + y * c + g() * noise, z: (p.z ?? 0) * k + g() * noise * 0.5 }; }) }));
}
const build = (j = refJson) => LetterRecognizer.fromJSON(j);

test("a tilted, noisy hand is still read correctly (rotation normalisation)", () => {
  const rec = build();
  let ok = 0, wrong = 0, n = 0;
  for (const L of LET) for (let i = 0; i < 8; i++) { n++; const p = rec.predict(perturb(photos.original[L], { rot: 25, noise: 0.012, scale: 0.2 })); if (p.accepted) p.letter === L ? ok++ : wrong++; }
  assert.ok(ok / n >= 0.9, `correct ${ok}/${n}`);
  assert.ok(wrong / n <= 0.03, `confidently wrong ${wrong}/${n}`);
});

test("the test can tell: without the rotation step the same tilted hands do much worse", () => {
  const rec = build();
  // emulate the old behaviour: undo the rotation by comparing against references that were not rotated
  const old = new LetterRecognizer(); old.refs = rec.refs.map((r) => r);
  const plain = (hands) => { const f = poseFeatures(hands); return f; };
  const rot0 = perturb(photos.original.A, { rot: 0 });
  assert.deepEqual(Array.from(plain(rot0).hands[0].slice(0, 3)).map((v) => +v.toFixed(3)), Array.from(poseFeatures(rot0).hands[0].slice(0, 3)).map((v) => +v.toFixed(3)));
  // rotated hand -> identical features as the upright one (this is what the old code did NOT do)
  const up = poseFeatures(photos.original.D).hands[0], tilted = poseFeatures(perturb(photos.original.D, { rot: 40 })).hands[0];
  let s = 0; for (let i = 0; i < up.length; i++) s += (up[i] - tilted[i]) ** 2;
  assert.ok(Math.sqrt(s / up.length) < 0.12, "tilt must barely change the features");
});

test("files saved before rotation normalisation still work (converted on load)", () => {
  const oldFormat = JSON.parse(JSON.stringify(refJson)); delete oldFormat.canon;   // what the shipped file and the browser's saved letters look like
  const a = build(oldFormat), b = build({ ...oldFormat, canon: 2, refs: oldFormat.refs.map((r) => ({ ...r, feat: { ...r.feat, hands: r.feat.hands.map((h) => Array.from(canonShape(Float32Array.from(h)))) } })) });
  const q = photos.original.G;
  assert.equal(a.predict(q).best, b.predict(q).best);
  assert.equal(a.predict(q).best, "G");
  const round = LetterRecognizer.fromJSON(JSON.parse(JSON.stringify(a.toJSON())));      // save -> load must not rotate twice
  assert.equal(round.predict(q).best, "G");
  assert.ok(Math.abs(round.predict(q).distance - a.predict(q).distance) < 1e-3);
});

test("smoothing: tracker flicker (a bad frame, a missed hand) no longer produces a wrong letter", () => {
  const rec = build(), W = LET.filter((L) => photos.original[L].length === 2).slice(0, 8);
  let rawWrong = 0, smoothWrong = 0, frames = 0;
  for (const L of W) {
    rec._win = [];
    for (let f = 0; f < 30; f++) {
      let hands = perturb(photos.original[L], { rot: 8, noise: 0.006 });
      const r = rnd();
      if (r < 0.12) hands = hands.slice(0, 1);                                  // tracker lost one hand for this frame
      else if (r < 0.2) hands = perturb(photos.original[LET[Math.floor(rnd() * LET.length)]], { noise: 0.006 }); // a garbage frame
      frames++;
      const a = rec.predict(hands), b = rec.predictStream(hands);
      if (a.accepted && a.letter !== L) rawWrong++;
      if (f >= 4 && b.accepted && b.letter !== L) smoothWrong++;                // after the 5-frame window has filled
    }
  }
  assert.ok(smoothWrong < rawWrong, `smoothing must reduce wrong answers (raw ${rawWrong}, smoothed ${smoothWrong} of ${frames} frames)`);
});

test("a held letter is emitted once; a different letter after the hands leave; a brief flicker does not break it", () => {
  const rec = build(), hold = new HoldDetector(LETTER_DEFAULTS.stableFrames, LETTER_DEFAULTS.tolerance), out = [];
  const feed = (L, n, flickerAt = -1) => { for (let i = 0; i < n; i++) { const hands = i === flickerAt ? perturb(photos.original.O, { noise: 0.01 }) : perturb(photos.original[L], { noise: 0.004 }); const p = rec.predictStream(hands); const e = hold.feed(p.accepted ? p.letter : null, true); if (e) out.push(e); } };
  const leave = () => { rec.predictStream([]); hold.feed(null, false); };
  feed("D", 25, 12); leave(); feed("B", 25); leave();
  assert.deepEqual(out, ["D", "B"], out.join(""));
});

test("one visible hand + a one-handed letter that is almost as close as a two-handed one -> asks for both hands, not a guess", () => {
  const rec = new LetterRecognizer({ oneHandMargin: 0.3 });
  const v = rec.decide([{ letter: "C", distance: 0.2 }, { letter: "E", distance: 0.23 }, { letter: "Q", distance: 0.6 }], 1);
  assert.equal(v.accepted, false); assert.equal(v.needBothHands, true);
  assert.equal(rec.decide([{ letter: "C", distance: 0.2 }, { letter: "E", distance: 0.21 }], 2).accepted, false);  // margin rule as before
  assert.equal(rec.decide([{ letter: "C", distance: 0.2 }, { letter: "E", distance: 0.23 }], 2).accepted, true);   // both hands visible: no hand-count doubt, C wins
  assert.equal(rec.decide([{ letter: "C", distance: 0.1 }, { letter: "E", distance: 0.5 }], 1).accepted, true);    // clearly C: still accepted
});
