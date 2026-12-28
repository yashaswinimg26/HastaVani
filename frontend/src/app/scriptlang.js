// Which Indian language was TYPED, judged from the writing system. Used when the person types or pastes text instead of speaking.
// Returns a Sarvam language code, or null for Latin/other text (which is treated as English, as before).
// Devanagari is mapped to Hindi (Marathi and Nepali also use it, but only Hindi is offered here).
const RANGES = [
  ["kn-IN", /[\u0C80-\u0CFF]/g],
  ["te-IN", /[\u0C00-\u0C7F]/g],
  ["ta-IN", /[\u0B80-\u0BFF]/g],
  ["hi-IN", /[\u0900-\u097F]/g],
];
export function detectTypedLanguage(text) {
  let best = null, bestN = 0;
  for (const [code, re] of RANGES) {
    const n = (String(text || "").match(re) || []).length;
    if (n > bestN) { best = code; bestN = n; }
  }
  return best;   // the script with the most letters wins, so a Hindi sentence with one English word stays Hindi
}
