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

/** v24: FACE-RELATIVE position.  Optional 7 numbers appended to the 128 (a frame is then 135 long; old 128-long frames still work everywhere):
 *    [128..130] slot 0: palm-centre minus nose, x and y, in FACE-WIDTH units (so distance from the camera does not matter), and the distance
 *                from the nearest fingertip to the nose (face widths)
 *    [131..133] the same for slot 1
 *    [134]      1 = a face was found for this frame, 0 = not (the three/six numbers above are then 0 and are ignored when matching)
 *  Signs made at the forehead / cheek / chin / chest / far from the body differ mainly in these numbers. */
export const FACE_AT = FEATURE_LENGTH;            // 128
export const FACE_LEN = 7;
export const FEATURE_LENGTH_FACE = FEATURE_LENGTH + FACE_LEN;   // 135
export const FACE_FLAG = FEATURE_LENGTH_FACE - 1;               // 134

/** landmarks468: MediaPipe face mesh (x,y normalised 0..1); aspect = video width / height (so x and y distances are comparable).
 *  -> {nx, ny, w} nose tip and face width in aspect-corrected picture units, or null when the face is not usable. */
export function faceAnchor(lm, aspect = 4 / 3) {
  if (!lm || lm.length < 455) return null;
  const nose = lm[1], l = lm[234], r = lm[454];
  if (!nose || !l || !r) return null;
  const w = Math.hypot((r.x - l.x) * aspect, r.y - l.y);
  if (!(w > 0.02)) return null;       // face too small / bad detection
  return { nx: nose.x * aspect, ny: nose.y, w, aspect };
}

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));

/** Which feature slot a hand goes to (v21/v22).
 *  MediaPipe's Left/Right label is a per-frame guess that flips now and then (measured on real MediaPipe output: 6 % of single-hand frames and
 *  21 % of two-hand frames had a flipped or duplicated label), and every flip moved the whole 60-number hand shape into the other slot in the middle of a
 *  sign.  So the label is not used.  Instead a SlotTracker follows the hands from frame to frame:
 *    two hands  -> the one further left in the picture is slot 0, the other slot 1 (cannot flip);
 *    one hand   -> it keeps the slot it had in the previous frame (the nearest remembered wrist); with no memory it is slot 0.
 *  So a two-handed sign where one hand is missed for a few frames does not shuffle the remaining hand into the other slot, and a one-handed sign
 *  is always slot 0.  frameFeatures(hands) without a tracker (tests, tools) uses picture order only; "label" restores the v19/v20 rule. */
export const SLOT_MODE = "picture";

export class SlotTracker {
  constructor(maxMiss = 12) { this.maxMiss = maxMiss; this.reset(); }
  reset() { this.w = [null, null]; this.miss = 0; }
  /** hands -> [handForSlot0, handForSlot1] */
  assign(hands) {
    if (!hands || hands.length === 0) { if (++this.miss > this.maxMiss) this.w = [null, null]; return [null, null]; }
    this.miss = 0;
    const sorted = [...hands].sort((a, b) => a.landmarks[0].x - b.landmarks[0].x);
    const slots = [null, null];
    if (sorted.length >= 2) { slots[0] = sorted[0]; slots[1] = sorted[sorted.length - 1]; }
    else {
      const h = sorted[0], p = h.landmarks[0];
      const d = (w) => (w ? Math.hypot(w.x - p.x, w.y - p.y) : Infinity);
      const d0 = d(this.w[0]), d1 = d(this.w[1]);
      slots[d1 < d0 ? 1 : 0] = h;
    }
    slots.forEach((h, i) => { if (h) this.w[i] = { x: h.landmarks[0].x, y: h.landmarks[0].y }; });
    return slots;
  }
}

/** hands: [{landmarks:[{x,y,z}*21], label:"Left"|"Right"}]; slots: a SlotTracker (live use) | "picture" | "label".  -> Float32Array(FEATURE_LENGTH) or null if no hands */
export function frameFeatures(hands, slotsOrMode = SLOT_MODE, face) {
  // face: undefined = v22/v23 behaviour (128 numbers); null = face feature ON but no face found (135 numbers, flag 0); object from faceAnchor() = face found
  if (slotsOrMode instanceof SlotTracker) {
    const sl = slotsOrMode.assign(hands);
    if (!hands || hands.length === 0) return null;
    return buildFeatures(sl, face);
  }
  if (!hands || hands.length === 0) return null;
  const slots = [null, null];
  const sorted = [...hands].sort((a, b) => a.landmarks[0].x - b.landmarks[0].x);
  if (slotsOrMode === "picture") {
    if (sorted.length === 1) slots[0] = sorted[0];
    else { slots[0] = sorted[0]; slots[1] = sorted[sorted.length - 1]; }
  } else {
    for (const h of sorted) {
      let s = h.label === "Right" ? 1 : 0;
      if (slots[s]) s = 1 - s; // two hands with the same label: fall back to picture order
      if (!slots[s]) slots[s] = h;
    }
  }
  return buildFeatures(slots, face);
}

function buildFeatures(slots, face) {
  const f = new Float32Array(face === undefined ? FEATURE_LENGTH : FEATURE_LENGTH_FACE);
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
    if (face) {
      const a = face.aspect || 1;
      let cx = 0, cy = 0;
      for (const i of [0, 5, 9, 13, 17]) { cx += lm[i].x; cy += lm[i].y; }
      cx = (cx / 5) * a; cy /= 5;
      let tip = Infinity;
      for (const i of [4, 8, 12, 16, 20]) tip = Math.min(tip, Math.hypot(lm[i].x * a - face.nx, lm[i].y - face.ny));
      f[FACE_AT + s * 3] = (cx - face.nx) / face.w;
      f[FACE_AT + s * 3 + 1] = (cy - face.ny) / face.w;
      f[FACE_AT + s * 3 + 2] = Math.min(tip / face.w, 6);
    }
  });
  if (face) f[FACE_FLAG] = 1;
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
  const n = Math.min(a.length, b.length, FEATURE_LENGTH);   // v24: only the original 128 numbers count as hand motion (the face block is a position, not movement)
  for (let i = 0; i < n; i++) s += Math.abs(a[i] - b[i]);
  return s / n;
}
