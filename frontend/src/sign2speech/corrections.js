/**
 * corrections.js - "the app guessed the wrong sign" feedback.
 *  - Fixing the sentence in front of you needs no consent (it only changes the sentence).
 *  - A correction is SAVED for later review only if the person has given consent; records are kept in this browser, exported by hand,
 *    marked verified:false, and NEVER used to retrain a model automatically.
 */
export const CORR_KEY = "hastavani-corrections-v1";
export const CORR_MAX = 500;

export function loadCorrections(st = globalThis.localStorage) {
  try { const a = JSON.parse(st.getItem(CORR_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
export function saveCorrections(list, st = globalThis.localStorage) {
  try { st.setItem(CORR_KEY, JSON.stringify(list.slice(0, CORR_MAX))); } catch { /* storage blocked */ }
}
/** returns null (and stores nothing) when consent is missing or the label is empty/unchanged */
export function makeCorrection({ predicted, corrected, confidence, modelVersion, consent }, now = Date.now()) {
  if (!consent) return null;
  const p = String(predicted || "").trim(), c = String(corrected || "").trim();
  if (!p || !c || p === c) return null;
  return { id: now + "-" + Math.random().toString(36).slice(2, 7), at: now, predicted: p, corrected: c,
    confidence: confidence == null ? null : +Number(confidence).toFixed(3), modelVersion: modelVersion || "unknown", verified: false };
}
export function toJSONText(list) { return JSON.stringify({ format: "hastavani-corrections-v1", note: "unverified; not used for automatic retraining", entries: list }, null, 1); }
/** validate an import: only well-formed, unverified-by-default records survive */
export function parseCorrections(text) {
  const j = JSON.parse(text);
  const arr = Array.isArray(j) ? j : j.entries;
  if (!Array.isArray(arr)) throw new Error("Not a corrections file");
  return arr.filter((e) => e && typeof e.predicted === "string" && typeof e.corrected === "string" && e.predicted !== e.corrected)
    .map((e) => ({ id: String(e.id || Date.now() + "-" + Math.random().toString(36).slice(2, 7)), at: +e.at || Date.now(), predicted: e.predicted, corrected: e.corrected,
      confidence: e.confidence ?? null, modelVersion: String(e.modelVersion || "unknown"), verified: false }));
}
