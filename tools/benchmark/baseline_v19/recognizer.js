/**
 * recognizer.js - a TEACHABLE sign recogniser (few-shot): it knows only the signs you showed it.
 *
 * Each taught sign keeps a few example sequences (frame features).  A new sequence is resampled to a fixed length,
 * compared to every example with DTW (dynamic time warping, so slow/fast signing both work) and the closest label
 * wins.  A result is only ACCEPTED when
 *   - the distance is below that label's own threshold (1.6 x the largest distance between its own examples, or a
 *     global default when it has only one example), and
 *   - it is clearly closer than the next-best label (margin).
 * Otherwise the answer is "unknown" - it never guesses.
 * This is not a trained ISL model; see README for how a trained model could replace it (same predict() interface).
 */
export const REC_DEFAULTS = {
  frames: 16, band: 4, defaultMaxDistance: 1.6, thresholdScale: 1.6, minMargin: 0.25,
  mirror: true,          // also match a left-handed version of every taught sign (mirror copies are never stored, only computed)
  mirrorPenalty: 1.15,   // ...but prefer the same-handed version a little
  locGain: 6,            // weight of the hand PATH relative to hand SHAPE (path is in picture units, shape in hand-size units)
  absLoc: 0.25,          // how much of the absolute picture position is kept (0 = path only, signer may sit anywhere)
  kBest: 2,              // with 3+ examples a label's distance is the mean of its 2 closest examples (one odd example cannot decide)
};

// feature layout (features.js): [0..59] slot0 shape, [60..119] slot1 shape, [120..123] wrist x,y per slot,
// [124,125] wrist-to-wrist vector, [126,127] hand-present flags.
const LOC = 120, VEC = 124, FLAG = 126;

/** Mirror a (resampled) sequence: swap hands, flip x. Used for left-handed signers. */
export function mirrorSeq(seq) {
  return seq.map((f) => {
    const g = new Float32Array(f.length);
    for (let h = 0; h < 2; h++) for (let i = 0; i < 60; i++) {
      const v = f[h * 60 + i];
      g[(1 - h) * 60 + i] = i % 3 === 0 ? -v : v;   // x of every landmark flips
    }
    for (let h = 0; h < 2; h++) {
      g[LOC + (1 - h) * 2] = f[FLAG + h] ? 1 - f[LOC + h * 2] : 0;
      g[LOC + (1 - h) * 2 + 1] = f[FLAG + h] ? f[LOC + h * 2 + 1] : 0;
      g[FLAG + (1 - h)] = f[FLAG + h];
    }
    g[VEC] = f[VEC];       // right-minus-left x is unchanged by mirror + swap
    g[VEC + 1] = -f[VEC + 1];
    return g;
  });
}

/** Position-invariant copy: the hand PATH is kept (wrist minus its own average) so signer position/distance does not matter. */
export function prep(seq, o = REC_DEFAULTS) {
  const out = seq.map((f) => Float32Array.from(f));
  for (let h = 0; h < 2; h++) {
    let mx = 0, my = 0, n = 0;
    for (const f of seq) if (f[FLAG + h]) { mx += f[LOC + h * 2]; my += f[LOC + h * 2 + 1]; n++; }
    if (!n) continue;
    mx /= n; my /= n;
    for (let i = 0; i < seq.length; i++) if (seq[i][FLAG + h]) {
      out[i][LOC + h * 2] = (seq[i][LOC + h * 2] - mx) * o.locGain + mx * o.absLoc;
      out[i][LOC + h * 2 + 1] = (seq[i][LOC + h * 2 + 1] - my) * o.locGain + my * o.absLoc;
    }
  }
  return out;
}

/** Linear resampling in time to n frames. */
export function resample(seq, n) {
  const m = seq.length;
  if (m === 0) throw new Error("empty sequence");
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = n === 1 ? 0 : (i * (m - 1)) / (n - 1);
    const a = Math.floor(p);
    const b = Math.min(a + 1, m - 1);
    const t = p - a;
    const f = new Float32Array(seq[a].length);
    for (let k = 0; k < f.length; k++) f[k] = seq[a][k] * (1 - t) + seq[b][k] * t;
    out.push(f);
  }
  return out;
}

function frameDist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s / a.length) * 4; // x4: puts typical same-sign distances around 0.2-1
}

/** DTW distance between two equal-length resampled sequences, Sakoe-Chiba band, normalised by path length. */
export function dtw(a, b, band = 4) {
  const n = a.length;
  const INF = 1e9;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(n + 1).fill(INF));
  D[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(1, i - band); j <= Math.min(n, i + band); j++) {
      const c = frameDist(a[i - 1], b[j - 1]);
      D[i][j] = c + Math.min(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1]);
    }
  }
  return D[n][n] / (2 * n);
}

export class SignRecognizer {
  constructor(opts = {}) {
    this.o = { ...REC_DEFAULTS, ...opts };
    this.samples = new Map(); // label -> [resampled sequence]
    this._cache = new WeakMap(); // sequence -> {p: prepped, m: prepped mirror}
    this.bank = new Map();       // label -> [resampled sequence]: built-in vocabulary (from a dataset). Never saved with the user's signs.
    this._spread = new Map();
  }

  /** Adds a built-in vocabulary (a few-shot file made from a dataset). It is used for recognising but not exported/saved. */
  addBank(other) {
    let n = 0;
    for (const [k, arr] of other.samples) {
      if (!this.bank.has(k)) this.bank.set(k, []);
      for (const sq of arr) { this.bank.get(k).push(resample(sq, this.o.frames)); n++; }
    }
    this._spread.clear();
    return n;
  }

  bankLabels() { return [...this.bank.keys()].sort(); }

  /** user examples + bank examples of one label */
  _examples(label) { return [...(this.samples.get(label) ?? []), ...(this.bank.get(label) ?? [])]; }

  _labelSet() { return new Set([...this.samples.keys(), ...this.bank.keys()]); }

  _prepped(seq) {
    let c = this._cache.get(seq);
    if (!c) {
      c = { p: prep(seq, this.o), m: null };
      this._cache.set(seq, c);
    }
    if (this.o.mirror && !c.m) c.m = prep(mirrorSeq(seq), this.o);
    return c;
  }

  labels() {
    return [...this.samples.keys()].sort();
  }

  count(label) {
    return this.samples.get(label)?.length ?? 0;
  }

  addSample(label, seq) {
    const key = String(label).trim().toLowerCase();
    if (!key) throw new Error("label is empty");
    if (!this.samples.has(key)) this.samples.set(key, []);
    this.samples.get(key).push(resample(seq, this.o.frames));
    return key;
  }

  /** Adds every example from another recogniser (new words are added, existing words get more examples). */
  merge(other) {
    let added = 0;
    for (const [k, arr] of other.samples) {
      if (!this.samples.has(k)) this.samples.set(k, []);
      for (const s of arr) { this.samples.get(k).push(resample(s, this.o.frames)); added++; }
    }
    return added;
  }

  removeLabel(label) {
    this.samples.delete(label);
  }

  removeLastSample(label) {
    const a = this.samples.get(label);
    if (a) {
      a.pop();
      if (!a.length) this.samples.delete(label);
    }
  }

  clear() {
    this.samples.clear();
  }

  /** Largest distance between two examples of the same label (null if fewer than two). */
  spread(label) {
    const a = this._examples(label);
    if (a.length < 2) return null;
    const key = label + "#" + a.length;
    if (this._spread.has(key)) return this._spread.get(key);
    let mx = 0;
    for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) mx = Math.max(mx, dtw(this._prepped(a[i]).p, this._prepped(a[j]).p, this.o.band));
    this._spread.set(key, mx);
    return mx;
  }

  maxDistance(label) {
    const s = this.spread(label);
    return s == null ? this.o.defaultMaxDistance : Math.max(s * this.o.thresholdScale, 0.25);
  }

  /** -> {label|null, accepted, distance, threshold, margin, ranked:[{label,distance}], reason} */
  predict(seq) {
    if (this.samples.size === 0 && this.bank.size === 0) return { label: null, accepted: false, ranked: [], reason: "no signs taught yet" };
    const q = this._prepped(resample(seq, this.o.frames)).p;
    const ranked = [];
    for (const label of this._labelSet()) {
      const ds = [];
      for (const s of this._examples(label)) {
        const c = this._prepped(s);
        let d = dtw(q, c.p, this.o.band);
        if (c.m) d = Math.min(d, dtw(q, c.m, this.o.band) * this.o.mirrorPenalty);
        ds.push(d);
      }
      ds.sort((x, y) => x - y);
      const k = ds.length >= 3 ? this.o.kBest : 1;
      ranked.push({ label, distance: ds.slice(0, k).reduce((a, b) => a + b, 0) / k });
    }
    ranked.sort((x, y) => x.distance - y.distance);
    // softmax-style confidence over the labels (1 = only one plausible label)
    const tau = Math.max(ranked[0].distance * 0.2, 0.04);
    const w = ranked.map((r) => Math.exp(-(r.distance - ranked[0].distance) / tau));
    const wsum = w.reduce((a, b) => a + b, 0);
    ranked.forEach((r, i) => { r.confidence = w[i] / wsum; });
    const top = ranked[0];
    const threshold = this.maxDistance(top.label);
    const second = ranked[1]?.distance;
    const margin = second == null ? 1 : (second - top.distance) / Math.max(second, 1e-6);
    let accepted = true;
    let reason = "ok";
    if (top.distance > threshold) {
      accepted = false;
      reason = "too different from the taught examples";
    } else if (margin < this.o.minMargin) {
      accepted = false;
      reason = `too close to "${ranked[1].label}"`;
    }
    return { label: accepted ? top.label : null, best: top.label, accepted, distance: top.distance, threshold, margin, ranked,
      confidence: top.confidence, suggestions: ranked.slice(0, 3), reason };
  }

  toJSON() {
    return {
      format: "isl-bridge-fewshot-v1",
      frames: this.o.frames,
      signs: Object.fromEntries([...this.samples].map(([k, arr]) => [k, arr.map((s) => s.map((f) => Array.from(f, (v) => +v.toFixed(4))))])),
    };
  }

  static fromJSON(j, opts) {
    if (j?.format !== "isl-bridge-fewshot-v1") throw new Error("not an isl-bridge few-shot file");
    const r = new SignRecognizer({ ...opts, frames: j.frames });
    for (const [k, arr] of Object.entries(j.signs)) r.samples.set(k, arr.map((s) => s.map((f) => Float32Array.from(f))));
    return r;
  }
}
