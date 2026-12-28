/**
 * features.js - turn MediaPipe hand landmarks into a fixed-length number vector per video frame.
 *
 * Per hand (slot 0 = "Left" as MediaPipe reports it, slot 1 = "Right"):
 *   hand SHAPE   : 20 landmarks relative to the wrist, divided by the wrist->middle-knuckle length
 *                  (so it does not matter how big the hand looks or where it is in the picture)   -> 60 numbers
 *   hand LOCATION: wrist x,y in the picture (0..1)                                               ->  2 numbers
 * plus the vector between the two wrists (in hand-size units) and a "hand present" flag per slot.
 * Total FEATURE_LENGTH = 2*60 + 2*2 + 2 + 2 = 128.
 * LOCATION matters in ISL (signs are made at the face, chest ...) but there is no body tracking yet, so it is the
 * position in the camera picture - sit at the same distance/position when teaching and when signing.
 */
export const HAND_POINTS = 21;
export const SHAPE_LEN = (HAND_POINTS - 1) * 3;
export const FEATURE_LENGTH = 2 * SHAPE_LEN + 2 * 2 + 2 + 2;

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

/** hands: [{landmarks:[{x,y,z}*21], label:"Left"|"Right"}]  ->  Float32Array(FEATURE_LENGTH) or null if no hands */
export function frameFeatures(hands) {
  if (!hands || hands.length === 0) return null;
  const slots = [null, null];
  const sorted = [...hands].sort((a, b) => a.landmarks[0].x - b.landmarks[0].x);
  for (const h of sorted) {
    let s = h.label === "Right" ? 1 : 0;
    if (slots[s]) s = 1 - s; // two hands with the same label: fall back to picture order
    if (!slots[s]) slots[s] = h;
  }
  const f = new Float32Array(FEATURE_LENGTH);
  const wrists = [null, null];
  const scales = [1, 1];
  slots.forEach((h, s) => {
    if (!h) return;
    const lm = h.landmarks;
    const sc = Math.max(dist3(lm[0], lm[9]), 1e-4);
    scales[s] = sc;
    wrists[s] = lm[0];
    let o = s * SHAPE_LEN;
    for (let i = 1; i < HAND_POINTS; i++) {
      f[o++] = (lm[i].x - lm[0].x) / sc;
      f[o++] = (lm[i].y - lm[0].y) / sc;
      f[o++] = ((lm[i].z ?? 0) - (lm[0].z ?? 0)) / sc;
    }
    f[2 * SHAPE_LEN + s * 2] = lm[0].x;
    f[2 * SHAPE_LEN + s * 2 + 1] = lm[0].y;
    f[FEATURE_LENGTH - 2 + s] = 1;
  });
  if (wrists[0] && wrists[1]) {
    const sc = (scales[0] + scales[1]) / 2;
    f[2 * SHAPE_LEN + 4] = (wrists[1].x - wrists[0].x) / sc;
    f[2 * SHAPE_LEN + 5] = (wrists[1].y - wrists[0].y) / sc;
  }
  return f;
}

/** Mean absolute change between two frames' features (hand motion energy). null frames count as "no motion info". */
export function motionEnergy(a, b) {
  if (!a || !b) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
