/**
 * seqmodel.js - runs a BiLSTM trained by tools/train_sequence.py in the browser, with no extra library (plain JavaScript maths).
 * File: public/recogniser/seqmodel.json (format isl-bridge-seqmodel-v1).  Without that file the app uses the KNN/DTW matcher only.
 * The numbers match PyTorch to ~1e-5 (tools/test_seqmodel_parity.py).  Unknown signs are rejected when the top probability is below the
 * threshold stored in the file (calibrated on withheld words when the training run had any - see the file's meta).
 */
import { seqFeatures, DIM, FRAMES } from "./seqfeatures.js";

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function lstmDir(xs, W, reverse, H) {            // xs: [T][in] -> [T][H]; PyTorch gate order i, f, g, o
  const T = xs.length, out = new Array(T);
  let h = new Float64Array(H), c = new Float64Array(H);
  for (let step = 0; step < T; step++) {
    const t = reverse ? T - 1 - step : step, x = xs[t];
    const nh = new Float64Array(H), nc = new Float64Array(H);
    for (let j = 0; j < H; j++) {
      const g = [0, 0, 0, 0];
      for (let q = 0; q < 4; q++) {
        const row = q * H + j;
        let s = W.b[row];
        const wi = W.W_ih[row], wh = W.W_hh[row];
        for (let k = 0; k < x.length; k++) s += wi[k] * x[k];
        for (let k = 0; k < H; k++) s += wh[k] * h[k];
        g[q] = s;
      }
      const i = sigmoid(g[0]), f = sigmoid(g[1]), gg = Math.tanh(g[2]), o = sigmoid(g[3]);
      nc[j] = f * c[j] + i * gg; nh[j] = o * Math.tanh(nc[j]);
    }
    h = nh; c = nc; out[t] = h;
  }
  return out;
}

const elu = (x) => (x > 0 ? x : Math.exp(x) - 1);

/** MOPGRU layer (see tools/seqmodel.py for the equations). xs [T][in] -> [T][H] */
function mopgruLayer(xs, L) {
  const H = L.H, out = new Array(xs.length);
  let h = new Float64Array(H);
  for (let t = 0; t < xs.length; t++) {
    const x = xs[t], gx = new Float64Array(3 * H);
    for (let row = 0; row < 3 * H; row++) { let s = L.b[row]; const w = L.W[row]; for (let k = 0; k < x.length; k++) s += w[k] * x[k]; gx[row] = s; }
    const r = new Float64Array(H), rh = new Float64Array(H), nh = new Float64Array(H);
    for (let j = 0; j < H; j++) { let s = gx[j]; const u = L.U[j]; for (let k = 0; k < H; k++) s += u[k] * h[k]; r[j] = sigmoid(s); rh[j] = r[j] * h[j]; }
    for (let j = 0; j < H; j++) {
      let sz = gx[H + j], sn = gx[2 * H + j]; const uz = L.U[H + j], un = L.U[2 * H + j];
      for (let k = 0; k < H; k++) { sz += uz[k] * rh[k]; sn += un[k] * rh[k]; }
      const z = sigmoid(sz); nh[j] = (1 - z) * elu(sn) + z * h[j];
    }
    h = nh; out[t] = h;
  }
  return out;
}

export class SeqModel {
  constructor(j) {
    if (j?.format !== "isl-bridge-seqmodel-v1" || !["bilstm", "mopgru"].includes(j.type)) throw new Error("not an isl-bridge sequence-model file");
    if (j.input_dim !== DIM || j.frames !== FRAMES) throw new Error("model was trained with different features");
    this.j = j; this.type = j.type; this.labels = j.labels; this.H = j.hidden; this.threshold = j.threshold;
  }
  /** logits -> probabilities for a standardised [16][162] input */
  _forwardGru(xs) {
    let cur = xs;
    this.j.layers.forEach((L, li) => {
      cur = mopgruLayer(cur, L);
      const bn = this.j.bn[li];                                // batch-norm in evaluation form (dropout is off at inference)
      if (bn) cur = cur.map((row) => Float64Array.from(row, (v, k) => ((v - bn.mean[k]) / Math.sqrt(bn.var[k] + bn.eps)) * bn.gamma[k] + bn.beta[k]));
    });
    const D = cur[0].length, pooled = new Float64Array(2 * D);
    for (let k = 0; k < D; k++) { let s = 0, m = -Infinity; for (const r of cur) { s += r[k]; if (r[k] > m) m = r[k]; } pooled[k] = s / cur.length; pooled[D + k] = m; }
    const { dense, fc } = this.j;
    const d = dense.W.map((row, i) => { const v = row.reduce((s, w, k) => s + w * pooled[k], dense.b[i]); return v / (1 + Math.abs(v)); });  // softsign
    const z = fc.W.map((row, i) => row.reduce((s, w, k) => s + w * d[k], fc.b[i]));
    const mx = Math.max(...z), e = z.map((v) => Math.exp(v - mx)), sum = e.reduce((a, v) => a + v, 0);
    return e.map((v) => v / sum);
  }
  _forward(xs) {
    if (this.type === "mopgru") return this._forwardGru(xs);
    let cur = xs;
    for (const layer of this.j.lstm) {
      const f = lstmDir(cur, layer.fwd, false, this.H), b = lstmDir(cur, layer.bwd, true, this.H);
      cur = f.map((row, t) => Float64Array.from([...row, ...b[t]]));
    }
    const D = cur[0].length, pooled = new Float64Array(2 * D);
    for (let k = 0; k < D; k++) { let s = 0, m = -Infinity; for (const r of cur) { s += r[k]; if (r[k] > m) m = r[k]; } pooled[k] = s / cur.length; pooled[D + k] = m; }
    const { W, b } = this.j.fc, z = W.map((row, i) => row.reduce((s, w, k) => s + w * pooled[k], b[i]));
    const mx = Math.max(...z), e = z.map((v) => Math.exp(v - mx)), sum = e.reduce((a, v) => a + v, 0);
    return e.map((v) => v / sum);
  }
  /** frames: 16 x Float32Array(128) (a resampled sign, as the recogniser uses) -> {label|null, best, accepted, confidence, suggestions, ms} */
  predict(frames) {
    const t0 = performance.now();
    const f = seqFeatures(frames), { mean, std } = this.j;
    const xs = f.map((row) => Float64Array.from(row, (v, k) => (v - mean[k]) / std[k]));
    const p = this._forward(xs);
    const order = p.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
    const best = this.labels[order[0][1]], confidence = order[0][0], accepted = confidence >= this.threshold;
    return { label: accepted ? best : null, best, accepted, confidence, threshold: this.threshold,
      suggestions: order.slice(0, 3).map(([c, i]) => ({ label: this.labels[i], confidence: c })), reason: accepted ? "ok" : "not sure (below the model's threshold)", ms: performance.now() - t0 };
  }
}

/**
 * Combine the BiLSTM (trained vocabulary) with the KNN/DTW matcher (the user's own taught signs + bank).
 *  - the user's own taught word wins when DTW accepts it (their own signing is the best evidence for their own words);
 *  - both accept the same word: accept it;  only one accepts: accept it;
 *  - they accept DIFFERENT words: accept only if the BiLSTM is very sure (>= 0.9), otherwise refuse and offer both as suggestions.
 */
export function combine(seq, dtw, userLabels = new Set()) {
  if (!seq) return dtw;
  if (!dtw) return seq;
  if (dtw.accepted && userLabels.has(dtw.label)) return { ...dtw, engine: "dtw-user" };
  if (seq.accepted && dtw.accepted) {
    if (seq.label === dtw.label) return { ...seq, engine: "agree", distance: dtw.distance ?? 0, threshold: dtw.threshold ?? 0, margin: dtw.margin ?? 1 };
    if (seq.confidence >= 0.9) return { ...seq, engine: "seq", distance: dtw.distance ?? 0, threshold: dtw.threshold ?? 0, margin: dtw.margin ?? 1 };
    const sug = [...seq.suggestions, ...(dtw.suggestions || [])].filter((s, i, a) => a.findIndex((x) => x.label === s.label) === i).slice(0, 3);
    return { ...dtw, label: null, accepted: false, reason: `the two recognisers disagree (“${seq.label}” vs “${dtw.label}”)`, suggestions: sug, engine: "disagree" };
  }
  if (seq.accepted) return { ...seq, engine: "seq", distance: dtw.distance ?? 0, threshold: dtw.threshold ?? 0, margin: dtw.margin ?? 1, suggestions: seq.suggestions };
  if (dtw.accepted) return { ...dtw, engine: "dtw" };
  const sug = [...seq.suggestions, ...(dtw.suggestions || [])].filter((s, i, a) => a.findIndex((x) => x.label === s.label) === i).slice(0, 3);
  return { ...dtw, suggestions: sug, engine: "none" };
}
