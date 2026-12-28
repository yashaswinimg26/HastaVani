/**
 * confidence.js - turns a recogniser result into what the user sees: a percentage and one of four states.
 * Idea (re-implemented, no code copied) from SignVision ISL's "confidence confirmation state machine": >= 85% confirmed,
 * 70-85% tentative, below that unclear.  Here a result the recogniser itself rejected can never be "confirmed".
 * The percentage is the recogniser's confidence RELATIVE TO THE SIGNS IT KNOWS (softmax over distances), not a probability of being right.
 */
export const CONF_LEVELS = { confirmed: 0.85, tentative: 0.7 };

export function confidenceState(result) {
  if (!result || result.confidence == null) return { percent: null, state: "none" };
  const c = Math.max(0, Math.min(1, result.confidence));
  const percent = Math.round(c * 100);
  if (!result.accepted) return { percent, state: c >= CONF_LEVELS.tentative ? "tentative" : "unclear" };
  if (c >= CONF_LEVELS.confirmed) return { percent, state: "confirmed" };
  if (c >= CONF_LEVELS.tentative) return { percent, state: "tentative" };
  return { percent, state: "unclear" };
}
