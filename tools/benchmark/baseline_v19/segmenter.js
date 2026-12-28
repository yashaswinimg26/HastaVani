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
  endGapMs: 600,
  stillMs: 800,
  stillEnergy: 0.012,
  moveEnergy: 0.03,
  minFrames: 6,
  maxFrames: 150,
  keepStillFrames: 6,
};

export class Segmenter {
  constructor(opts = {}) {
    this.o = { ...SEGMENT_DEFAULTS, ...opts };
    this.reset();
  }

  reset() {
    this.frames = [];
    this.lastSeen = 0;
    this.stillSince = null;
    this.prev = null;
    this.armed = true; // may start a new sign
    this.active = false;
  }

  get state() {
    return this.active ? "signing" : this.armed ? "waiting" : "hold-finished";
  }

  _finish() {
    const frames = this.frames;
    this.frames = [];
    this.active = false;
    this.stillSince = null;
    return frames.length >= this.o.minFrames ? frames : null;
  }

  /** feature: Float32Array or null (no hands); tMs: timestamp in ms */
  feed(feature, tMs) {
    const o = this.o;
    if (!feature) {
      this.prev = null;
      if (!this.active) {
        this.armed = true;
        return null;
      }
      if (tMs - this.lastSeen >= o.endGapMs) return this._finish();
      return null;
    }
    const energy = motionEnergy(this.prev, feature);
    this.prev = feature;
    this.lastSeen = tMs;
    if (!this.active) {
      if (!this.armed) {
        if (energy > o.moveEnergy) this.armed = true; // movement after a held sign: a new sign begins
        else return null;
      }
      this.active = true;
      this.armed = true;
      this.frames = [];
      this.stillSince = null;
    }
    this.frames.push(feature);
    if (energy < o.stillEnergy) {
      if (this.stillSince == null) this.stillSince = tMs;
      if (tMs - this.stillSince >= o.stillMs && this.frames.length >= o.minFrames) {
        // drop most of the trailing hold (frames recorded while still), keep a few
        let still = 0;
        for (let i = this.frames.length - 1; i > 0 && motionEnergy(this.frames[i - 1], this.frames[i]) < o.stillEnergy; i--) still++;
        if (still > o.keepStillFrames) this.frames.length -= still - o.keepStillFrames;
        this.armed = false;
        return this._finish();
      }
    } else this.stillSince = null;
    if (this.frames.length >= o.maxFrames) return this._finish();
    return null;
  }
}
