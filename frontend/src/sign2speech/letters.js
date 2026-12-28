/**
 * letters.js - fingerspelling (ISL letters) from a single held hand pose.
 *
 * Reference poses: one real photo per letter from yatharth77/Indian-Sign-Language-Gesture-Recognition, passed through
 * MediaPipe Hands (public/letters/isl_letters_reference.json holds only landmark numbers, not the photos).
 * Because there is ONE reference per letter, you can add your own examples (teach a letter); user examples count the same.
 *
 * A pose is described by the SHAPE of each hand (landmarks relative to the wrist, scaled by hand size) - location in the
 * picture is ignored - plus, for two-hand letters, the vector between the wrists.  Hands are ordered left-to-right in the
 * picture (MediaPipe's Left/Right label is not reliable on stills or mirrored video), and the pose is compared both as
 * seen and mirrored, so a left- or right-handed signer both work.
 */
import { HAND_POINTS } from "./features.js";

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

// Depth (z) from a single camera is the noisiest number MediaPipe gives, so it counts less than x and y.
export const Z_WEIGHT = 0.35;

/**
 * Canonical form of a hand shape (wrist-relative, size-normalised, x/y/z interleaved): the hand is ROTATED so that
 * wrist -> middle knuckle points straight up, so a tilted hand gives the same numbers as an upright one.
 * (On simulated tilted/noisy hands: 245 -> 284 correct of 288, confident wrong answers 28 -> 1.)
 * Also used to convert shapes saved before this existed (older files and the browser's saved letters).
 */
export function canonShape(raw, mirror = false) {
  const n = raw.length / 3;
  const k = 8 * 3; // landmark 9 (middle knuckle) = point index 8 in a wrist-less list
  const th = Math.atan2(raw[k], -raw[k + 1]);
  const c = Math.cos(th), s = Math.sin(th);
  const out = new Float32Array(raw.length);
  for (let i = 0; i < n; i++) {
    const x = raw[i * 3], y = raw[i * 3 + 1];
    const rx = x * c + y * s;
    out[i * 3] = mirror ? -rx : rx;
    out[i * 3 + 1] = -x * s + y * c;
    out[i * 3 + 2] = raw[i * 3 + 2] * Z_WEIGHT;
  }
  return out;
}

function shapeOf(lm, mirror) {
  const sc = Math.max(dist3(lm[0], lm[9]), 1e-4);
  const raw = new Float32Array((HAND_POINTS - 1) * 3);
  let o = 0;
  for (let i = 1; i < HAND_POINTS; i++) {
    raw[o++] = (lm[i].x - lm[0].x) / sc;
    raw[o++] = (lm[i].y - lm[0].y) / sc;
    raw[o++] = ((lm[i].z ?? 0) - (lm[0].z ?? 0)) / sc;
  }
  return { shape: canonShape(raw, mirror), scale: sc, wrist: lm[0] };
}

/** hands: [{landmarks}] -> {n, hands:[{shape}], link:[dx,dy]|null}.  mirror=true flips left/right. */
export function poseFeatures(hands, mirror = false) {
  if (!hands || hands.length === 0) return null;
  const hs = hands.slice(0, 2).map((h) => shapeOf(h.landmarks, mirror));
  hs.sort((a, b) => (mirror ? -1 : 1) * (a.wrist.x - b.wrist.x));
  let link = null;
  if (hs.length === 2) {
    const sc = (hs[0].scale + hs[1].scale) / 2;
    link = [((hs[1].wrist.x - hs[0].wrist.x) * (mirror ? -1 : 1)) / sc, (hs[1].wrist.y - hs[0].wrist.y) / sc];
  }
  return { n: hs.length, hands: hs.map((h) => h.shape), link };
}

// Finger BEND angles (idea from SignVision ISL's geometric features, re-implemented): the angle at each finger joint is the same
// whatever the hand's size, tilt or distance, so it separates "bent" from "straight" fingers better than raw positions do.
// Weight 1 chosen from {0, 0.5, 1, 2, 4} on the 16 real near-duplicate crops: confident wrong answers 5 -> 3, correct unchanged (8).
// That is a very small test: treat it as a small, plausible gain, not a proven one.
export const ANGLE_WEIGHT = 1;
const CHAINS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]];
export function bends(shape) {                // shape = 20 wrist-less points x3 (z scaled by Z_WEIGHT); the wrist is the origin
  const P = (i) => (i === 0 ? [0, 0, 0] : [shape[(i - 1) * 3], shape[(i - 1) * 3 + 1], shape[(i - 1) * 3 + 2] / Z_WEIGHT]);
  const out = [];
  for (const ch of CHAINS) for (let j = 1; j < ch.length - 1; j++) {
    const a = P(ch[j - 1]), b = P(ch[j]), c = P(ch[j + 1]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const nu = Math.hypot(...u) || 1, nv = Math.hypot(...v) || 1;
    out.push(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv)))));
  }
  return out;
}
function shapeDist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  const pos = Math.sqrt(s / a.length);
  if (!ANGLE_WEIGHT) return pos;
  const x = bends(a), y = bends(b);
  let t = 0; for (let i = 0; i < x.length; i++) t += Math.abs(x[i] - y[i]);
  return pos + ANGLE_WEIGHT * (t / x.length) / Math.PI;
}

/**
 * Distance between two pose-feature objects.  When the number of hands differs (a reference photo where MediaPipe only
 * found one of the two hands, or a hand hidden in the live picture) the single hand is matched against the closer hand
 * of the other pose and MISMATCH_PENALTY is added, so such matches only win when nothing fits better.
 */
export const MISMATCH_PENALTY = 0.22;
export function poseDistance(a, b, linkWeight = 0.15) {
  if (!a || !b) return Infinity;
  if (a.n !== b.n) {
    const [one, two] = a.n < b.n ? [a, b] : [b, a];
    return Math.min(shapeDist(one.hands[0], two.hands[0]), shapeDist(one.hands[0], two.hands[1])) + MISMATCH_PENALTY;
  }
  let d = 0;
  for (let i = 0; i < a.n; i++) d += shapeDist(a.hands[i], b.hands[i]);
  d /= a.n;
  if (a.n === 2) d += linkWeight * Math.hypot(a.link[0] - b.link[0], a.link[1] - b.link[1]) / 2;
  return d;
}

/** Info only (tried as a matching prior; it made results worse because MediaPipe often misses one of two hands). Hands per letter according to the authors of yatharth77/Indian-Sign-Language-Gesture-Recognition (their app code). */
export const ONE_HAND_LETTERS = new Set(["C", "I", "J", "L", "O", "U", "V"]);
export const expectedHands = (letter) => (ONE_HAND_LETTERS.has(letter) ? 1 : 2);

// k: a letter is scored from its few NEAREST examples, not just the single nearest, so one odd example cannot win by accident.
// tolerance: frames of flicker (a different guess, or "not sure") a held letter survives before the hold starts over.
export const LETTER_DEFAULTS = { maxDistance: 0.55, minMargin: 0.08, stableFrames: 8, k: 3, tolerance: 2, smooth: 5, oneHandMargin: 0.3 };

export class LetterRecognizer {
  constructor(opts = {}) {
    this.o = { ...LETTER_DEFAULTS, ...opts };
    this.refs = []; // {letter, source, feat}
    this.calibration = null; // {maxDistance, minMargin} measured on a dataset by the builder page (optional)
  }

  /** use thresholds measured on real images (build-letters page) */
  calibrate(cal) {
    if (!cal || !(cal.maxDistance > 0)) return;
    this.calibration = { maxDistance: +cal.maxDistance, minMargin: cal.minMargin ?? this.o.minMargin };
    this.o = { ...this.o, ...this.calibration };
  }

  letters() {
    return [...new Set(this.refs.map((r) => r.letter))].sort();
  }

  count(letter) {
    return this.refs.filter((r) => r.letter === letter).length;
  }

  add(letter, hands, source = "user") {
    const L = String(letter).trim().toUpperCase();
    if (!/^[A-Z0-9]$/.test(L)) throw new Error("a letter A-Z or digit 0-9 is needed");
    const feat = poseFeatures(hands);
    if (!feat) throw new Error("no hand in view");
    this.refs.push({ letter: L, source, feat });  // expected hand count comes from expectedHands(L)
    return L;
  }

  /** Adds every reference from another LetterRecognizer (used when importing a letters/digits file). */
  merge(other) { this.refs.push(...other.refs); if (other.calibration) this.calibrate(other.calibration); return other.refs.length; }

  removeLetter(letter, source) {
    this.refs = this.refs.filter((r) => !(r.letter === letter && (!source || r.source === source)));
  }

  /** -> {letter|null, best, accepted, distance, margin, reason, ranked} */
  predict(hands) {
    if (!hands || hands.length === 0) return { letter: null, accepted: false, reason: "no hand in view", ranked: [] };
    if (this.refs.length === 0) return { letter: null, accepted: false, reason: "no reference letters loaded", ranked: [] };
    return this.predictFeat(poseFeatures(hands, false), poseFeatures(hands, true));
  }

  /** same as predict() but from already computed pose features (as seen, mirrored) */
  predictFeat(asSeen, mirrored = asSeen) {
    const all = new Map();
    for (const r of this.refs) {
      const d = Math.min(poseDistance(asSeen, r.feat), poseDistance(mirrored, r.feat));
      if (!Number.isFinite(d)) continue;
      if (!all.has(r.letter)) all.set(r.letter, []);
      all.get(r.letter).push(d);
    }
    const best = new Map();
    for (const [letter, ds] of all) {
      ds.sort((a, b) => a - b);
      const near = ds.slice(1, Math.max(1, this.o.k)); // the 2nd..kth nearest
      best.set(letter, near.length ? (ds[0] + near.reduce((s, v) => s + v, 0) / near.length) / 2 : ds[0]);
    }
    const ranked = [...best].map(([letter, distance]) => ({ letter, distance })).filter((x) => Number.isFinite(x.distance)).sort((a, b) => a.distance - b.distance);
    return this.decide(ranked, Math.min(2, asSeen.n));
  }

  /**
   * ranked [{letter, distance}] (best first) -> verdict, using this recogniser's thresholds.
   * nHands: how many hands the camera sees. With ONE hand visible, a one-handed letter (C, L, O...) must not win when a
   * two-handed letter is almost as close: the second hand may simply be hidden or missed by the tracker. That is
   * reported as "show both hands" instead of a guess.
   */
  decide(ranked, nHands = 2) {
    if (!ranked.length) return { letter: null, accepted: false, reason: "no reference letters match", ranked };
    const top = ranked[0];
    const second = ranked[1]?.distance;
    const margin = second == null ? 1 : (second - top.distance) / Math.max(second, 1e-6);
    let accepted = true, reason = "ok", needBothHands = false;
    if (top.distance > this.o.maxDistance) { accepted = false; reason = "does not match any letter closely enough"; }
    else if (margin < this.o.minMargin) { accepted = false; reason = `could be ${top.letter} or ${ranked[1].letter}`; }
    else if (nHands === 1 && expectedHands(top.letter) === 1) {
      const twin = ranked.slice(1, 4).find((r) => expectedHands(r.letter) === 2 && (r.distance - top.distance) / Math.max(r.distance, 1e-6) < this.o.oneHandMargin);
      if (twin) { accepted = false; reason = `show both hands: could be ${top.letter} or ${twin.letter}`; needBothHands = true; }
    }
    // confidence relative to the letters it knows (same softmax idea as the word recogniser)
    const tau = Math.max(top.distance * 0.2, 0.04), w = ranked.map((r) => Math.exp(-(r.distance - top.distance) / tau));
    const confidence = 1 / w.reduce((a, b) => a + b, 0);
    return { letter: accepted ? top.letter : null, best: top.letter, accepted, distance: top.distance, margin, confidence, reason, ranked, needBothHands };
  }

  /**
   * Live use: like predict() but averages the distances of the last `smooth` frames, so one blurry or mis-tracked frame
   * cannot produce a confident wrong letter. Hands leaving the picture starts the window over.
   */
  predictStream(hands) {
    if (!hands || hands.length === 0) { this._win = []; return this.predict(hands); }
    const p = this.predict(hands);
    if (!p.ranked?.length) return p;
    const win = (this._win ??= []);
    win.push(new Map(p.ranked.map((r) => [r.letter, r.distance])));
    while (win.length > this.o.smooth) win.shift();
    const miss = this.o.maxDistance * 2; // a letter that did not match in some frame counts as far away in that frame
    const ranked = [...win[win.length - 1].keys()].map((letter) => ({
      letter, distance: win.reduce((s, m) => s + (m.get(letter) ?? miss), 0) / win.length,
    })).sort((a, b) => a.distance - b.distance);
    return { ...this.decide(ranked, Math.min(2, hands.length)), smoothedOver: win.length };
  }

  toJSON() {
    const ser = (f) => ({ n: f.n, hands: f.hands.map((h) => Array.from(h, (v) => +v.toFixed(4))), link: f.link });
    return { format: "isl-bridge-letters-v1", canon: 2, calibration: this.calibration, refs: this.refs.map((r) => ({ letter: r.letter, source: r.source, feat: ser(r.feat) })) };
  }

  static fromJSON(j, opts) {
    if (j?.format !== "isl-bridge-letters-v1") throw new Error("not an isl-bridge letters file");
    const r = new LetterRecognizer(opts);
    r.calibrate(j.calibration);
    // files saved before rotation normalisation (no "canon") hold plain wrist-relative shapes: convert them once here
    const fix = (h) => (j.canon ? Float32Array.from(h) : canonShape(Float32Array.from(h)));
    r.refs = j.refs.map((x) => ({ letter: x.letter, source: x.source, feat: { n: x.feat.n, hands: x.feat.hands.map(fix), link: x.feat.link } }));
    return r;
  }
}

/**
 * Turns a stream of per-frame predictions into letter events: a letter is emitted once the SAME accepted prediction
 * has been seen for `stableFrames` frames in a row, and not again until the hands leave or the prediction changes.
 */
export class HoldDetector {
  constructor(stableFrames = LETTER_DEFAULTS.stableFrames, tolerance = LETTER_DEFAULTS.tolerance) {
    this.n = stableFrames;
    this.tol = tolerance;
    this.reset();
  }

  reset() {
    this.cur = null;
    this.count = 0;
    this.emitted = false;
    this.miss = 0;
    this.cand = null;
    this.candN = 0;
  }

  /**
   * key: accepted letter (or null = "not sure").  handsInView: false = the hands left, which always starts over.
   * A held letter survives `tol` frames of flicker (null, or a different guess) before the hold is given up.
   * Returns the letter when it should be emitted, else null.
   */
  feed(key, handsInView = key != null) {
    if (!handsInView) { this.reset(); return null; }
    if (key == null) {
      if (this.cur != null && ++this.miss <= this.tol) return null;
      this.reset();
      return null;
    }
    if (this.cur == null) { this.cur = key; this.count = 1; this.emitted = false; return null; }
    if (key === this.cur) { this.miss = 0; this.cand = null; this.candN = 0; this.count += 1; }
    else {
      this.candN = key === this.cand ? this.candN + 1 : 1;
      this.cand = key;
      if (this.candN <= this.tol) return null;     // maybe flicker: wait and see
      this.cur = key; this.count = this.candN; this.emitted = false; this.miss = 0; this.cand = null; this.candN = 0;
    }
    if (!this.emitted && this.count >= this.n) { this.emitted = true; return key; }
    return null;
  }
}
