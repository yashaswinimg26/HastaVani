/**
 * engine.js - plays signs on a skeleton, the way the Sign-Kit reference does.
 *
 * A sign is a list of STEPS. A step is a list of targets {bone, axis, to, dir}: "rotate this bone about this
 * axis to this angle (radians)".  All targets of a step move together; when they have arrived the avatar holds
 * the pose for a moment, then the next step starts (for letters/words the last step returns to neutral).
 *
 * Differences from the reference (same end poses, nicer motion):
 *   * time based, not frame based: the same speed on a 30 Hz and a 144 Hz screen
 *   * all axes of a step arrive together with ease-in/ease-out (the reference moves each axis at a constant
 *     speed, so they arrive at different moments)
 *   * a bone that is missing from the skeleton is skipped and reported, instead of crashing
 * Same as the reference: a target only moves in its `dir` ("+" = only upward, "-" = only downward).
 * That is why a couple of reference signs (T, TIME) contain targets that never move; set
 * `strictDirection: false` to ignore the flag and always go to the target.
 *
 * This file has no dependency on three.js: `getBone(name)` must return an object with `.rotation.{x,y,z}`.
 */

export const DEFAULT_SETTINGS = {
  speed: 0.13,       // v22: was 0.1 (reference default) - signs play about 1.3x faster; slider range 0.05 - 0.5. reference units: radians per frame at 60 fps (so 6 rad/s at 0.1). Slider range 0.05 - 0.5
  hold: 450,         // v22: ms to hold a formed pose (was 800, the reference default "pause"); the slider still goes up to 2000
  gap: 150,          // v22: (was 250) ms after the last step of a sign (the return to neutral) before the next sign
  minStepMs: 90,
  strictDirection: true,
};

export const MIN_CLIP_SECONDS = 0.9;
const AXES = ["x", "y", "z"];

export function easeInOut(t) {
  return t * t * (3 - 2 * t);
}

// ---- quaternion helpers for recorded clips (plain arrays [x,y,z,w]; no three.js needed) -------------------------
export function slerp(a, b, t) {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let d = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0, s1;
  if (d > 0.9995) { s0 = 1 - t; s1 = t; }
  else { const th = Math.acos(Math.min(d, 1)), sn = Math.sin(th); s0 = Math.sin((1 - t) * th) / sn; s1 = Math.sin(t * th) / sn; }
  const q = [a[0] * s0 + bx * s1, a[1] * s0 + by * s1, a[2] * s0 + bz * s1, a[3] * s0 + bw * s1];
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Euler angles (radians, three.js default order XYZ) -> quaternion [x,y,z,w] */
export function eulerToQuat(x, y, z) {
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2), s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

/** Face weights of a clip at `sec` -> {name: weight} (linear), or null when the clip has no face track */
export function sampleFace(clip, sec) {
  const f = clip.face; if (!f || !f.w?.length) return null;
  const n = clip.t.length; let i = 0;
  while (i < n - 2 && clip.t[i + 1] < sec) i++;
  const a = f.w[Math.min(i, f.w.length - 1)], b = f.w[Math.min(i + 1, f.w.length - 1)];
  const span = (clip.t[i + 1] ?? clip.t[i]) - clip.t[i] || 1e-6, k = Math.min(Math.max((sec - clip.t[i]) / span, 0), 1), out = {};
  f.names.forEach((nm, j) => { out[nm] = a[j] + (b[j] - a[j]) * k; });
  return out;
}

/** Sample a clip ({t:[seconds], q:[[flat quats per frame]]}) at time `sec` -> flat array of quats (4 per bone) */
export function sampleClip(clip, sec) {
  const n = clip.t.length;
  if (n === 0) return [];
  if (sec <= clip.t[0]) return clip.q[0];
  if (sec >= clip.t[n - 1]) return clip.q[n - 1];
  let i = 0;
  while (i < n - 2 && clip.t[i + 1] < sec) i++;
  const span = clip.t[i + 1] - clip.t[i] || 1e-6, k = (sec - clip.t[i]) / span;
  const a = clip.q[i], b = clip.q[i + 1], out = new Array(a.length);
  for (let j = 0; j < a.length; j += 4) {
    const q = slerp(a.slice(j, j + 4), b.slice(j, j + 4), k);
    out[j] = q[0]; out[j + 1] = q[1]; out[j + 2] = q[2]; out[j + 3] = q[3];
  }
  return out;
}

/** Pose targets the reference calls "defaultPose": head tilt, arms down, forearms forward. */
export function neutralStep(library) {
  return library.meta.default_pose.map((t) => ({
    bone: t.bone,
    axis: t.axis,
    to: t.to,
    dir: t.to >= 0 ? "+" : "-",
  }));
}

/** Every bone/axis any sign touches, back to its neutral value (0, or the default pose value). */
export function resetStep(library) {
  const neutral = new Map(library.meta.default_pose.map((t) => [t.bone + "|" + t.axis, t.to]));
  const seen = new Map();
  const all = [...Object.values(library.words), ...Object.values(library.letters)];
  for (const s of all) {
    for (const step of s.steps) {
      for (const t of step) {
        const k = t.bone + "|" + t.axis;
        if (!seen.has(k)) seen.set(k, { bone: t.bone, axis: t.axis, to: neutral.get(k) ?? 0, dir: "*" });
      }
    }
  }
  for (const t of library.meta.default_pose) {
    const k = t.bone + "|" + t.axis;
    if (!seen.has(k)) seen.set(k, { bone: t.bone, axis: t.axis, to: t.to, dir: "*" });
  }
  return [...seen.values()];
}

/**
 * "Fingerspelling ready" arm position: the arm and forearm (not hand/fingers) of letter I, which the reference data uses for a
 * relaxed two-handed spelling position in front of the body. One-handed letters (C, L, V ...) leave the other arm at the neutral
 * pose, which hangs out at the side, so the hands drifted apart. With this the idle arm rests next to the signing hand.
 * It is a posture only - no letter's own fingers or arm targets are changed.
 */
export function spellStance(library) {
  // v19: the stance always comes from the earlier Sign-Kit I (kept as letters_signkit), even though the I that is SHOWN is the chart one
  const I = (library.letters_signkit || library.letters)?.I?.steps?.[0] || [];
  return I.filter((t) => /(Arm|ForeArm)$/.test(t.bone)).map((t) => ({ ...t, dir: "*" }));
}

/**
 * A pose step that is complete: every bone/axis any sign uses is set - the ones this step names to the step's value, all the others
 * back to neutral. Without this a letter only changed the bones it mentions, so whatever the PREVIOUS letter had done to the other
 * bones stayed (a second P ended with the left arm swung behind the body).
 */
export function completeStep(step, library, cache = null, stance = false) {
  const base = cache?.reset ?? resetStep(library);
  if (cache && !cache.reset) cache.reset = base;
  const out = new Map(base.map((t) => [t.bone + "|" + t.axis, t]));
  if (stance) {
    const st = cache ? (cache.stance ??= spellStance(library)) : spellStance(library);
    // only for an arm the letter does not use at all: a letter that sets part of an arm keeps exactly its own pose
    const used = new Set(step.map((t) => t.bone));
    for (const t of st) if (!used.has(t.bone)) out.set(t.bone + "|" + t.axis, t);
  }
  // dir "*": go exactly to the target. The reference's "+"/"-" flag ("never move down/up") assumes the avatar starts from neutral;
  // after another letter it would keep that letter's larger value and the pose would come out wrong.
  for (const t of step) out.set(t.bone + "|" + t.axis, { ...t, dir: "*" });
  return [...out.values()];
}

export class SignPlayer {
  /**
   * @param getBone  (name) => object with rotation.{x,y,z}, or null
   * @param library  parsed signs/library.json
   * @param opts     DEFAULT_SETTINGS overrides + callbacks onItemStart(item,i) onItemEnd(item,i) onIdle() onWarn(msg)
   */
  constructor(getBone, library, opts = {}) {
    this.getBone = getBone;
    this.library = library;
    this.settings = { ...DEFAULT_SETTINGS };
    this.cb = {};
    for (const [k, v] of Object.entries(opts)) {
      if (k in DEFAULT_SETTINGS) this.settings[k] = v;
      else this.cb[k] = v;
    }
    this.queue = []; // items waiting: {id, steps, ...}
    this.cur = null; // item being played: {item, stepIndex}
    this.phase = "idle"; // idle | moving | holding
    this.move = null; // {targets, t, duration}
    this.holdLeft = 0;
    this.warned = new Set();
    this.counter = 0;
    this.itemIndex = -1; // running index of non-silent items, passed to the callbacks
    this.paused = false;
    this.clipBones = new Set(); // bones a recorded clip has moved (they are eased back to neutral afterwards)
  }

  /** Freeze the avatar where it is; resume() carries on from the same moment. */
  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  setSettings(partial) {
    for (const [k, v] of Object.entries(partial)) if (k in DEFAULT_SETTINGS) this.settings[k] = v;
  }

  get busy() {
    return this.phase !== "idle" || this.queue.length > 0;
  }

  /** Items: {id?, name, label?, steps}. Plays in order. */
  enqueue(items, { interrupt = false } = {}) {
    if (interrupt) this.interrupt();
    for (const it of items) this.queue.push({ id: it.id ?? ++this.counter, ...it });
  }

  /** Stop what is playing and go back to the neutral pose before whatever is queued next. */
  interrupt() {
    this.paused = false;
    this.queue.length = 0;
    this.cur = null;
    this.move = null;
    this.phase = "idle";
    this.holdLeft = 0;
    this.clipState = null;
    this.cb.onFace?.(null);
    if (this.clipBones.size) this.queue.push({ id: ++this.counter, name: "CLIP-RETURN", kind: "system", returnBones: [...this.clipBones], silent: true });
    this.queue.push({ id: ++this.counter, name: "RESET", kind: "system", steps: [resetStep(this.library)], silent: true });
  }

  /** Instantly put every bone in the neutral pose (no animation). */
  snapToNeutral() {
    for (const t of resetStep(this.library)) {
      const b = this.getBone(t.bone);
      if (b) b.rotation[t.axis] = t.to;
    }
    for (const name of this.clipBones) {
      const b = this.getBone(name);
      if (b?.quaternion) b.quaternion.set(...this._neutralQuat(name));
    }
    this.clipBones.clear();
  }

  /** neutral orientation of a bone: the default-pose Euler targets if it has any, else identity */
  _neutralQuat(name) {
    const e = { x: 0, y: 0, z: 0 };
    for (const t of this.library.meta.default_pose) if (t.bone === name) e[t.axis] = t.to;
    return eulerToQuat(e.x, e.y, e.z);
  }

  // ---------------------------------------------------------------------------------------------- internals
  _warn(msg) {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    this.cb.onWarn?.(msg);
  }

  _prepareStep(step) {
    const targets = [];
    for (const t of step) {
      const obj = this.getBone(t.bone);
      if (!obj) {
        this._warn(`bone not found in the avatar: ${t.bone}`);
        continue;
      }
      const from = obj.rotation[t.axis];
      let to = t.to;
      if (this.settings.strictDirection) {
        if (t.dir === "+" && !(from < t.to)) to = from; // reference: never moves down on a "+" target
        else if (t.dir === "-" && !(from > t.to)) to = from; // ... never moves up on a "-" target
      }
      targets.push({ obj, axis: t.axis, from, to });
    }
    // Bones that have a quaternion (every real avatar bone) turn along the SHORTEST rotation from where they are now to the
    // target (slerp). Interpolating each Euler angle separately made the arms swing the long way round - e.g. right after a
    // recorded clip, whose pose has equivalent Euler angles on another branch - which looked like the arms rotating backwards.
    const byBone = new Map();
    for (const g of targets) if (g.obj.quaternion) { if (!byBone.has(g.obj)) byBone.set(g.obj, []); byBone.get(g.obj).push(g); }
    const slerps = [];
    let maxDelta = 0;
    for (const [obj, gs] of byBone) {
      const e = { x: obj.rotation.x, y: obj.rotation.y, z: obj.rotation.z };
      for (const g of gs) e[g.axis] = g.to;
      const q = obj.quaternion;
      const qFrom = [q.x, q.y, q.z, q.w], qTo = eulerToQuat(e.x, e.y, e.z);
      const dot = Math.min(1, Math.abs(qFrom[0] * qTo[0] + qFrom[1] * qTo[1] + qFrom[2] * qTo[2] + qFrom[3] * qTo[3]));
      maxDelta = Math.max(maxDelta, 2 * Math.acos(dot));
      slerps.push({ obj, qFrom, qTo });
    }
    const plain = targets.filter((g) => !g.obj.quaternion);
    for (const g of plain) maxDelta = Math.max(maxDelta, Math.abs(g.to - g.from));
    const radPerSec = Math.max(this.settings.speed, 0.01) * 60;
    const duration = maxDelta < 1e-6 ? 0 : Math.max(maxDelta / radPerSec, this.settings.minStepMs / 1000);
    return { targets: plain, slerps, t: 0, duration };
  }

  /** Begin the next queued item (if none is current) and its first/next step. Returns false when nothing is left. */
  _startNext() {
    while (!this.cur) {
      const item = this.queue.shift();
      if (!item) return false;
      this.cur = { item, stepIndex: 0, index: item.silent ? -1 : ++this.itemIndex };
      if (!item.silent) this.cb.onItemStart?.(item, this.cur.index);
      if ((item.kind === "letter" || item.kind === "word") && item.steps?.length && !item.complete) {
        item.steps = [completeStep(item.steps[0], this.library, this._poseCache ??= {}, item.kind === "letter"), ...item.steps.slice(1)];
        item.complete = true;
      }
      if (item.clip) { this._beginClip(item.clip); return true; }
      if (item.returnBones) { this._beginReturn(item.returnBones); return true; }
      if (!item.steps || item.steps.length === 0) this._endItem();
    }
    this._beginStep();
    return true;
  }

  // --- recorded clips (quaternion keyframes, e.g. retargeted SilentTalk data) --------------------------------
  _bonesNow(names) {
    return names.map((n) => { const b = this.getBone(n); const q = b?.quaternion; return q ? [q.x, q.y, q.z, q.w] : [0, 0, 0, 1]; });
  }
  _setQuats(names, flat) {
    names.forEach((n, i) => { const b = this.getBone(n); if (b?.quaternion) b.quaternion.set(flat[4 * i], flat[4 * i + 1], flat[4 * i + 2], flat[4 * i + 3]); });
  }
  _beginClip(clip) {
    const names = clip.bones;
    names.forEach((n) => { if (!this.getBone(n)) this._warn(`bone not found in the avatar: ${n}`); else this.clipBones.add(n); });
    this.clipState = { clip, names, from: this._bonesNow(names), t: 0, blend: 0.3, out: false, length: clip.t[clip.t.length - 1] || 0 };
    this.phase = "clip";
  }
  _beginReturn(bones) {
    this.clipState = { names: bones, from: this._bonesNow(bones), t: 0, blend: 0.35, out: true, ret: true, length: 0, clip: null };
    this.phase = "clip";
  }
  /** returns seconds left over after the clip finished (>= 0), or -1 while still running */
  _stepClip(dt) {
    const s = this.clipState;
    const rate = Math.min(Math.max(this.settings.speed / 0.1, 0.4), 4);
    // Very short recorded signs (a quarter of a second) are stretched so they can be read, then the last pose is held.
    const play = Math.max(s.length / rate, s.out ? 0 : MIN_CLIP_SECONDS);
    // Signs that follow each other flow together: no return to neutral, a short hold, and the next clip blends in from this pose.
    const nextIsClip = !s.out && !!this.queue[0]?.clip;
    const hold = s.out ? 0 : Math.min(this.settings.hold / 1000, nextIsClip ? 0.15 : Infinity);
    const tail = nextIsClip ? 0 : s.blend;
    s.t += dt;
    const flat = new Array(s.names.length * 4);
    const neutral = s.names.map((n) => this._neutralQuat(n));
    const put = (i, q) => { flat[4 * i] = q[0]; flat[4 * i + 1] = q[1]; flat[4 * i + 2] = q[2]; flat[4 * i + 3] = q[3]; };
    const total = s.out ? s.blend : s.blend + play + hold + tail;
    if (s.out) {
      const k = easeInOut(Math.min(s.t / s.blend, 1));
      s.names.forEach((_, i) => put(i, slerp(s.from[i], neutral[i], k)));
    } else if (s.t < s.blend) {
      const k = easeInOut(s.t / s.blend), first = sampleClip(s.clip, 0);
      s.names.forEach((_, i) => put(i, slerp(s.from[i], first.slice(4 * i, 4 * i + 4), k)));
    } else if (s.t < s.blend + play + hold) {
      const f = sampleClip(s.clip, Math.min((s.t - s.blend) / play, 1) * s.length);
      for (let i = 0; i < flat.length; i++) flat[i] = f[i];
    } else {
      const k = tail === 0 ? 0 : easeInOut(Math.min((s.t - s.blend - play - hold) / tail, 1)), last = sampleClip(s.clip, s.length);
      s.names.forEach((_, i) => put(i, slerp(last.slice(4 * i, 4 * i + 4), neutral[i], k)));
    }
    this._setQuats(s.names, flat);
    if (this.cb.onFace && s.clip) { // mouth shapes / brows recorded with the sign, faded in and out with the movement
      const tc = Math.min(Math.max((s.t - s.blend) / play, 0), 1) * s.length;
      const fade = s.t < s.blend ? s.t / s.blend : tail === 0 ? 1 : Math.max(0, 1 - Math.max(0, s.t - s.blend - play - hold) / tail);
      const w = sampleFace(s.clip, tc);
      if (w) for (const k of Object.keys(w)) w[k] *= fade;
      this.cb.onFace(w);
    }
    return s.t >= total ? s.t - total : -1;
  }

  _beginStep() {
    this.move = this._prepareStep(this.cur.item.steps[this.cur.stepIndex]);
    this.phase = "moving";
  }

  _endItem() {
    const { item, index } = this.cur;
    this.cur = null;
    this.phase = "idle";
    if (!item.silent) this.cb.onItemEnd?.(item, index);
    if (this.queue.length === 0) this.cb.onIdle?.();
  }

  _apply(p) {
    const k = easeInOut(Math.min(Math.max(p, 0), 1));
    for (const g of this.move.targets) g.obj.rotation[g.axis] = g.from + (g.to - g.from) * k;
    for (const s of this.move.slerps) { const r = slerp(s.qFrom, s.qTo, k); s.obj.quaternion.set(r[0], r[1], r[2], r[3]); }
  }

  /** Advance by dt seconds (call once per rendered frame). */
  update(dt) {
    if (this.paused) return;
    let remaining = Math.min(dt, 0.25); // never jump after a stalled tab
    let guard = 0;
    while (remaining > 0 && guard++ < 1000) {
      if (this.phase === "idle") {
        if (!this._startNext()) return;
        continue;
      }
      if (this.phase === "clip") {
        const left = this._stepClip(remaining);
        if (left < 0) return;
        const s = this.clipState;
        if (s.ret) for (const n of s.names) this.clipBones.delete(n);
        else for (const n of s.names) this.clipBones.delete(n); // back at neutral
        this.clipState = null;
        remaining = left;
        this.holdLeft = this.cur.item.silent || this.queue[0]?.clip ? 0 : this.settings.gap / 1000;
        this.phase = "holding";
        this.cur.stepIndex = Infinity; // the hold below ends the item
        continue;
      }
      if (this.phase === "moving") {
        const m = this.move;
        const left = m.duration - m.t;
        if (remaining < left) {
          m.t += remaining;
          this._apply(m.t / m.duration);
          return;
        }
        remaining -= left;
        m.t = m.duration;
        for (const g of m.targets) g.obj.rotation[g.axis] = g.to;
        for (const s of m.slerps) s.obj.quaternion.set(s.qTo[0], s.qTo[1], s.qTo[2], s.qTo[3]);
        const item = this.cur.item;
        const last = this.cur.stepIndex >= item.steps.length - 1;
        this.holdLeft = (last ? this.settings.gap : this.settings.hold) / 1000;
        if (item.silent) this.holdLeft = 0;
        this.phase = "holding";
        continue;
      }
      if (this.phase === "holding") {
        if (remaining < this.holdLeft) {
          this.holdLeft -= remaining;
          return;
        }
        remaining -= this.holdLeft;
        this.holdLeft = 0;
        this.cur.stepIndex += 1;
        if (this.cur.stepIndex >= (this.cur.item.steps?.length ?? 0)) this._endItem(); // phase -> idle
        else this._beginStep();
      }
    }
  }
}
