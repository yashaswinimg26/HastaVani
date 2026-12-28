/**
 * expression.js - sentence-level facial markers from the grammar step.
 * isl.sentences[].nmm = {question: "wh" | "yes_no" | null, negation_headshake: bool}; faceMap (public/signs/face_map.json) gives the strengths.
 * Nothing here is verified by an ISL signer; the map is meant to be edited.
 */
export function expressionFor(isl, faceMap) {
  const out = { browUp: 0, browDown: 0, shake: 0 };
  if (!faceMap) return out;
  for (const s of isl?.sentences ?? []) {
    const n = s.nmm || {};
    const q = n.question === "wh" ? faceMap.wh_question : n.question === "yes_no" ? faceMap.yes_no_question : null;
    for (const m of [q, n.negation_headshake ? faceMap.negation_headshake : null]) {
      if (!m) continue;
      for (const k of Object.keys(out)) out[k] = Math.max(out[k], m[k] || 0);
    }
  }
  return out;
}
