/**
 * seqfeatures.js - the 16 x 128 landmark features -> 16 x 162 temporal features read by the BiLSTM (same numbers as tools/seqmodel.py).
 * Adds: position-independent hand path, wrist velocity (motion direction), finger bend angles; missing hands stay zero.
 */
export const FRAMES = 16, BASE = 128, DIM = BASE + 4 + 30;
const LOC = 120, FLAG = 126, SHAPE = 60, ABS_KEEP = 0.25;
const CHAINS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]];

function bends(f, off) {            // 20 wrist-less points x3 at f[off..off+60) -> 15 angles / pi
  const P = (i) => (i === 0 ? [0, 0, 0] : [f[off + (i - 1) * 3], f[off + (i - 1) * 3 + 1], f[off + (i - 1) * 3 + 2]]);
  const out = [];
  for (const ch of CHAINS) for (let j = 1; j < ch.length - 1; j++) {
    const a = P(ch[j - 1]), b = P(ch[j]), c = P(ch[j + 1]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const nu = Math.hypot(...u) || 1, nv = Math.hypot(...v) || 1;
    out.push(Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv)))) / Math.PI);
  }
  return out;
}

/** frames: array of 16 Float32Array(128) (resampled) -> array of 16 Float32Array(162) */
export function seqFeatures(frames) {
  const n = frames.length;
  const out = Array.from({ length: n }, () => new Float64Array(DIM));
  for (let i = 0; i < n; i++) for (let k = 0; k < BASE; k++) out[i][k] = frames[i][k];
  for (let s = 0; s < 2; s++) {
    const c = LOC + 2 * s;
    let cnt = 0, mx = 0, my = 0;
    for (const f of frames) if (f[FLAG + s] > 0.5) { cnt++; mx += f[c]; my += f[c + 1]; }
    if (cnt) {
      mx /= cnt; my /= cnt;
      for (let i = 0; i < n; i++) {
        if (frames[i][FLAG + s] > 0.5) { out[i][c] = (frames[i][c] - mx) + ABS_KEEP * mx; out[i][c + 1] = (frames[i][c + 1] - my) + ABS_KEEP * my; }
        else { out[i][c] = 0; out[i][c + 1] = 0; }
      }
    } else for (let i = 0; i < n; i++) { out[i][c] = 0; out[i][c + 1] = 0; }
  }
  for (let i = 1; i < n; i++) for (let s = 0; s < 2; s++) {
    const c = LOC + 2 * s;
    if (frames[i][FLAG + s] > 0.5 && frames[i - 1][FLAG + s] > 0.5) {
      out[i][BASE + 2 * s] = (out[i][c] - out[i - 1][c]) * 4;
      out[i][BASE + 2 * s + 1] = (out[i][c + 1] - out[i - 1][c + 1]) * 4;
    }
  }
  for (let i = 0; i < n; i++) for (let s = 0; s < 2; s++) {
    if (frames[i][FLAG + s] > 0.5) bends(frames[i], s * SHAPE).forEach((v, k) => { out[i][BASE + 4 + 15 * s + k] = v; });
  }
  return out;
}
