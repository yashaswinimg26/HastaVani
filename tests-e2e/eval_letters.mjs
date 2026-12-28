// Evaluates the letter recogniser on MediaPipe landmarks of the reference photos.
// "cropped" = the repo's 400x400 resized copies of THE SAME 26 photos: near-duplicates, so this is only a robustness
// check against cropping/rescaling - it is NOT an independent test and says nothing about other people or webcams.
import { readFileSync } from "node:fs";
import { LetterRecognizer } from "../frontend/src/sign2speech/letters.js";
const split = JSON.parse(readFileSync(new URL("./fixtures/photo_landmarks.json", import.meta.url)));
const rec = LetterRecognizer.fromJSON(JSON.parse(readFileSync(new URL("../frontend/public/letters/isl_letters_reference.json", import.meta.url))));
let ok = 0, wrong = 0, unk = 0, n = 0; const wrongList = [], unkList = [];
for (const [L, hands] of Object.entries(split.cropped)) {
  if (!hands.length) continue;
  n++;
  const p = rec.predict(hands);
  if (p.accepted && p.letter === L) ok++;
  else if (p.accepted) { wrong++; wrongList.push(`${L}->${p.letter}`); }
  else { unk++; unkList.push(`${L}(${p.reason}${p.best ? ", nearest " + p.best : ""})`); }
}
console.log(`cropped copies with a detected hand: ${n}\n  correct ${ok}, wrong ${wrong} [${wrongList.join(" ")}], not recognised ${unk} [${unkList.join("; ")}]`);
// separability of the references themselves: distance of each reference to its nearest OTHER letter
const letters = rec.letters(), rows = [];
for (const L of letters) {
  const me = rec.refs.find((r) => r.letter === L);
  const others = rec.refs.filter((r) => r.letter !== L);
  let best = { d: Infinity, l: "" };
  for (const o of others) { const d = Math.min(poseDist(me.feat, o.feat)); if (d < best.d) best = { d, l: o.letter }; }
  rows.push([L, best.l, best.d]);
}
import { poseDistance } from "../frontend/src/sign2speech/letters.js";
function poseDist(a, b) { return poseDistance(a, b); }
rows.sort((a, b) => a[2] - b[2]);
console.log("closest pairs of reference letters (small = easily confused):", rows.slice(0, 6).map((r) => `${r[0]}~${r[1]} ${r[2].toFixed(2)}`).join(", "));
if (process.argv.includes("--list")) {
  const good = [];
  for (const [L, hands] of Object.entries(split.cropped)) if (hands.length) { const p = rec.predict(hands); if (p.accepted && p.letter === L) good.push(L); }
  console.log("correct on cropped copies:", good.join(""));
}
