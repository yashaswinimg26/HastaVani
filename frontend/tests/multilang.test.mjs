import test from "node:test";
import assert from "node:assert/strict";
import { detectTypedLanguage } from "../src/app/scriptlang.js";

test("typed text: language from the writing system", () => {
  assert.equal(detectTypedLanguage("ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?"), "kn-IN");
  assert.equal(detectTypedLanguage("आपका घर कहाँ है?"), "hi-IN");
  assert.equal(detectTypedLanguage("உங்கள் வீடு எங்கே?"), "ta-IN");
  assert.equal(detectTypedLanguage("మీ ఇల్లు ఎక్కడ?"), "te-IN");
});
test("Latin, numbers and empty text are not an Indian language (treated as English, as before)", () => {
  assert.equal(detectTypedLanguage("Where is your home?"), null);
  assert.equal(detectTypedLanguage("12345 ?!"), null);
  assert.equal(detectTypedLanguage(""), null);
  assert.equal(detectTypedLanguage(undefined), null);
});
test("mixed text: the script with the most letters wins", () => {
  assert.equal(detectTypedLanguage("मेरा नाम Ravi है"), "hi-IN");
  assert.equal(detectTypedLanguage("ನನ್ನ name Ravi"), "kn-IN");
});

import { addEntry, toCSV } from "../src/sign2speech/history.js";
test("history keeps the output language of each sentence (old entries default to Kannada)", () => {
  let h = addEntry([], { tokens: ["hello"], english: "Hello.", kannada: "नमस्ते", language: "hi-IN" }, 1);
  assert.equal(h[0].language, "hi-IN");
  h = addEntry(h, { tokens: ["thanks"], english: "Thank you.", kannada: "ಧನ್ಯವಾದ" }, 2);
  assert.equal(h[0].language, "kn-IN");
  const csv = toCSV(h);
  assert.match(csv.split("\r\n")[0], /"language"$/);
  assert.match(csv, /"hi-IN"$/m);
});
