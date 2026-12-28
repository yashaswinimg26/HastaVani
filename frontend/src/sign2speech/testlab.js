/**
 * testlab.js - v21 real-webcam test workflow (pure logic; the screen is TestLab.jsx, the offline version is tools/benchmark/eval_real.mjs).
 *
 * A "test recording" is one sign signed in front of the camera AFTER the examples were taught: {expected, frames:[Float32Array], meta}.
 * Test recordings are stored separately from taught examples and are never used for teaching, so the numbers describe signs the recogniser
 * has not seen.  Nothing here makes up data: every figure comes from recordings the user made.
 *
 * Definitions (n = all test recordings, "taught" = expected label has examples):
 *   correct      = accepted and label == expected            wrong = accepted and label != expected          rejected = not accepted
 *   accuracy     = correct / n            (rejections count as misses)
 *   precision    = correct / (correct + wrong)               (of the words it spoke, how many were right)
 *   coverage     = (correct + wrong) / n                      (how often it dared to answer)
 *   recall(sign) = correct for that sign / tests of that sign
 *   false-accept = for tests whose expected sign was NOT taught: accepted / such tests  (needs "not taught" recordings, optional)
 *   top1         = best-ranked label == expected, ignoring all thresholds (is the right sign at least the nearest one?)
 */
import { resample } from "./recognizer.js";

export const TEST_FORMAT = "isl-bridge-testrecordings-v1";

export function toJSON(tests) {
  return { format: TEST_FORMAT, tests: tests.map((t) => ({ expected: t.expected, meta: t.meta || {}, frames: t.frames.map((f) => Array.from(f, (v) => +v.toFixed(4))) })) };
}
export function fromJSON(j) {
  if (j?.format !== TEST_FORMAT) throw new Error("not an isl-bridge test-recordings file");
  return j.tests.map((t) => ({ expected: t.expected, meta: t.meta || {}, frames: t.frames.map((f) => Float32Array.from(f)) }));
}

/** run every test recording through the recogniser. opts (thresholdScale, minMargin, minConfidence, preset...) are applied temporarily. */
export function run(rec, tests, opts = null) {
  const saved = rec.o;
  if (opts) rec.setOptions(opts);
  try {
    const taught = new Set(rec.labels());
    return tests.map((t, idx) => {
      const exp = String(t.expected).trim().toLowerCase();
      const t0 = performance.now();
      const p = rec.predict(t.frames);
      const ms = performance.now() - t0;
      const top1 = p.ranked?.[0]?.label ?? null;
      return {
        idx, expected: exp, taught: taught.has(exp), predicted: p.accepted ? p.label : null, best: top1, second: p.ranked?.[1]?.label ?? null,
        accepted: !!p.accepted, correct: !!p.accepted && p.label === exp, top1Right: top1 === exp,
        distance: p.distance, threshold: p.threshold, margin: p.margin, confidence: p.confidence, reason: p.reason, recognitionMs: ms, frames: t.frames.length, meta: t.meta || {},
      };
    });
  } finally { if (opts) { rec.o = saved; rec.setOptions({}); } }
}

export function metrics(results) {
  const taughtRows = results.filter((r) => r.taught), unk = results.filter((r) => !r.taught);
  const n = taughtRows.length;
  const correct = taughtRows.filter((r) => r.correct).length;
  const wrong = taughtRows.filter((r) => r.accepted && !r.correct).length;
  const rejected = n - correct - wrong;
  const per = {};
  for (const r of taughtRows) { const p = (per[r.expected] ??= { n: 0, correct: 0, wrong: 0, rejected: 0, top1: 0, confusedWith: {} }); p.n++; if (r.correct) p.correct++; else if (r.accepted) { p.wrong++; p.confusedWith[r.predicted] = (p.confusedWith[r.predicted] || 0) + 1; } else { p.rejected++; if (r.best && r.best !== r.expected) p.confusedWith["(nearest " + r.best + ")"] = (p.confusedWith["(nearest " + r.best + ")"] || 0) + 1; } if (r.top1Right) p.top1++; }
  const ms = results.map((r) => r.recognitionMs).sort((a, b) => a - b);
  const lat = results.map((r) => r.meta?.totalMs).filter((x) => x != null).sort((a, b) => a - b);
  const q = (a, f) => (a.length ? a[Math.min(a.length - 1, Math.floor(f * a.length))] : null);
  return {
    tests: results.length, taughtTests: n, correct, wrong, rejected,
    accuracy: n ? correct / n : null, precision: correct + wrong ? correct / (correct + wrong) : null, coverage: n ? (correct + wrong) / n : null,
    top1IgnoringThresholds: n ? taughtRows.filter((r) => r.top1Right).length / n : null,
    notTaughtTests: unk.length, falseAcceptRate: unk.length ? unk.filter((r) => r.accepted).length / unk.length : null,
    recognitionMsMean: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null, recognitionMsP95: q(ms, 0.95),
    stoppedToResultMsMean: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : null, stoppedToResultMsP95: q(lat, 0.95),
    perSign: per,
  };
}

/** What would happen with other settings?  Re-judges the SAME recordings for a grid of thresholdScale x minMargin (minConfidence fixed).
 *  Use it to see the trade-off; pick settings that keep wrong-accepted low, not just the highest "correct". */
export function sweep(rec, tests, { scales = [1, 1.3, 1.6, 2, 2.5, 3, 4], margins = [0, 0.1, 0.25, 0.4], minConfidence = rec.o.minConfidence } = {}) {
  const out = [];
  for (const thresholdScale of scales) for (const minMargin of margins) {
    const m = metrics(run(rec, tests, { thresholdScale, minMargin, minConfidence }));
    out.push({ thresholdScale, minMargin, minConfidence, correct: m.correct, wrong: m.wrong, rejected: m.rejected, accuracy: m.accuracy, precision: m.precision, coverage: m.coverage, falseAcceptRate: m.falseAcceptRate });
  }
  return out;
}

/** Suggest the settings with the highest accuracy among those whose wrong-accepted rate stays under maxWrongRate (default 5 % of tests). */
export function suggest(rows, n, maxWrongRate = 0.05) {
  const ok = rows.filter((r) => r.wrong / Math.max(n, 1) <= maxWrongRate);
  return (ok.length ? ok : rows).slice().sort((a, b) => b.correct - a.correct || a.wrong - b.wrong || a.thresholdScale - b.thresholdScale)[0] || null;
}

export function toCSV(results) {
  const cols = ["expected", "predicted", "correct", "accepted", "best", "second", "distance", "threshold", "margin", "confidence", "reason", "recognitionMs", "frames", "totalMs", "waitMs", "fps", "droppedFrames", "inferMs", "taught"];
  const esc = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
  const row = (r) => cols.map((c) => esc(c in r ? (typeof r[c] === "number" ? +r[c].toFixed(4) : r[c]) : r.meta?.[c] != null ? +(+r.meta[c]).toFixed?.(2) ?? r.meta[c] : "")).join(",");
  return [cols.join(","), ...results.map(row)].join("\n");
}
export { resample };
