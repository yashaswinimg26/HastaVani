// Builds frontend/public/letters/isl_letters_reference.json from MediaPipe landmarks of the reference photos.
// usage: node build_letter_refs.mjs photos_split.json  (photos_split.json = {"original": {"A":[hand,...],...}} from extract_photos.py)
import { readFileSync, writeFileSync } from "node:fs";
import { LetterRecognizer } from "../../frontend/src/sign2speech/letters.js";
const split = JSON.parse(readFileSync(process.argv[2]));
const rec = new LetterRecognizer();
const missing = [];
for (const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  const hands = split.original[L] || [];
  if (!hands.length) { missing.push(L); continue; }
  rec.add(L, hands, "yatharth77/ISL-gesture-recognition photo");
}
const out = rec.toJSON();
out.meta = {
  source: "One photo per letter from github.com/yatharth77/Indian-Sign-Language-Gesture-Recognition (media/Alphabets), landmarks by MediaPipe Hands. Photos are NOT included.",
  licence_note: "The source repository has no LICENSE file. Credit the authors and ask permission before public/commercial use.",
  letters_without_reference: missing,
  verified_by_isl_signer: false,
  note: "Only one reference per letter; MediaPipe found fewer hands than visible for several two-hand letters. Add your own examples in the app.",
};
writeFileSync("../../frontend/public/letters/isl_letters_reference.json", JSON.stringify(out));
console.log("letters with a reference:", rec.letters().join(""), "| missing:", missing.join(""));
