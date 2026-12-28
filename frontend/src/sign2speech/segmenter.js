/**
 * segmenter.js - cuts the stream of frames into individual signs.
 *
 * A sign starts when a hand appears and ends when
 *   (a) no hand has been visible for `endGapMs`, or
 *   (b) the hands have been held still for `stillMs` (static signs such as fingerspelled letters are held poses).
 * After (b) the segmenter waits for movement or for the hands to leave before it starts the next sign, so one held
 * pose is never reported twice.  Segments shorter than `minFrames` are dropped (flicker / accidental hand).
 * feed() returns the finished segment (array of Float32Array) or null.
 */
import { motionEnergy } from "./features.js";

export const SEGMENT_DEFAULTS = {
  endGapMs: 400,        // v19: 600
  stillMs: 450,         // v19: 800 (with window energy this is the time the hand must be still AFTER the window has settled)
  stillEnergy: 0.012,   // "frame" mode (v19): mean change between two neighbouring frames
  moveEnergy: 0.03,
  minFrames: 6,
  maxFrames: 150,
  keepStillFrames: 6,
  // v20 "window" mode: tracker noise makes a held hand jump a little from frame to frame (about as much as a slow movement), so v19's
  // frame-to-frame test almost never saw a hand as "still" and the sign only ended when the hands were lowered.  The window test compares
  // the AVERAGE of the last `win` frames with the average of the `win` frames before them: noise cancels out, real movement adds up.
  energyMode: "window",   // "frame" = v19 behaviour
  win: 6,               // frames; used when timeBased is false (v20)
  // v21: everything above that was counted in frames assumed 30 fps.  A laptop that delivers 12 fps made "6 frames" half a second (the sign ended
  // late, short signs were dropped); a 60 fps camera made it 100 ms (noise looked like movement).  timeBased turns them into milliseconds, using the
  // frame rate measured from the frame timestamps.  At 30 fps the numbers are exactly the v20 ones (200 ms = 6 frames).
  timeBased: true,
  windowMs: 200, minMs: 200, keepStillMs: 200, maxMs: 5000,
  minWin: 3, maxWin: 10,
  wristGain: 0.5,
  stillEnergyW: 0.05,
  moveEnergyW: 0.09,
};

/** How much the hands moved between the average of the newest W frames and the average of the W frames before them.
 *  = hand SHAPE change (mean absolute difference over the 120 shape numbers, hand-size units)
 *  + 0.5 x wrist travel of each hand (picture units / 0.1, i.e. in rough hand sizes).  v19's frame energy averaged ALL 128 numbers, so moving a hand
 *  across the picture (2 numbers out of 128) hardly counted as movement; tracker noise on the shape numbers decided everything.
 *  A hand that appears or disappears inside the window counts as movement (+1). */
export function windowEnergy(ring, W, wristGain = 0.5) {
  const n = ring.length; let shape = 0, wrist = 0, flags = 0;
  for (let k = 0; k < 120; k++) {
    let a = 0, b = 0;
    for (let i = n - W; i < n; i++) a += ring[i][k];
    for (let i = n - 2 * W; i < n - W; i++) b += ring[i][k];
    shape += Math.abs(a - b);
  }
  for (let h = 0; h < 2; h++) {
    let fa = 0, fb = 0, xa = 0, ya = 0, xb = 0, yb = 0;
    for (let i = n - W; i < n; i++) { fa += ring[i][126 + h]; xa += ring[i][120 + h * 2]; ya += ring[i][121 + h * 2]; }
    for (let i = n - 2 * W; i < n - W; i++) { fb += ring[i][126 + h]; xb += ring[i][120 + h * 2]; yb += ring[i][121 + h * 2]; }
    if (fa === W && fb === W) wrist += (Math.abs(xa - xb) + Math.abs(ya - yb)) / W / 0.1;
    else if (fa !== fb) flags += 1;
  }
  return shape / (W * 120) + wristGain * wrist + flags;
}

export class Segmenter {
  constructor(opts = {}) {
    this.o = { ...SEGMENT_DEFAULTS, ...opts };
    this.reset();
  }

  reset() {
    this.ring = [];
    this.stillIdx = 0;
    this.frames = [];
    this.lastSeen = 0;
    this.stillSince = null;
    this.prev = null;
    this.armed = true; // may start a new sign
    this.needStill = false; // v24: after an EARLY emit (sign still in progress) wait until the hands have been still once before a new sign can start
    this.active = false;
    this.dtMs = 33.3;  // measured time between frames (smoothed)
    this.lastT = null;
    this.startT = 0;
    this.info = null;  // v21: timing of the last finished segment {startT, motionEndT, emitT, frames, fps}
  }

  get fps() { return 1000 / this.dtMs; }
  _win() { const o = this.o; return o.timeBased ? Math.max(o.minWin, Math.min(o.maxWin, Math.round(o.windowMs / this.dtMs))) : o.win; }
  _minFrames() { const o = this.o; return o.timeBased ? Math.max(4, Math.round(o.minMs / this.dtMs)) : o.minFrames; }
  _keep() { const o = this.o; return o.timeBased ? Math.max(2, Math.round(o.keepStillMs / this.dtMs)) : o.keepStillFrames; }
  _tick(tMs) {
    if (this.lastT != null) { const d = tMs - this.lastT; if (d > 0 && d < 500) this.dtMs = 0.9 * this.dtMs + 0.1 * d; }
    this.lastT = tMs;
  }

  /** v20: call this INSTEAD of feed() while the pause gate is closed.  The sign in progress is dropped, but the hands are still watched: a pose that is
   *  merely held up until the pause ends is not a new sign (v19 reset() re-armed the segmenter, so a held pose was reported again). */
  block(feature) {
    const o = this.o;
    this.frames = []; this.active = false; this.stillSince = null; this.needStill = false;   // (v24) while blocked, armed=false already requires movement after a hold
    if (!feature) { this.ring = []; this.prev = null; this.armed = true; return; }
    this.armed = false; this.prev = feature;
    if (o.energyMode === "window") { this.ring.push(feature); const cap = 2 * (o.timeBased ? o.maxWin : o.win); while (this.ring.length > cap) this.ring.shift(); }
  }

  /** v24: end the sign in progress NOW (the caller already recognised it with enough confidence) instead of waiting for the hands to settle.
   *  Returns the frames, or null when there is no sign in progress / too little of it.  The hands must be still once before the next sign starts, so
   *  the same sign is never reported twice while it is still being made. */
  emitNow(tMs) {
    if (!this.active || this.frames.length < this._minFrames()) return null;
    this.info = { startT: this.startT, motionEndT: tMs, emitT: tMs, frames: this.frames.length, fps: this.fps, early: true };
    this.armed = false; this.needStill = true;
    return this._finish();
  }

  get state() {
    return this.active ? "signing" : this.armed ? "waiting" : "hold-finished";
  }

  _finish() {
    const frames = this.frames;
    this.frames = [];
    this.active = false;
    this.stillSince = null;
    return frames.length >= this._minFrames() ? frames : null;
  }

  /** feature: Float32Array or null (no hands); tMs: timestamp in ms */
  feed(feature, tMs) {
    const o = this.o;
    this._tick(tMs);
    if (!feature) {
      this.prev = null; this.ring = []; this.needStill = false;
      if (!this.active) {
        this.armed = true;
        return null;
      }
      if (tMs - this.lastSeen >= o.endGapMs) { this.info = { startT: this.startT, motionEndT: this.lastSeen, emitT: tMs, frames: this.frames.length, fps: this.fps }; return this._finish(); }
      return null;
    }
    let energy;
    if (o.energyMode === "window") {
      const W = this._win(); this.ring.push(feature); while (this.ring.length > 2 * (o.timeBased ? o.maxWin : W)) this.ring.shift();
      energy = this.ring.length < 2 * W ? Infinity : windowEnergy(this.ring, W, o.wristGain);   // too little history: not "still" yet
    } else energy = motionEnergy(this.prev, feature);
    this.prev = feature;
    const stillE = o.energyMode === "window" ? o.stillEnergyW : o.stillEnergy, moveE = o.energyMode === "window" ? o.moveEnergyW : o.moveEnergy;
    this.lastSeen = tMs;
    if (!this.active) {
      if (this.needStill) { if (energy < stillE) this.needStill = false; return null; }
      if (!this.armed) {
        if (energy > moveE) this.armed = true; // movement after a held sign: a new sign begins
        else return null;
      }
      this.active = true;
      this.armed = true;
      this.frames = [];
      this.stillSince = null;
      this.startT = tMs;
    }
    this.frames.push(feature);
    if (energy < stillE) {
      if (this.stillSince == null) { this.stillSince = tMs; this.stillIdx = this.frames.length; }
      if (tMs - this.stillSince >= o.stillMs && this.frames.length >= this._minFrames()) {
        this.info = { startT: this.startT, motionEndT: this.stillSince, emitT: tMs, frames: this.frames.length, fps: this.fps };
        // drop most of the trailing hold (frames recorded while still), keep a few
        if (o.energyMode === "window") this.frames.length = Math.min(this.frames.length, this.stillIdx + this._keep());
        else {
          let still = 0;
          for (let i = this.frames.length - 1; i > 0 && motionEnergy(this.frames[i - 1], this.frames[i]) < stillE; i--) still++;
          if (still > this._keep()) this.frames.length -= still - this._keep();
        }
        this.armed = false;
        return this._finish();
      }
    } else this.stillSince = null;
    if (o.timeBased ? tMs - this.startT >= o.maxMs : this.frames.length >= o.maxFrames) return this._finish();
    return null;
  }
}
