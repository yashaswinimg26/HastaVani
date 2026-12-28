// Offline evaluation of features + segmenter + recogniser on REAL MediaPipe landmarks extracted from video frames.
// usage: node eval_recognizer.mjs landmarks.json [trainReps=3] [--hold-out SIGN,SIGN]   (signs in --hold-out are never taught: must be rejected)
import { readFileSync } from "node:fs";
import { frameFeatures } from "../frontend/src/sign2speech/features.js";
import { Segmenter } from "../frontend/src/sign2speech/segmenter.js";
import { SignRecognizer } from "../frontend/src/sign2speech/recognizer.js";

const [file, trainArg] = process.argv.slice(2);
const train = Number(trainArg) || 3;
const hold = (process.argv.find((a) => a.startsWith("--hold-out=")) || "").replace("--hold-out=", "").split(",").filter(Boolean);
const data = JSON.parse(readFileSync(file));
const asHands = (frame) => frame.map((h) => ({ landmarks: h.landmarks, label: h.label }));

// run a rep through the real segmenter at 30 fps, then a gap with no hands
function segment(rep) {
  const seg = new Segmenter();
  let t = 0, out = [];
  for (const fr of rep) { const r = seg.feed(frameFeatures(asHands(fr)), (t += 33)); if (r) out.push(r); }
  for (let i = 0; i < 30; i++) { const r = seg.feed(null, (t += 33)); if (r) out.push(r); }
  return out;
}

const rec = new SignRecognizer();
const segsPerRep = {};
for (const [sign, reps] of Object.entries(data)) {
  segsPerRep[sign] = reps.map(segment);
  const noHands = reps.map((r) => r.filter((f) => f.length === 0).length / r.length);
  console.log(`${sign}: frames with no hand detected per rep = ${noHands.map((x) => (100 * x).toFixed(0) + "%").join(", ")}; segments per rep = ${segsPerRep[sign].map((s) => s.length).join(",")}`);
}
for (const [sign, reps] of Object.entries(segsPerRep)) {
  if (hold.includes(sign)) continue;
  for (let k = 0; k < Math.min(train, reps.length); k++) if (reps[k][0]) rec.addSample(sign, reps[k][0]);
}
let ok = 0, wrong = 0, rejected = 0, total = 0;
const rows = [];
for (const [sign, reps] of Object.entries(segsPerRep)) {
  const isHold = hold.includes(sign);
  for (let k = isHold ? 0 : train; k < reps.length; k++) {
    const seq = reps[k][0];
    if (!seq) { rows.push(`${sign} rep${k}: NO SEGMENT`); total++; rejected++; continue; }
    const p = rec.predict(seq);
    total++;
    const good = isHold ? !p.accepted : p.accepted && p.label === sign.toLowerCase();
    if (good) ok++; else if (p.accepted) wrong++; else rejected++;
    rows.push(`${isHold ? "[untaught] " : ""}${sign} rep${k}: ${p.accepted ? "→ " + p.label : "unknown (" + p.reason + ")"}  d=${p.distance.toFixed(2)} thr=${p.threshold.toFixed(2)} margin=${p.margin.toFixed(2)}  ${good ? "OK" : "WRONG"}`);
  }
}
console.log(rows.join("\n"));
console.log(`\nresult: ${ok}/${total} correct, ${wrong} wrong label, ${rejected} not recognised (train reps per sign = ${train}, taught signs = ${rec.labels().join(", ")})`);
