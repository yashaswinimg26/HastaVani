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
const SHAPE_LEN = 60;   // numbers per hand shape (20 landmarks x 3), see features.js
export const REC_DEFAULTS = {
  frames: 16, band: 4, defaultMaxDistance: 1.6, thresholdScale: 1.6, minMargin: 0.25,
  sepFloor: 0.75,        // v22: see maxDistance(); 0 = v19/v20 behaviour
  mirror: true,          // also match a left-handed version of every taught sign (mirror copies are never stored, only computed)
  mirrorPenalty: 1.15,   // ...but prefer the same-handed version a little
  locGain: 6,            // weight of the hand PATH relative to hand SHAPE (path is in picture units, shape in hand-size units)
  absLoc: 0.25,          // how much of the absolute picture position is kept (0 = path only, signer may sit anywhere)
  kBest: 2,              // with 3+ examples a label's distance is the mean of its 2 closest examples (one odd example cannot decide)
  derivedGain: 1,        // v20: weight of the derived finger descriptors (joint angles, fingertip distances) next to the raw landmark shape; 0 = v19 behaviour
  shortlist: 16,         // v21: 16 (v20: 8) - only the 16 labels whose AVERAGE pose is closest to the query are compared with full DTW (0 = compare all)
  prune: true,           // v20: stop a DTW comparison as soon as it can no longer reach the top labels (the answer does not change, see tests)
  minConfidence: 0.5,    // v20: a result below this confidence (share among the known signs) is never accepted, whatever the distance
  augment: 2,            // v20: extra copies per taught example made by small, realistic changes (hand tilt, landmark noise, path size, speed). 0 = off
  faceGain: 1.2,         // v24: weight of the FACE-RELATIVE hand position (palm-to-nose distance in face widths, nearest fingertip to nose); 0 = off (v22/v23 behaviour).
                         // Used only when BOTH the new attempt and the taught example were recorded with a face found; otherwise ignored for that comparison.
  pruneSlack: 1.6,       // ...a label is only cut off when its partial cost is already this many times worse than the 4th-best label so far
};

/** v21: named option sets, so the old behaviour can always be switched back on (and both compared on the same recordings).
 *  v19 = the recogniser of the v19 zip; v20 = faster/safer matching; v21 = v20 with the shortlist only used for large vocabularies
 *  (a pre-filter can drop the right sign - explain() reports it).  The hand-slot change of v21 is in features.js and is not part of a preset;
 *  old saved examples are migrated automatically (canonicalizeSeq). */
export const REC_PRESETS = {
  v19: { derivedGain: 0, augment: 0, shortlist: 0, prune: false, minConfidence: 0, sepFloor: 0, faceGain: 0 },
  v20: { derivedGain: 1, augment: 2, shortlist: 8, prune: true, minConfidence: 0.5, sepFloor: 0, faceGain: 0 },
  v21: { derivedGain: 1, augment: 2, shortlist: 16, prune: true, minConfidence: 0.5, sepFloor: 0, faceGain: 0 },
  v22: { derivedGain: 1, augment: 2, shortlist: 16, prune: true, minConfidence: 0.5, sepFloor: 0.75, faceGain: 0 },
  v24: { derivedGain: 1, augment: 2, shortlist: 16, prune: true, minConfidence: 0.5, sepFloor: 0.75, faceGain: 1.2 },
};

// feature layout (features.js): [0..59] slot0 shape, [60..119] slot1 shape, [120..123] wrist x,y per slot,
// [124,125] wrist-to-wrist vector, [126,127] hand-present flags.
const LOC = 120, VEC = 124, FLAG = 126;
// v24 optional face block (features.js): [128..130] slot 0 (palm-nose dx, dy, nearest fingertip-nose), [131..133] slot 1, [134] face-found flag
const FACE_AT = 128, FACE_LEN = 7, FACE_FLAG = 134;

/** Mirror a (resampled) sequence for the other-handed signer.  A two-handed sign swaps the slots; a sign that only ever uses slot 0 (one hand) stays in
 *  slot 0.  Decided for the whole sequence, not frame by frame, so a frame where one hand of a two-handed sign was missed is still swapped. x flips. */
export function mirrorSeq(seq) {
  const two = seq.some((f) => f[FLAG] && f[FLAG + 1]) || seq.some((f) => f[FLAG + 1]);
  return seq.map((f) => {
    const g = new Float32Array(f.length);
    for (let h = 0; h < 2; h++) for (let i = 0; i < 60; i++) {
      const v = f[h * 60 + i];
      g[(two ? 1 - h : h) * 60 + i] = i % 3 === 0 ? -v : v;   // x of every landmark flips
    }
    for (let h = 0; h < 2; h++) {
      const to = two ? 1 - h : h;
      g[LOC + to * 2] = f[FLAG + h] ? 1 - f[LOC + h * 2] : 0;
      g[LOC + to * 2 + 1] = f[FLAG + h] ? f[LOC + h * 2 + 1] : 0;
      g[FLAG + to] = f[FLAG + h];
    }
    g[VEC] = f[VEC];       // right-minus-left x is unchanged by mirror + swap
    g[VEC + 1] = -f[VEC + 1];
    if (f.length > FACE_FLAG) {   // v24 face block: x flips, hands swap like the shapes do
      for (let h = 0; h < 2; h++) {
        const to = two ? 1 - h : h;
        g[FACE_AT + to * 3] = -f[FACE_AT + h * 3]; g[FACE_AT + to * 3 + 1] = f[FACE_AT + h * 3 + 1]; g[FACE_AT + to * 3 + 2] = f[FACE_AT + h * 3 + 2];
      }
      g[FACE_FLAG] = f[FACE_FLAG];
    }
    return g;
  });
}

/** v21 migration of examples taught with v19/v20: a ONE-handed sign whose hand was stored in slot 1 ("Right" label) is moved to slot 0 (v21 keeps a lone
 *  hand in slot 0).  Only sequences that never use slot 0 are touched; two-handed signs are left exactly as taught.  Nothing is lost: it is a move. */
export function canonicalizeSeq(seq) {
  if (seq.some((f) => f[FLAG]) || !seq.some((f) => f[FLAG + 1])) return seq;
  return seq.map((f) => {
    if (!f[FLAG + 1]) return f;
    const g = Float32Array.from(f);
    for (let i = 0; i < 60; i++) { g[i] = f[60 + i]; g[60 + i] = 0; }
    g[LOC] = f[LOC + 2]; g[LOC + 1] = f[LOC + 3]; g[LOC + 2] = 0; g[LOC + 3] = 0; g[FLAG] = 1; g[FLAG + 1] = 0;
    if (f.length > FACE_FLAG) { for (let i = 0; i < 3; i++) { g[FACE_AT + i] = f[FACE_AT + 3 + i]; g[FACE_AT + 3 + i] = 0; } }
    return g;
  });
}

// ---- v20: derived hand descriptors, computed from the stored 128-number frame (so old taught/bank files keep working) ----
// Per hand: 14 finger-joint bend angles (thumb 2 + four fingers x 3, in radians/pi), 4 thumb-tip-to-fingertip distances,
// 3 neighbouring fingertip spreads, 1 "palm faces the camera" value |nz| = 22 numbers.  They do not change when the hand is rotated in
// the picture or moves closer/further, which is exactly what separates look-alike hand shapes (e.g. a closed fist with the thumb in/out).
const CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]; // landmark ids; wrist (0) is the origin
export const DERIVED_PER_HAND = 22;
const lmx = (f, o, i) => (i === 0 ? 0 : f[o + (i - 1) * 3]), lmy = (f, o, i) => (i === 0 ? 0 : f[o + (i - 1) * 3 + 1]), lmz = (f, o, i) => (i === 0 ? 0 : f[o + (i - 1) * 3 + 2]);
function bend(f, o, a, b, c) {           // angle between bone a->b and b->c, 0 = straight
  const ux = lmx(f, o, b) - lmx(f, o, a), uy = lmy(f, o, b) - lmy(f, o, a), uz = lmz(f, o, b) - lmz(f, o, a);
  const vx = lmx(f, o, c) - lmx(f, o, b), vy = lmy(f, o, c) - lmy(f, o, b), vz = lmz(f, o, c) - lmz(f, o, b);
  const d = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
  return d < 1e-9 ? 0 : Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / d))) / Math.PI;
}
function tipDist(f, o, a, b) { return Math.hypot(lmx(f, o, a) - lmx(f, o, b), lmy(f, o, a) - lmy(f, o, b), lmz(f, o, a) - lmz(f, o, b)); }
/** writes the 22 derived numbers of the hand whose shape starts at f[o] into out[at..] */
export function handDescriptor(f, o, out, at) {
  let k = at;
  out[k++] = bend(f, o, 1, 2, 3); out[k++] = bend(f, o, 2, 3, 4);                    // thumb
  for (let c = 1; c < 5; c++) { const [m, p, d, t] = CHAINS[c]; out[k++] = bend(f, o, 0, m, p); out[k++] = bend(f, o, m, p, d); out[k++] = bend(f, o, p, d, t); }
  for (const t of [8, 12, 16, 20]) out[k++] = tipDist(f, o, 4, t);                    // thumb tip to each fingertip
  for (const [a, b] of [[8, 12], [12, 16], [16, 20]]) out[k++] = tipDist(f, o, a, b); // finger spread
  const ax = lmx(f, o, 5), ay = lmy(f, o, 5), az = lmz(f, o, 5), bx = lmx(f, o, 17), by = lmy(f, o, 17), bz = lmz(f, o, 17);
  const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, nl = Math.hypot(nx, ny, nz);
  out[k++] = nl < 1e-9 ? 0 : Math.abs(nz) / nl;
}

/** Position-invariant copy: the hand PATH is kept (wrist minus its own average) so signer position/distance does not matter.
 *  v20: when o.derivedGain > 0 each frame also gets the derived descriptors of both hands appended (2 x 22 numbers). */
export function prep(seq, o = REC_DEFAULTS) {
  const g = o.derivedGain ?? 0, extra = g > 0 ? 2 * DERIVED_PER_HAND : 0, FB = 128 + extra;        // FB = where the face block sits in the prepared frame
  const out = seq.map((f) => { const r = new Float32Array(FB + FACE_LEN); r.set(f.length > 128 ? f.subarray(0, 128) : f); return r; });
  if (extra) for (const r of out) for (let h = 0; h < 2; h++) {
    if (!r[FLAG + h]) continue;
    handDescriptor(r, h * SHAPE_LEN, r, 128 + h * DERIVED_PER_HAND);
    for (let i = 0; i < DERIVED_PER_HAND; i++) r[128 + h * DERIVED_PER_HAND + i] *= g * 3;
  }
  // v24 face block: used only when most hand frames of this sequence have a face; frames without one repeat the nearest known frame
  let nHand = 0, nFace = 0;
  for (const f of seq) if (f[FLAG] || f[FLAG + 1]) { nHand++; if (f.length > FACE_FLAG && f[FACE_FLAG] > 0.5) nFace++; }
  out.face = (o.faceGain ?? 0) > 0 && nHand > 0 && nFace / nHand >= 0.6;
  if (out.face) {
    const gain = o.faceGain; let last = null;
    const known = seq.map((f) => f.length > FACE_FLAG && f[FACE_FLAG] > 0.5);
    const first = known.indexOf(true);
    for (let i = 0; i < seq.length; i++) {
      const src = known[i] ? seq[i] : last ?? seq[first];
      if (known[i]) last = seq[i];
      for (let h = 0; h < 2; h++) if (out[i][FLAG + h] && src[FACE_FLAG] > 0.5) for (let j = 0; j < 3; j++) out[i][FB + h * 3 + j] = src[FACE_AT + h * 3 + j] * gain;
    }
  }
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

// ---- v20: augmentation of taught examples (kept in memory only, never saved/exported) ----
function prng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gaussR = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(6.2831853 * r());
/** One plausible variant of a taught (already resampled) sequence: each hand tilted a little in the picture, small landmark noise, the
 *  hand path made a bit larger/smaller and shifted, and a mild time warp.  The signer's own variation is what DTW thresholds must absorb. */
export function augmentSeq(seq, seed, o = REC_DEFAULTS) {
  const r = prng(seed), n = seq.length, out = seq.map((f) => Float32Array.from(f));
  const tilt = [gaussR(r) * 0.12, gaussR(r) * 0.12], pathScale = 1 + gaussR(r) * 0.12, dx = gaussR(r) * 0.04, dy = gaussR(r) * 0.04;
  for (const f of out) for (let h = 0; h < 2; h++) {
    if (!f[FLAG + h]) continue;
    const c = Math.cos(tilt[h]), s2 = Math.sin(tilt[h]);
    for (let i = 0; i < 20; i++) {
      const x = f[h * 60 + i * 3], y = f[h * 60 + i * 3 + 1];
      f[h * 60 + i * 3] = x * c - y * s2 + gaussR(r) * 0.025; f[h * 60 + i * 3 + 1] = x * s2 + y * c + gaussR(r) * 0.025; f[h * 60 + i * 3 + 2] += gaussR(r) * 0.025;
    }
    f[LOC + h * 2] += dx; f[LOC + h * 2 + 1] += dy;
    if (f.length > FACE_FLAG && f[FACE_FLAG] > 0.5) { f[FACE_AT + h * 3] += gaussR(r) * 0.04; f[FACE_AT + h * 3 + 1] += gaussR(r) * 0.04; }
  }
  for (let h = 0; h < 2; h++) {                       // path size: scale the wrist path around its own mean
    let mx = 0, my = 0, k = 0;
    for (const f of out) if (f[FLAG + h]) { mx += f[LOC + h * 2]; my += f[LOC + h * 2 + 1]; k++; }
    if (!k) continue; mx /= k; my /= k;
    for (const f of out) if (f[FLAG + h]) { f[LOC + h * 2] = mx + (f[LOC + h * 2] - mx) * pathScale; f[LOC + h * 2 + 1] = my + (f[LOC + h * 2 + 1] - my) * pathScale; }
  }
  const warp = 1 + gaussR(r) * 0.12, m = Math.max(4, Math.round(n * Math.min(1.4, Math.max(0.7, warp))));
  return resample(resample(out, m), n);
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
    const f = new Float32Array(Math.max(seq[a].length, seq[b].length));   // v24: frames may be 128 or 135 long (face block)
    for (let k = 0; k < f.length; k++) f[k] = (seq[a][k] ?? 0) * (1 - t) + (seq[b][k] ?? 0) * t;
    out.push(f);
  }
  return out;
}

const FD = 128;   // distances are always divided by the 128 raw numbers, so adding derived numbers never changes the scale of v19 thresholds
function frameDist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s / FD) * 4; // x4: puts typical same-sign distances around 0.2-1
}

/** DTW distance between two equal-length resampled sequences, Sakoe-Chiba band, normalised by path length (v19 reference version, kept for tests/tools). */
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

// ---- v20 fast path: sequences are stored as ONE Float32Array (n frames x d numbers); two reusable rows; optional early abandoning ----
/** v24: the face block of two prepared sequences is only compared when BOTH have a face (else it is left out of the distance) */
export const faceUse = (A, B) => (A.face && B.face ? A.d : A.d - FACE_LEN);
export function flatten(seq) {
  const n = seq.length, d = seq[0].length, data = new Float32Array(n * d), mean = new Float32Array(d);
  for (let i = 0; i < n; i++) { data.set(seq[i], i * d); for (let k = 0; k < d; k++) mean[k] += seq[i][k] / n; }
  return { data, n, d, mean, face: !!seq.face };            // mean = the average frame: a cheap fingerprint used to shortlist candidate labels
}
const meanDist = (a, b) => { let s = 0; for (let k = 0; k < a.length - FACE_LEN; k++) { const x = a[k] - b[k]; s += x * x; } return s; };
let ROW_A = new Float64Array(64), ROW_B = new Float64Array(64);
/** Same number as dtw() (to rounding) unless `bound` is given and the result would be above it: then Infinity is returned early.
 *  Every cell cost is >= 0, so the smallest value in a finished row can only grow: if it is already above bound*2n the final result is too. */
export function dtwFlat(A, B, band = 4, bound = Infinity, dUse = A.d) {
  const n = A.n, d = A.d, INF = 1e9, dEnd = Math.min(dUse, d);   // v24: dUse = d - FACE_LEN leaves the face block out
  if (ROW_A.length < n + 1) { ROW_A = new Float64Array(n + 1); ROW_B = new Float64Array(n + 1); }
  let prev = ROW_A, cur = ROW_B;
  prev.fill(INF, 0, n + 1); prev[0] = 0;
  const limit = bound * 2 * n, inv = 16 / FD;                 // (sqrt(s/d)*4) = sqrt(s*16/d)
  for (let i = 1; i <= n; i++) {
    cur.fill(INF, 0, n + 1);
    const lo = Math.max(1, i - band), hi = Math.min(n, i + band), ao = (i - 1) * d;
    let rowMin = INF;
    for (let j = lo; j <= hi; j++) {
      let s = 0; const bo = (j - 1) * d;
      for (let k = 0; k < dEnd; k++) { const x = A.data[ao + k] - B.data[bo + k]; s += x * x; }
      const m = Math.min(prev[j], cur[j - 1], prev[j - 1]);
      const v = Math.sqrt(s * inv) + m; cur[j] = v; if (v < rowMin) rowMin = v;
    }
    if (rowMin > limit) return Infinity;
    const t = prev; prev = cur; cur = t;
  }
  return prev[n] / (2 * n);
}

export const dtwP = (A, B, band, bound = Infinity) => dtwFlat(A, B, band, bound, faceUse(A, B));

export class SignRecognizer {
  constructor(opts = {}) {
    this.o = { ...REC_DEFAULTS, ...opts };
    this.samples = new Map(); // label -> [resampled sequence]
    this._cache = new WeakMap(); // sequence -> {p: prepped, m: prepped mirror}
    this.aug = new Map();        // label -> [augmented copies of the taught examples] (in memory only)
    this.bank = new Map();       // label -> [resampled sequence]: built-in vocabulary (from a dataset). Never saved with the user's signs.
    this._spread = new Map(); this._pairCache = new Map();
  }

  /** Adds a built-in vocabulary (a few-shot file made from a dataset). It is used for recognising but not exported/saved. */
  addBank(other) {
    let n = 0;
    for (const [k, arr] of other.samples) {
      if (!this.bank.has(k)) this.bank.set(k, []);
      for (const sq of arr) { this.bank.get(k).push(canonicalizeSeq(resample(sq, this.o.frames))); n++; }   // v22: banks built before v21 kept a lone hand in slot 1
    }
    this._spread.clear();
    return n;
  }

  bankLabels() { return [...this.bank.keys()].sort(); }

  /** user examples + bank examples of one label */
  _examples(label) { return [...(this.samples.get(label) ?? []), ...(this.bank.get(label) ?? [])]; }

  /** v20: one GROUP per example = the example itself plus its augmented copies (bank examples are single).  A group's distance is its
   *  nearest member, so augmentation widens what each example covers but a wrongly taught example still counts as ONE example. */
  _groups(label) {
    const own = this.samples.get(label) ?? [], aug = this._augFor(label), n = this.o.augment || 0;
    return [...own.map((e, i) => [e, ...aug.slice(i * n, i * n + n)]), ...(this.bank.get(label) ?? []).map((e) => [e])];
  }

  /** augmented copies of a label's TAUGHT examples (not the bank), rebuilt only when the number of examples changes */
  _augFor(label) {
    const n = this.o.augment; if (!n) return [];
    const ex = this.samples.get(label) ?? []; let c = this.aug.get(label);
    if (!c || c.len !== ex.length) {
      c = { len: ex.length, list: ex.flatMap((sq, si) => Array.from({ length: n }, (_, i) => augmentSeq(sq, 7919 * (si + 1) + 104729 * i + label.length, this.o))) };
      this.aug.set(label, c); this._spread.clear();
    }
    return c.list;
  }

  _labelSet() { return new Set([...this.samples.keys(), ...this.bank.keys()]); }

  _prepped(seq) {
    let c = this._cache.get(seq);
    if (!c) {
      c = { p: flatten(prep(seq, this.o)), m: null };
      this._cache.set(seq, c);
    }
    if (this.o.mirror && !c.m) c.m = flatten(prep(mirrorSeq(seq), this.o));
    return c;
  }

  /** v21: change options at run time (preset name or an object); rebuilds what depends on them.  Taught examples are never touched. */
  setOptions(o) {
    const patch = typeof o === "string" ? REC_PRESETS[o] : o;
    if (!patch) throw new Error("unknown preset " + o);
    this.o = { ...this.o, ...patch };
    this._cache = new WeakMap(); this.aug.clear(); this._spread.clear(); this._pairsKey = null; this._pairCache.clear();
    return this.o;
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
    this.samples.get(key).push(canonicalizeSeq(resample(seq, this.o.frames)));
    return key;
  }

  /** Adds every example from another recogniser (new words are added, existing words get more examples). */
  merge(other) {
    let added = 0;
    for (const [k, arr] of other.samples) {
      if (!this.samples.has(k)) this.samples.set(k, []);
      for (const s of arr) { this.samples.get(k).push(canonicalizeSeq(resample(s, this.o.frames))); added++; }
    }
    return added;
  }

  removeLabel(label) {
    this.samples.delete(label); this.aug.delete(label); this._spread.clear();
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
    for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) mx = Math.max(mx, dtwP(this._prepped(a[i]).p, this._prepped(a[j]).p, this.o.band));
    this._spread.set(key, mx);
    return mx;
  }

  /** v22: distance from this sign's examples to the NEAREST example of any other taught sign (cached per pair of labels, so adding an example only
   *  recomputes the pairs of that one label).  null when there is only one sign. */
  nearestOther(label) {
    let best = null;
    const mine = this._examples(label);
    for (const other of this._labelSet()) {
      if (other === label) continue;
      const theirs = this._examples(other);
      const key = label < other ? `${label}#${mine.length}|${other}#${theirs.length}` : `${other}#${theirs.length}|${label}#${mine.length}`;
      let d = this._pairCache.get(key);
      if (d === undefined) {
        d = Infinity;
        for (const a of mine) for (const b of theirs) d = Math.min(d, dtwP(this._prepped(a).p, this._prepped(b).p, this.o.band));
        this._pairCache.set(key, d);
      }
      if (best == null || d < best) best = d;
    }
    return best;
  }

  /** The largest DTW distance at which a new attempt is still accepted as `label`.
   *  v19/v20: thresholdScale x the sign's own spread (how much its taught examples differ from each other).  Examples taught back to back are
   *  nearly identical, so the spread is tiny and a repetition made later (different speed/position) was rejected although it is clearly that sign.
   *  v22 (sepFloor > 0) never lets the limit fall below sepFloor x the distance to the nearest OTHER taught sign: "closer to this sign than half the way
   *  to the nearest different sign" is accepted; how much is still left to the margin test (minMargin) and the confidence test. */
  maxDistance(label) {
    const s = this.spread(label);
    const own = s == null ? this.o.defaultMaxDistance : Math.max(s * this.o.thresholdScale, 0.25);
    if (!(this.o.sepFloor > 0)) return own;
    const n = this.nearestOther(label);
    if (n == null || !Number.isFinite(n)) return own;
    return Math.max(own, Math.min(this.o.sepFloor * n, this.o.defaultMaxDistance));
  }

  /** v20: which taught signs look alike?  For every pair of labels: the closest distance between an example of one and an example of the other,
   *  compared with how much the examples of each sign differ among themselves.  ratio < 1.25 means "a new attempt of one could easily be
   *  read as the other": teach more examples of both, or make them more different.  Computed on demand (it compares every pair), cached. */
  similarPairs({ maxRatio = 1.25, limit = 8 } = {}) {
    const key = [...this._labelSet()].map((l) => l + this._examples(l).length).join("|");
    if (this._pairsKey !== key) {
      const labels = [...this._labelSet()].sort(), out = [];
      const pre = new Map(labels.map((l) => [l, this._examples(l).map((e) => this._prepped(e).p)]));
      for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
        let inter = Infinity;
        for (const a of pre.get(labels[i])) for (const b of pre.get(labels[j])) inter = Math.min(inter, dtwP(a, b, this.o.band, inter));
        const intra = Math.max(this.spread(labels[i]) ?? 0, this.spread(labels[j]) ?? 0, 0.25);
        out.push({ a: labels[i], b: labels[j], distance: inter, ratio: inter / intra });
      }
      this._pairs = out.sort((x, y) => x.ratio - y.ratio); this._pairsKey = key;
    }
    return this._pairs.filter((p) => p.ratio < maxRatio).slice(0, limit);
  }

  /** -> {label|null, accepted, distance, threshold, margin, ranked:[{label,distance}], reason} */
  predict(seq) {
    if (this.samples.size === 0 && this.bank.size === 0) return { label: null, accepted: false, ranked: [], reason: "no signs taught yet" };
    const q = this._prepped(resample(seq, this.o.frames)).p;
    const ranked = [];
    const top4 = [];                                   // the 4 smallest label distances so far (for early abandoning)
    const pr = this.o.prune, slack = this.o.pruneSlack, pen = this.o.mirrorPenalty;
    let labelsToCheck = [...this._labelSet()];
    if (this.o.shortlist > 0 && labelsToCheck.length > this.o.shortlist) {
      // cheap first pass: distance between average frames (originals and their mirror images) -> keep the closest labels for the real comparison
      const qm = q.mean, sc = labelsToCheck.map((label) => {
        let m = Infinity;
        for (const grp of this._groups(label)) for (const sq of grp) { const c = this._prepped(sq); m = Math.min(m, meanDist(qm, c.p.mean), c.m ? meanDist(qm, c.m.mean) : Infinity); }
        return [label, m];
      }).sort((a, b) => a[1] - b[1]);
      labelsToCheck = sc.slice(0, this.o.shortlist).map((x) => x[0]);
      for (const [label] of sc.slice(this.o.shortlist)) ranked.push({ label, distance: 9 });   // not compared: ranked far away (confidence ~0)
    }
    for (const label of labelsToCheck) {
      const ex = this._groups(label), k = ex.length >= 3 ? this.o.kBest : 1, ds = [];
      const th = pr && top4.length >= 4 ? top4[3] * slack : Infinity;   // a label above this cannot reach the top 4
      for (const grp of ex) {
        // k=1: only the closest example counts, so anything above min(th, best so far) cannot matter.
        // k=2: the two closest count, so the first two are exact and later ones only matter when below the current 2nd-closest.
        let bound = Infinity;
        if (pr) {
          if (k === 1) bound = Math.min(th, ds.length ? Math.min(...ds) : Infinity);
          else if (ds.length >= 2) { const m = ds.slice().sort((x, y) => x - y); bound = m[1]; }
        }
        let best = Infinity;                                   // nearest member of the group (limit shrinks as members are compared)
        for (const sq of grp) {
          const c = this._prepped(sq), lim = Math.min(bound, best);
          let d = dtwP(q, c.p, this.o.band, lim);
          if (c.m) { const dm = dtwP(q, c.m, this.o.band, Math.min(lim, d) / pen); if (dm !== Infinity) d = Math.min(d, dm * pen); }   // mirrored copy only matters if it beats the best so far
          if (d < best) best = d;
        }
        ds.push(best === Infinity ? bound : best);             // all members above the bound: the bound is a lower bound of the truth
      }
      ds.sort((x, y) => x - y);
      const dist = ds.slice(0, k).reduce((a, b) => a + b, 0) / k;
      ranked.push({ label, distance: dist });
      top4.push(dist); top4.sort((x, y) => x - y); if (top4.length > 4) top4.length = 4;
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
    } else if (top.confidence < this.o.minConfidence) {
      accepted = false;
      reason = "not confident enough";
    }
    return { label: accepted ? top.label : null, best: top.label, accepted, distance: top.distance, threshold, margin, ranked,
      confidence: top.confidence, suggestions: ranked.slice(0, 3), reason };
  }

  /** v21 diagnostic: WHY did this sign get this answer?  Slow (full DTW against every taught example, no pruning, no shortlist) - used only by the
   *  diagnostic panel and the Test Lab, never in the normal recognition path.  Returns, per label: nearest example, distance with/without the mirror
   *  copy, the label's own threshold and spread, whether the shortlist would have dropped it; plus the three accept/reject tests and the smallest change
   *  that would have flipped each failed test (so a rejected CORRECT sign can be understood instead of the threshold being lowered blindly).
   *  expected (optional): the label the signer meant - adds where it ranked and what blocked it. */
  explain(seq, expected = null) {
    if (this.samples.size === 0 && this.bank.size === 0) return { empty: true, reason: "no signs taught yet", ranked: [] };
    const q = this._prepped(resample(seq, this.o.frames)).p, pen = this.o.mirrorPenalty;
    const labels = [...this._labelSet()];
    const short = new Set(this.o.shortlist > 0 && labels.length > this.o.shortlist
      ? labels.map((label) => { let m = Infinity; for (const grp of this._groups(label)) for (const sq of grp) { const c = this._prepped(sq); m = Math.min(m, meanDist(q.mean, c.p.mean), c.m ? meanDist(q.mean, c.m.mean) : Infinity); } return [label, m]; }).sort((a, b) => a[1] - b[1]).slice(0, this.o.shortlist).map((x) => x[0])
      : labels);
    const rows = labels.map((label) => {
      const own = this._examples(label);
      const ex = own.map((e, i) => {
        const c = this._prepped(e), d = dtwP(q, c.p, this.o.band), dm = c.m ? dtwP(q, c.m, this.o.band) * pen : Infinity;
        return { i, distance: Math.min(d, dm), mirrored: dm < d };
      });
      const sorted = ex.map((e) => e.distance).sort((a, b) => a - b), k = ex.length >= 3 ? this.o.kBest : 1;
      const distance = sorted.slice(0, k).reduce((a, b) => a + b, 0) / k;   // plain examples only (augmented copies can only lower it)
      const near = ex.reduce((b, e) => (!b || e.distance < b.distance ? e : b), null);
      return { label, distance, nearest: near, examples: ex.length, spread: this.spread(label), threshold: this.maxDistance(label), inShortlist: short.has(label) };
    }).sort((a, b) => a.distance - b.distance);
    const full = this.predict(seq);                       // what the app itself decided (augmented copies, shortlist, pruning)
    const tau = Math.max(rows[0].distance * 0.2, 0.04), w = rows.map((r) => Math.exp(-(r.distance - rows[0].distance) / tau)), ws = w.reduce((a, b) => a + b, 0);
    rows.forEach((r, i) => { r.confidence = w[i] / ws; });
    const top = rows[0], second = rows[1];
    const margin = second ? (second.distance - top.distance) / Math.max(second.distance, 1e-6) : 1;
    const checks = {
      distance: { ok: full.distance <= full.threshold, value: full.distance, limit: full.threshold, needScale: full.threshold > 0 && this.spread(full.best) ? full.distance / this.spread(full.best) : null },
      margin: { ok: full.margin >= this.o.minMargin, value: full.margin, limit: this.o.minMargin },
      confidence: { ok: full.confidence >= this.o.minConfidence, value: full.confidence, limit: this.o.minConfidence },
    };
    const out = { frames: seq.length, app: { label: full.label, best: full.best, accepted: full.accepted, reason: full.reason, distance: full.distance, threshold: full.threshold, margin: full.margin, confidence: full.confidence },
      best: top.label, second: second?.label ?? null, ranked: rows.slice(0, 8), checks, options: { thresholdScale: this.o.thresholdScale, sepFloor: this.o.sepFloor, minMargin: this.o.minMargin, minConfidence: this.o.minConfidence, shortlist: this.o.shortlist } };
    if (expected) {
      const e = String(expected).trim().toLowerCase(), idx = rows.findIndex((r) => r.label === e);
      out.expected = { label: e, rank: idx < 0 ? null : idx + 1, row: idx < 0 ? null : rows[idx],
        blockedBy: idx < 0 ? "not taught" : full.accepted && full.label === e ? "nothing (correct)" : full.accepted ? `wrong sign accepted ("${full.label}")`
          : idx > 0 ? `another sign was closer ("${top.label}")` : !checks.distance.ok ? "distance above the sign's threshold" : !checks.margin.ok ? `too close to "${second?.label}"` : "confidence too low",
        shortlistDropped: idx >= 0 && !rows[idx].inShortlist };
    }
    return out;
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
    for (const [k, arr] of Object.entries(j.signs)) r.samples.set(k, arr.map((s) => canonicalizeSeq(s.map((f) => Float32Array.from(f)))));
    return r;
  }
}
