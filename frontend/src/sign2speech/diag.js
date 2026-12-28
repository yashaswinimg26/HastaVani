/**
 * diag.js - v21 live measurements for the optional diagnostic panel (DiagPanel.jsx) and the Test Lab.
 * Everything is a no-op while `diag.enabled` is false, so normal use pays nothing.
 *
 * Stages of one sign, in the order they happen:
 *   capture -> inference   : camera picture taken -> MediaPipe landmarks ready (tracker.js, includes any wait behind the previous frame)
 *   features               : landmarks -> 128 numbers (features.js)
 *   segmentation           : feeding the segmenter (cheap), plus the WAIT the segmenter needs after the hand stops (stillMs) - measured separately
 *   recognition            : DTW / shortlist / thresholds (recognizer.js)
 *   end-of-sign -> shown   : the moment the hand stopped moving until the word is on the screen (this is what the user feels)
 */
const KEEP = 200;
export const diag = {
  enabled: false,
  stages: {},      // name -> number[] (ring of the last KEEP values, ms)
  counters: { frames: 0, handFrames: 0, signs: 0, accepted: 0, rejected: 0 },
  tracker: null,   // last onStats() object from tracker.js
  seg: null,       // {state, fps, win}
  last: null,      // last prediction explanation (see SignRecognizer.explain) + timings
  listeners: new Set(),
};

export function setDiag(on) { diag.enabled = !!on; if (!on) { diag.stages = {}; } }
export function mark(stage, ms) {
  if (!diag.enabled || !(ms >= 0)) return;
  const a = diag.stages[stage] || (diag.stages[stage] = []);
  a.push(ms); if (a.length > KEEP) a.shift();
}
export function count(name, d = 1) { if (diag.enabled) diag.counters[name] = (diag.counters[name] || 0) + d; }
export function pct(a, q) { if (!a?.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }
export function summary() {
  const out = {};
  for (const [k, a] of Object.entries(diag.stages)) out[k] = { n: a.length, mean: a.reduce((x, y) => x + y, 0) / (a.length || 1), p95: pct(a, 0.95), last: a[a.length - 1] };
  return out;
}
export function setLast(info) { if (diag.enabled) diag.last = info; }
