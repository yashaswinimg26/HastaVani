#!/usr/bin/env node
/**
 * bench_pipeline.mjs - measure the ISL->speech recognition chain (features -> segmenter -> recogniser -> rolling) on landmark clips.
 *
 *   node tools/benchmark/bench_pipeline.mjs --landmarks /tmp/bench/full/landmarks.json --impl baseline|current [--out report.json]
 *
 *   --impl baseline : the frozen v19 modules in tools/benchmark/baseline_v19/
 *   --impl current  : frontend/src/sign2speech/   (what the app runs now)
 * Both are run with the SAME clips, the SAME train/test split (clips 0-2 of each sign teach, the rest test), the same random seeds.
 * The clips come from tools/benchmark/render_avatar_clips.py + extract_avatar_landmarks.py (real MediaPipe on the avatar), so the numbers
 * describe this avatar-derived test set ONLY, not real signers.
 * Between the "stills" of a clip the hand is held; those held frames are repeated with tiny landmark jitter (sigma --jitter, default 0.0012) to imitate tracker noise.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, v) => (x.startsWith("--") ? [...a, [x.slice(2), v[i + 1]]] : a), []));
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = args.impl === "baseline" ? path.join(here, "baseline_v19") : path.join(here, "../../frontend/src/sign2speech");
const imp = (f) => import(pathToFileURL(path.join(dir, f)).href);
const { frameFeatures: ff0, SlotTracker } = await imp("features.js");
const fx = (h, sl) => (sl ? ff0(h, sl) : (h ? ff0(h) : null));
const newSlots = () => (SlotTracker ? new SlotTracker() : null);   // v22: one SlotTracker per stream (the new build); the frozen v19 copy has its own features
const { Segmenter } = await imp("segmenter.js");
const { SignRecognizer } = await imp("recognizer.js");
const { RollingRecognizer } = await imp("rolling.js");
const gateMod = await imp("pausegate.js");
const PAUSE_MS = args.pause != null ? +args.pause : (gateMod.DEFAULT_PAUSE_MS ?? 2000);   // what the page starts with (baseline: useState(2) seconds)
const clips = JSON.parse(fs.readFileSync(args.landmarks, "utf8"));
const RECOPTS = args.opts ? JSON.parse(args.opts) : {}, SEGOPTS = args.seg ? JSON.parse(args.seg) : {}, ROLLOPTS = args.roll ? JSON.parse(args.roll) : {};
const FPS = args.fps != null ? +args.fps : 30, DT = 1000 / FPS, SC = FPS / 30;   // --fps 10|15|30|60: same real-time movement, fewer/more frames (v21: the camera of a slow laptop does not deliver 30 fps)
const JIT = args.jitter != null ? +args.jitter : 0.0012;   // tracker noise (normalised picture units, 0.0012 = about 0.8 px on a 640 px picture)

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(6.2831853 * r()); }
const jitter = (hands, r, s) => hands.map((h) => ({ ...h, landmarks: h.landmarks.map((p) => ({ x: p.x + gauss(r) * s, y: p.y + gauss(r) * s, z: p.z + gauss(r) * s })) }));

/** a clip -> {hands per frame (null = none), holdStart (frame index where the last movement ended)}.
 *  Realistic timing: the stills of a clip are KEY POSES; the hand glides between two key poses over 8 frames (0.27 s) with the landmarks
 *  interpolated, and the last pose is held 1.2-1.8 s (18 + 3*repeat frames, repeat is 6-12).  A key pose where MediaPipe found no hand
 *  becomes a dropout in the middle of the glide.  Held frames get tiny landmark jitter to imitate tracker noise. */
const MOVE_FRAMES = Math.max(2, Math.round(8 * SC));
function blend(a, b, t, r) {
  if (!a.length && !b.length) return null;
  if (!a.length || !b.length || a.length !== b.length) return (t < 0.5 ? a : b).length ? jitter(t < 0.5 ? a : b, r, JIT) : null;
  const sa = [...a].sort((x, y) => x.landmarks[0].x - y.landmarks[0].x), sb = [...b].sort((x, y) => x.landmarks[0].x - y.landmarks[0].x);
  return sa.map((h, i) => ({ label: h.label, landmarks: h.landmarks.map((p, k) => { const q = sb[i].landmarks[k]; return { x: p.x + (q.x - p.x) * t + gauss(r) * JIT, y: p.y + (q.y - p.y) * t + gauss(r) * JIT, z: p.z + (q.z - p.z) * t + gauss(r) * JIT }; }) }));
}
function expand(clip, seed) {
  const r = rng(seed), out = [], F = clip.frames; let holdStart = 0;
  for (let i = 0; i < Math.round(3 * SC); i++) out.push(F[0].hands.length ? jitter(F[0].hands, r, JIT) : null);
  for (let i = 0; i < F.length; i++) {
    if (i === F.length - 1) {
      holdStart = out.length;
      for (let k = 0; k < Math.round((18 + 3 * F[i].repeat) * SC); k++) out.push(F[i].hands.length ? jitter(F[i].hands, r, JIT) : null);
    } else for (let k = 1; k <= MOVE_FRAMES; k++) out.push(blend(F[i].hands, F[i + 1].hands, k / MOVE_FRAMES, r));
  }
  return { frames: out, holdStart };
}
const gap = (n) => Array.from({ length: Math.round(n * SC) }, () => null);

/** run the segmenter over frames; returns [{frames:[features], emitAt (frame index)}] */
function segment(frames, trailing = 40) {
  const seg = new Segmenter(SEGOPTS); const out = []; const sl = newSlots();
  [...frames, ...gap(trailing)].forEach((h, i) => { const s = seg.feed(fx(h, sl), i * DT); if (s) out.push({ frames: s, emitAt: i }); });
  return out;
}
const longest = (segs) => segs.reduce((b, s) => (!b || s.frames.length > b.frames.length ? s : b), null);

// ---------- 1. segmentation + delays ----------
const mkPrepared = (cl, off) => cl.map((c, i) => { const e = expand(c, 1000 + i + off); const segs = segment(e.frames); return { c, e, segs, main: longest(segs) }; });
const prepared = mkPrepared(clips, 0);
// --train other.json: teach from the TRAIN clips of another file and test on this file's TEST clips (a fresh set nobody tuned on)
const trainPrepared = args.train ? mkPrepared(JSON.parse(fs.readFileSync(args.train, "utf8")), 500000) : prepared;
if (args.debugseg) prepared.filter((p) => !p.main).slice(0, 5).forEach((p) => console.error('noSeg', p.c.cls, 'keyposes', p.c.frames.length, 'detected', p.c.frames.filter((f) => f.hands.length).length, 'frames', p.e.frames.length, 'handsframes', p.e.frames.filter(Boolean).length, 'segs', p.segs.length));
const segStats = { clips: prepared.length, noSegment: prepared.filter((p) => !p.main).length, multiSegment: prepared.filter((p) => p.segs.length > 1).length };
const delays = prepared.filter((p) => p.main).map((p) => (p.main.emitAt - p.e.holdStart) * DT);
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

// ---------- 2. teach + classify ----------
const classes = [...new Set(clips.map((c) => c.cls))].sort();
const heldOut = new Set(classes.filter((_, i) => i % 5 === 2));          // open-set test: never taught
function buildRec(exclude = new Set()) {
  const rec = new SignRecognizer(RECOPTS);
  for (const p of trainPrepared) if (p.c.split === "train" && p.main && !exclude.has(p.c.cls)) rec.addSample(p.c.cls, p.main.frames);
  return rec;
}
const rec = buildRec(), recOpen = buildRec(heldOut);
const tests = prepared.filter((p) => p.c.split === "test");
const res = []; const times = [];
for (const p of tests) {
  if (!p.main) { res.push({ cls: p.c.cls.toLowerCase(), cond: p.c.cond, best: null, accepted: false, none: true }); continue; }
  const t0 = performance.now(); const r = rec.predict(p.main.frames); times.push(performance.now() - t0);
  res.push({ cls: p.c.cls.toLowerCase(), cond: p.c.cond, best: r.best ?? null, label: r.label ?? null, accepted: !!r.accepted, conf: r.confidence ?? 0, reason: r.reason });
}
const T = (s) => String(s).toLowerCase();
const ok = (r) => r.accepted && r.label === r.cls, wrong = (r) => r.accepted && r.label !== r.cls;
const acc = (rs) => rs.filter(ok).length / rs.length;
const byCond = {}; for (const r of res) (byCond[r.cond] ??= []).push(r);
// confusion on the ranked best label, per-class P/R/F1 (a rejected clip counts as a miss)
const labels = [...new Set(res.map((r) => r.cls))].sort();
const conf = {}; for (const a of labels) { conf[a] = {}; for (const b of [...labels, "UNKNOWN"]) conf[a][b] = 0; }
for (const r of res) conf[r.cls][r.accepted && r.label ? r.label : "UNKNOWN"]++;
const perClass = labels.map((l) => {
  const tp = conf[l][l], fn = labels.reduce((s, b) => s + (b === l ? 0 : conf[l][b]), 0) + conf[l].UNKNOWN, fp = labels.reduce((s, a) => s + (a === l ? 0 : conf[a][l]), 0);
  const p = tp / (tp + fp || 1), rc = tp / (tp + fn || 1);
  return { cls: l, precision: +p.toFixed(3), recall: +rc.toFixed(3), f1: +((2 * p * rc) / (p + rc || 1)).toFixed(3) };
});
const pairs = {}; for (const a of labels) for (const b of labels) if (a !== b && conf[a][b]) { const k = [a, b].sort().join("~"); pairs[k] = (pairs[k] || 0) + conf[a][b]; }
const topPairs = Object.entries(pairs).sort((x, y) => y[1] - x[1]).slice(0, 12);

// ---------- 2b. leave-one-out on the TAUGHT clips only (this is what options are tuned on; the test clips are never used for tuning) ----------
function looTop1() {
  const train = trainPrepared.filter((p) => p.c.split === "train" && p.main); let ok = 0, acc = 0, wrongAcc = 0;
  for (const p of train) {
    const r = new SignRecognizer(RECOPTS);
    for (const q of train) if (q !== p) r.addSample(q.c.cls, q.main.frames);
    const pr = r.predict(p.main.frames);
    if (pr.best === p.c.cls.toLowerCase()) ok++;
    if (pr.accepted) { acc++; if (pr.label !== p.c.cls.toLowerCase()) wrongAcc++; }
  }
  return { top1: +(ok / train.length).toFixed(3), accepted: +(acc / train.length).toFixed(3), accepted_wrong: wrongAcc };
}
const loo = args.loo ? looTop1() : null;

// ---------- 3. open-set: signs the recogniser was never taught ----------
const openRes = tests.filter((p) => heldOut.has(p.c.cls) && p.main).map((p) => recOpen.predict(p.main.frames));
const falseAccept = openRes.filter((r) => r.accepted).length / (openRes.length || 1);
const knownRes = tests.filter((p) => !heldOut.has(p.c.cls) && p.main).map((p) => ({ cls: T(p.c.cls), r: recOpen.predict(p.main.frames) }));

// ---------- 4. streams: consecutive + repeated signs, the segmenter route and the rolling (continuous) route ----------
function makeStreams(n, len, seed) {
  const r = rng(seed), pool = tests.filter((p) => p.main && p.c.cond === "std");
  return Array.from({ length: n }, () => {
    const seq = []; for (let i = 0; i < len; i++) { const prev = seq[seq.length - 1]; let p = pool[Math.floor(r() * pool.length)]; if (prev && r() < 0.3) p = pool.find((q) => q.c.cls === prev.c.cls && q !== prev) || p; seq.push(p); }
    return seq;
  });
}
function editStats(truth, got) {   // Levenshtein with substitution/insertion/deletion counts
  const n = truth.length, m = got.length, D = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  for (let i = 0; i <= n; i++) D[i][0] = i; for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + (truth[i - 1] === got[j - 1] ? 0 : 1));
  return D[n][m];
}
function runStream(seq, mode, gapFrames) {
  const frames = []; const marks = [];
  seq.forEach((p) => { const e = expand(p.c, 5000 + frames.length); frames.push(...e.frames); marks.push({ end: frames.length - (e.frames.length - e.holdStart) , cls: T(p.c.cls) }); frames.push(...gap(gapFrames)); });
  const words = [], t0 = performance.now(), sl = newSlots();
  if (mode === "segmenter") {
    const seg = new Segmenter(SEGOPTS), gate = new gateMod.PauseGate(PAUSE_MS);   // same order of work as SignToSpeech.onFrame / onSegment
    [...frames, ...gap(60)].forEach((h, i) => {
      if (!gate.open(i * DT)) { if (seg.block) seg.block(fx(h, sl)); else seg.reset(); return; }   // v20 block(); the baseline only had reset()
      const s = seg.feed(fx(h, sl), i * DT);
      if (s) { const r = rec.predict(s); if (r.accepted) { words.push({ label: r.label, at: i }); gate.trigger(i * DT); } }
    });
  } else {
    const roll = new RollingRecognizer((fr) => rec.predict(fr), ROLLOPTS);
    [...frames, ...gap(60)].forEach((h, i) => { const r = roll.feed(fx(h, sl), i * DT); if (r) words.push({ label: r.label, at: i }); });
  }
  return { truth: seq.map((p) => T(p.c.cls)), got: words.map((w) => w.label), words, marks, ms: performance.now() - t0, nFrames: frames.length };
}
const streams = makeStreams(12, 8, 99); const streamOut = {};
for (const [mode, gapS] of [["segmenter", 0.8], ["segmenter", 2.5], ["rolling", 0.8], ["rolling", 2.5]]) {
  let truthN = 0, errs = 0, dup = 0, tokenDelays = [], ms = 0, frames = 0;
  for (const s of streams) {
    const r = runStream(s, mode, Math.round(gapS * 30)); truthN += r.truth.length; errs += editStats(r.truth, r.got); ms += r.ms; frames += r.nFrames;
    dup += Math.max(0, r.got.length - r.truth.length);
    // delay: emit time minus the end of the movement of the sign it most plausibly belongs to
    r.words.forEach((w) => { const m = r.marks.filter((k) => k.end <= w.at).pop(); if (m) tokenDelays.push((w.at - m.end) * DT); });
  }
  streamOut[`${mode}_hands_down_${gapS}s`] = { signs: truthN, edit_errors: errs, token_error_rate: +(errs / truthN).toFixed(3), extra_words: dup, mean_delay_ms: Math.round(mean(tokenDelays)), p95_delay_ms: Math.round(pct(tokenDelays, 0.95) || 0), cpu_ms_per_second_of_video: +((ms / (frames / FPS))).toFixed(1) };
}

// ---------- 5. speed micro-benchmarks ----------
const probe = tests.find((p) => p.main).main.frames;
const reps = 40; let t = performance.now(); for (let i = 0; i < reps; i++) rec.predict(probe); const predictMs = (performance.now() - t) / reps;
const fr = prepared.flatMap((p) => p.e.frames).filter(Boolean).slice(0, 3000); t = performance.now(); for (const h of fr) ff0(h); const featUs = ((performance.now() - t) / fr.length) * 1000;

const report = {
  impl: args.impl || "current", options: { rec: RECOPTS, seg: SEGOPTS, roll: ROLLOPTS }, classes: classes.length, taught_clips: trainPrepared.filter((p) => p.c.split === "train").length, test_file: args.landmarks, test_clips: tests.length,
  pause_gate_ms: PAUSE_MS,
  segmentation: { ...segStats, mean_wait_after_movement_ms: Math.round(mean(delays)), p95_wait_ms: Math.round(pct(delays, 0.95)) },
  classification: {
    accuracy_all_test: +acc(res).toFixed(3), accepted_and_correct: res.filter(ok).length, accepted_but_wrong: res.filter(wrong).length, rejected_as_unknown: res.filter((r) => !r.accepted).length,
    false_prediction_rate: +(res.filter(wrong).length / res.length).toFixed(3), precision_of_accepted: +(res.filter(ok).length / (res.filter((r) => r.accepted).length || 1)).toFixed(3),
    top1_ignoring_threshold: +(res.filter((r) => r.best === r.cls).length / res.length).toFixed(3),
    macro_f1: +mean(perClass.map((c) => c.f1)).toFixed(3), by_condition: Object.fromEntries(Object.entries(byCond).map(([k, v]) => [k, +acc(v).toFixed(3)])),
  },
  open_set: { never_taught_classes: [...heldOut], false_accept_rate: +falseAccept.toFixed(3), taught_classes_still_accepted: +(knownRes.filter((k) => k.r.accepted && k.r.label === k.cls).length / (knownRes.length || 1)).toFixed(3) },
  loo_train: loo,
  streams: streamOut,
  speed: { predict_ms_mean: +predictMs.toFixed(2), predict_ms_p95_over_test: +pct(times, 0.95).toFixed(2), features_us_per_frame: +featUs.toFixed(1), bank: `${classes.length} signs x 3 examples` },
  top_confused_pairs: topPairs, per_class: perClass,
};
console.log(JSON.stringify(report, null, 1));
if (args.out) fs.writeFileSync(args.out, JSON.stringify({ ...report, confusion: conf }, null, 1));
