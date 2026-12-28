/**
 * rolling.js - CONTINUOUS recognition: a sliding window of the last ~2 s of hand frames is classified every `stepMs`, and a word is
 * reported only when the SAME word is accepted `votes` times in a row (so one noisy window never speaks).
 * This is the alternative to segmenter.js, which waits for a pause between signs.  Same idea as the rolling 30-frame window of the
 * MOPGRU paper's real-time demo, written from scratch (no code copied).
 *
 * After a word is reported the window is cleared and that word is blocked until the hands leave the picture for `releaseMs` or a
 * different word is stably recognised - so one sign is never repeated while the hands stay up.
 * predict(frames) must return {accepted, label, confidence} (recogniser / SeqModel / combine()).
 */
export const ROLLING_DEFAULTS = { windowMs: 2000, stepMs: 250, minFrames: 8, votes: 3, minMeanConfidence: 0, releaseMs: 700, minMotion: 0 };

export class RollingRecognizer {
  constructor(predict, opts = {}) {
    this.predict = predict;
    this.o = { ...ROLLING_DEFAULTS, ...opts };
    this.reset();
  }

  reset() {
    this.buf = [];            // {t, f}
    this.lastSeen = -Infinity;
    this.lastStep = -Infinity;
    this.streak = { label: null, n: 0, conf: 0 };
    this.blocked = null;      // word already reported, ignored until release
    this.lastPred = null;
  }

  /** feature: Float32Array | null (no hands); tMs: timestamp.  Returns {label, confidence, frames} when a word is confirmed, else null. */
  feed(feature, tMs) {
    const o = this.o;
    if (!feature) {
      if (tMs - this.lastSeen >= o.releaseMs) { this.blocked = null; this.buf = []; this.streak = { label: null, n: 0, conf: 0 }; }
      return null;
    }
    this.lastSeen = tMs;
    this.buf.push({ t: tMs, f: feature });
    while (this.buf.length && tMs - this.buf[0].t > o.windowMs) this.buf.shift();
    if (this.buf.length < o.minFrames || tMs - this.lastStep < o.stepMs) return null;
    this.lastStep = tMs;
    const frames = this.buf.map((b) => b.f);
    const p = this.predict(frames);
    this.lastPred = p;
    if (!p || !p.accepted || !p.label) { this.streak = { label: null, n: 0, conf: 0 }; return null; }
    const s = this.streak;
    this.streak = s.label === p.label ? { label: p.label, n: s.n + 1, conf: s.conf + (p.confidence ?? 1) } : { label: p.label, n: 1, conf: p.confidence ?? 1 };
    if (this.streak.n < o.votes) return null;
    const mean = this.streak.conf / this.streak.n;
    if (mean < o.minMeanConfidence) return null;
    if (this.blocked === p.label) return null;           // same sign still being held up: not a new word
    this.blocked = p.label;
    this.buf = []; this.streak = { label: null, n: 0, conf: 0 };
    return { label: p.label, confidence: mean, frames, prediction: p };
  }
}
