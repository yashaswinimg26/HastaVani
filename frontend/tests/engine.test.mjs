// Run:  npm test   (from frontend/)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SignPlayer, DEFAULT_SETTINGS, neutralStep, resetStep, completeStep, spellStance } from "../src/sign/engine.js";
import { planSequence, lettersOf } from "../src/sign/plan.js";
import * as THREE from "three";

const library = JSON.parse(readFileSync(new URL("../public/signs/library.json", import.meta.url)));
const ALL = [
  ...Object.entries(library.words).map(([n, s]) => ["word " + n, s]),
  ...Object.entries(library.letters).map(([n, s]) => ["letter " + n, s]),
];

function makeBones() {
  const bones = new Map();
  return {
    get: (name) => {
      if (!bones.has(name)) bones.set(name, { rotation: { x: 0, y: 0, z: 0 } });
      return bones.get(name);
    },
    snapshot: () => new Map([...bones].flatMap(([n, b]) => ["x", "y", "z"].map((a) => [n + "|" + a, b.rotation[a]]))),
  };
}

/** Literal port of Sign-Kit's Convert.js animate() loop, per frame. Returns the pose after every step. */
function referenceEngine(steps, speed, start) {
  const state = new Map(start);
  const get = (b, a) => state.get(b + "|" + a) ?? 0;
  const out = [];
  for (const step of steps) {
    const list = step.map((t) => [t.bone, "rotation", t.axis, t.to, t.dir]);
    let frames = 0;
    while (list.length) {
      for (let i = 0; i < list.length; ) {
        const [bone, , axis, limit, sign] = list[i];
        const k = bone + "|" + axis;
        if (sign === "+" && get(bone, axis) < limit) {
          state.set(k, Math.min(get(bone, axis) + speed, limit));
          i++;
        } else if (sign === "-" && get(bone, axis) > limit) {
          state.set(k, Math.max(get(bone, axis) - speed, limit));
          i++;
        } else list.splice(i, 1);
      }
      if (++frames > 100000) throw new Error("reference loop did not terminate");
    }
    out.push(new Map(state));
  }
  return out;
}

function runToIdle(player, maxSeconds = 600) {
  let t = 0;
  while (player.busy && t < maxSeconds) {
    player.update(1 / 60);
    t += 1 / 60;
  }
  assert.ok(t < maxSeconds, "player never became idle");
  return t;
}

const same = (a, b, eps = 1e-6) => {
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    assert.ok(Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0)) < eps, `${k}: ${a.get(k) ?? 0} vs ${b.get(k) ?? 0}`);
  }
};

test("library has 4 words and 26 letters, every bone name looks like a Mixamo bone", () => {
  assert.equal(Object.keys(library.words).length, 4);
  assert.equal(Object.keys(library.letters).length, 26);
  for (const b of library.bones) assert.match(b, /^mixamorig(Left|Right)?[A-Za-z0-9]+$/);
});

for (const [label, sign] of ALL) {
  test(`same pose as the reference engine after every step: ${label}`, () => {
    const bones = makeBones();
    const player = new SignPlayer(bones.get, library, { speed: 0.1 });
    player.snapToNeutral();
    const start = bones.snapshot();
    const expected = referenceEngine(sign.steps, 0.1, start);

    const got = [];
    player.cb.onItemEnd = () => got.push(bones.snapshot());
    player.enqueue(sign.steps.map((st, i) => ({ name: label + "#" + i, steps: [st] })));
    runToIdle(player);
    assert.equal(got.length, expected.length);
    expected.forEach((e, i) => same(e, got[i]));
  });
}

test("timing: a letter takes (move + hold + move + gap) at the configured speed", () => {
  const bones = makeBones();
  const player = new SignPlayer(bones.get, library, { speed: 0.1, hold: 800, gap: 250 });
  player.snapToNeutral();
  const steps = library.letters.A.steps;
  const dur = (from, step) => {
    let max = 0;
    for (const t of step) {
      const cur = from.get(t.bone + "|" + t.axis) ?? 0;
      const target = t.dir === "+" ? (cur < t.to ? t.to : cur) : cur > t.to ? t.to : cur;
      max = Math.max(max, Math.abs(target - cur));
    }
    return max < 1e-6 ? 0 : Math.max(max / 6, 0.09);
  };
  const exp = referenceEngine(steps, 0.1, bones.snapshot());
  const expected = dur(bones.snapshot(), steps[0]) + 0.8 + dur(exp[0], steps[1]) + 0.25;
  player.enqueue([{ name: "A", steps }]);
  const t = runToIdle(player);
  assert.ok(Math.abs(t - expected) < 0.05, `took ${t.toFixed(3)} s, expected ${expected.toFixed(3)} s`);
});

test("callbacks fire in order, once per item, and onIdle at the end", () => {
  const bones = makeBones();
  const log = [];
  const player = new SignPlayer(bones.get, library, {
    onItemStart: (it, i) => log.push("start " + it.name + " " + i),
    onItemEnd: (it, i) => log.push("end " + it.name + " " + i),
    onIdle: () => log.push("idle"),
  });
  player.enqueue([
    { name: "H", steps: library.letters.H.steps },
    { name: "I", steps: library.letters.I.steps },
  ]);
  runToIdle(player);
  assert.deepEqual(log, ["start H 0", "end H 0", "start I 1", "end I 1", "idle"]);
});

test("speed setting changes how long a step takes", () => {
  const time = (speed) => {
    const bones = makeBones();
    const p = new SignPlayer(bones.get, library, { speed, hold: 0, gap: 0 });
    p.enqueue([{ name: "A", steps: library.letters.A.steps }]);
    return runToIdle(p);
  };
  assert.ok(time(0.4) < time(0.1) * 0.5);
});

test("a bone missing from the avatar is skipped with ONE warning, not a crash", () => {
  const warnings = [];
  const player = new SignPlayer(() => null, library, { onWarn: (m) => warnings.push(m) });
  player.enqueue([{ name: "A", steps: library.letters.A.steps }]);
  runToIdle(player);
  assert.ok(warnings.length > 0);
  assert.equal(new Set(warnings).size, warnings.length);
});

test("interrupt() returns every bone to neutral and drops the queue", () => {
  const bones = makeBones();
  const player = new SignPlayer(bones.get, library, { hold: 400 });
  player.snapToNeutral();
  const neutral = bones.snapshot();
  player.enqueue([
    { name: "Y", steps: library.words.YOU.steps },
    { name: "H", steps: library.words.HOME.steps },
  ]);
  for (let i = 0; i < 20; i++) player.update(1 / 60); // part way through YOU
  assert.notDeepEqual([...bones.snapshot()], [...neutral]);
  player.interrupt();
  runToIdle(player);
  same(neutral, bones.snapshot());
});

test("direction flags: T's thumb never moves in the reference, and does with strictDirection=false", () => {
  const thumb = "mixamorigRightHandThumb2|y";
  const run = (strict) => {
    const bones = makeBones();
    const p = new SignPlayer(bones.get, library, { strictDirection: strict, hold: 0, gap: 0 });
    p.snapToNeutral();
    let atEnd = null;
    p.enqueue([{ name: "T", steps: [library.letters.T.steps[0]] }]);
    runToIdle(p);
    atEnd = bones.snapshot().get(thumb) ?? 0;
    return atEnd;
  };
  assert.equal(run(true), 0);
  assert.ok(run(false) > 1);
});

test("neutral pose = the reference defaultPose", () => {
  const n = neutralStep(library);
  assert.equal(n.length, 5);
  const byBone = Object.fromEntries(n.map((t) => [t.bone + "|" + t.axis, t.to]));
  assert.ok(Math.abs(byBone["mixamorigLeftArm|z"] + Math.PI / 3) < 1e-4);
  assert.ok(Math.abs(byBone["mixamorigRightForeArm|y"] - Math.PI / 1.5) < 1e-4);
  assert.ok(resetStep(library).length >= n.length);
});

// ---------------------------------------------------------------------------------------------- planner
const U = (o) => ({ gloss: "", source: "", ...o });

test("plan: library word is played as a sign", () => {
  const p = planSequence({ signs: [U({ kind: "sign", gloss: "YOU" })] }, library);
  assert.equal(p.chips[0].status, "sign");
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].kind, "word");
});

test("plan: a word without a sign is fingerspelled letter by letter (hyphen dropped)", () => {
  const p = planSequence({ signs: [U({ kind: "sign", gloss: "DRIVING-LICENSE" })] }, library);
  assert.equal(p.chips[0].status, "fingerspelled");
  assert.deepEqual(p.items.map((i) => i.name), [...lettersOf("DRIVINGLICENSE")]);
  assert.equal(p.chips[0].label, "D-R-I-V-I-N-G-L-I-C-E-N-S-E");
});

test("plan: names (kind fingerspell) are fingerspelled", () => {
  const p = planSequence({ signs: [U({ kind: "fingerspell", gloss: "FS:RAVI", letters: ["R", "A", "V", "I"] })] }, library);
  assert.deepEqual(p.items.map((i) => i.name), ["R", "A", "V", "I"]);
  assert.ok(p.items.every((i) => i.chip === 0));
});

test("plan: numbers and missing signs are skipped but still shown as chips", () => {
  const p = planSequence({ signs: [U({ kind: "number", gloss: "3" }), U({ kind: "missing", gloss: "ಏನು" }), U({ kind: "sign", gloss: "YOU" })] }, library);
  assert.deepEqual(p.chips.map((c) => c.status), ["skipped", "skipped", "sign"]);
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].chip, 2);
});

test("plan: empty / missing input is safe", () => {
  assert.deepEqual(planSequence(null, library), { chips: [], items: [] });
  assert.deepEqual(planSequence({ signs: [] }, library), { chips: [], items: [] });
});

test("DEFAULT_SETTINGS (v22: faster than the reference defaults 0.1 / 800 ms, on purpose)", () => {
  assert.equal(DEFAULT_SETTINGS.speed, 0.13);
  assert.equal(DEFAULT_SETTINGS.hold, 450);
});

// ---------------------------------------------------------------------------------------------- pause / sign map
const signMap = JSON.parse(readFileSync(new URL("../public/signs/sign_map.json", import.meta.url)));

test("pause() freezes the avatar, resume() continues to the same end pose", () => {
  const run = (withPause) => {
    const bones = makeBones();
    const p = new SignPlayer(bones.get, library, { hold: 100, gap: 0 });
    p.snapToNeutral();
    p.enqueue([{ name: "YOU", steps: library.words.YOU.steps }]);
    for (let i = 0; i < 15; i++) p.update(1 / 60);
    if (withPause) {
      p.pause();
      const frozen = JSON.stringify([...bones.snapshot()]);
      for (let i = 0; i < 120; i++) p.update(1 / 60);
      assert.equal(JSON.stringify([...bones.snapshot()]), frozen, "pose changed while paused");
      assert.ok(p.busy);
      p.resume();
    }
    runToIdle(p);
    return bones.snapshot();
  };
  same(run(false), run(true));
});

test("interrupt() while paused un-pauses and returns to neutral", () => {
  const bones = makeBones();
  const p = new SignPlayer(bones.get, library, { hold: 100, gap: 0 });
  p.snapToNeutral();
  const neutral = bones.snapshot();
  p.enqueue([{ name: "YOU", steps: library.words.YOU.steps }]);
  for (let i = 0; i < 15; i++) p.update(1 / 60);
  p.pause();
  p.interrupt();
  runToIdle(p);
  same(neutral, bones.snapshot());
});

test("sign_map: every asset points at an animation that really exists; nothing is marked verified", () => {
  for (const [tok, e] of Object.entries(signMap.tokens)) {
    if (e.asset) {
      assert.equal(e.asset.type, "word");
      assert.ok(library.words[e.asset.key], `${tok} -> missing asset ${e.asset.key}`);
    }
    assert.equal(e.verified, false, `${tok} claims verified - only an ISL signer may set that`);
  }
  for (const w of Object.keys(library.words)) assert.ok(signMap.tokens[w]?.asset, `library word ${w} is not in sign_map`);
});

test("plan with sign_map: mapped word plays, unmapped word is fingerspelled and flagged unverified", () => {
  const p = planSequence({ signs: [U({ kind: "sign", gloss: "WHAT" }), U({ kind: "sign", gloss: "YOU" })] }, library, signMap);
  assert.equal(p.chips[0].status, "fingerspelled");
  assert.equal(p.chips[1].status, "sign");
  assert.equal(p.chips[1].verified, false);
});

test("plan with sign_map: an asset pointing at a missing animation is NOT played", () => {
  const bad = { tokens: { YOU: { asset: { type: "word", key: "NOPE" } } } };
  const p = planSequence({ signs: [U({ kind: "sign", gloss: "YOU" })] }, library, bad);
  assert.equal(p.chips[0].status, "fingerspelled");
});

// ---- recorded clips (quaternion keyframes) --------------------------------------------------------------------
import { slerp, sampleClip, eulerToQuat } from "../src/sign/engine.js";
function quatBones() {
  const m = new Map();
  const mk = () => { const q = { x: 0, y: 0, z: 0, w: 1, set(a, b, c, d) { this.x = a; this.y = b; this.z = c; this.w = d; } }; return { rotation: { x: 0, y: 0, z: 0 }, quaternion: q }; };
  return { get: (n) => { if (!m.has(n)) m.set(n, mk()); return m.get(n); } };
}
const S = Math.SQRT1_2;
const clip = { bones: ["mixamorigLeftHand"], t: [0, 1], q: [[0, 0, 0, 1], [0, 0, S, S]] }; // 0 -> 90 deg about z
test("slerp and sampleClip give the halfway rotation", () => {
  const h = slerp([0, 0, 0, 1], [0, 0, S, S], 0.5);
  assert.ok(Math.abs(h[2] - Math.sin(Math.PI / 8)) < 1e-9);
  const mid = sampleClip(clip, 0.5);
  assert.ok(Math.abs(mid[2] - Math.sin(Math.PI / 8)) < 1e-6);
  assert.deepEqual(sampleClip(clip, 5), clip.q[1]);
});
test("eulerToQuat matches a known rotation", () => {
  const q = eulerToQuat(0, 0, Math.PI / 2);
  assert.ok(Math.abs(q[2] - S) < 1e-9 && Math.abs(q[3] - S) < 1e-9);
});
test("a clip plays to its last frame, returns to neutral and reports start/end/idle once", () => {
  const b = quatBones(); const events = [];
  const p = new SignPlayer(b.get, library, { onItemStart: () => events.push("start"), onItemEnd: () => events.push("end"), onIdle: () => events.push("idle") });
  p.enqueue([{ name: "X", label: "X", kind: "clip", clip }]);
  let maxZ = 0;
  for (let i = 0; i < 400; i++) { p.update(0.016); maxZ = Math.max(maxZ, Math.abs(b.get("mixamorigLeftHand").quaternion.z)); }
  assert.ok(maxZ > 0.69, "reached the last keyframe (z = sin 45deg)");
  const q = b.get("mixamorigLeftHand").quaternion;
  assert.ok(Math.abs(q.w - 1) < 1e-3 && Math.abs(q.z) < 1e-3, "back at neutral");
  assert.deepEqual(events, ["start", "end", "idle"]);
});
test("pause freezes a clip and Stop returns the clip's bones to neutral", () => {
  const b = quatBones(); const p = new SignPlayer(b.get, library, {});
  p.enqueue([{ name: "X", label: "X", kind: "clip", clip }]);
  for (let i = 0; i < 50; i++) p.update(0.016);
  p.pause(); const z0 = b.get("mixamorigLeftHand").quaternion.z;
  for (let i = 0; i < 50; i++) p.update(0.016);
  assert.equal(b.get("mixamorigLeftHand").quaternion.z, z0);
  p.interrupt();
  for (let i = 0; i < 200; i++) p.update(0.016);
  const q = b.get("mixamorigLeftHand").quaternion;
  assert.ok(Math.abs(q.z) < 1e-3 && Math.abs(q.w - 1) < 1e-3);
  assert.equal(p.busy, false);
});
test("a clip whose bone is missing from the avatar warns once instead of crashing", () => {
  const warns = []; const p = new SignPlayer(() => null, library, { onWarn: (m) => warns.push(m) });
  p.enqueue([{ name: "X", label: "X", kind: "clip", clip }]);
  for (let i = 0; i < 300; i++) p.update(0.016);
  assert.equal(warns.length, 1);
});

test("two clips in a row flow together: the bone does not return to neutral between them", () => {
  const b = quatBones(); const p = new SignPlayer(b.get, library, {});
  const c2 = { bones: ["mixamorigLeftHand"], t: [0, 1], q: [[0, 0, S, S], [0, 0, S, S]] }; // holds 90 deg about z
  p.enqueue([{ name: "A", label: "A", kind: "clip", clip: c2 }, { name: "B", label: "B", kind: "clip", clip: c2 }]);
  const zs = [];
  for (let i = 0; i < 700; i++) { p.update(0.016); zs.push(b.get("mixamorigLeftHand").quaternion.z); if (!p.busy) break; }
  const first = zs.findIndex((z) => z > 0.69), last = zs.length - 1 - [...zs].reverse().findIndex((z) => z > 0.69);
  const dip = Math.min(...zs.slice(first, last)); // lowest value between the first arrival and the last frame at the pose
  assert.ok(dip > 0.69, "stayed in the pose between the two signs, dip=" + dip);
  assert.ok(Math.abs(b.get("mixamorigLeftHand").quaternion.z) < 1e-3, "neutral at the very end");
});

// ---- a letter comes out the same no matter what was signed before it ---------------------------------------------
test("each letter reaches the same pose whatever letter came before (no leftovers, no backwards arms)", () => {
  const poseAt = (word) => {   // the pose the last letter has when its first step is finished (real three.js bones)
    const objs = new Map();
    const get = (n) => { if (!objs.has(n)) objs.set(n, new THREE.Object3D()); return objs.get(n); };
    const p = new SignPlayer(get, library, { hold: 500, gap: 0 });
    p.snapToNeutral();
    const last = word[word.length - 1];
    p.enqueue(word.split("").map((l) => ({ kind: "letter", name: l, label: l, steps: library.letters[l].steps })));
    for (let i = 0; i < 40000; i++) {
      p.update(0.016);
      if (p.phase === "holding" && p.cur && p.cur.item.name === last && p.cur.index === word.length - 1 && p.cur.stepIndex === 0) {
        return new Map(library.letters[last].steps.flat().concat(library.meta.default_pose).map((t) => [t.bone, get(t.bone).quaternion.toArray()]));
      }
    }
    throw new Error("never reached the pose of " + word);
  };
  const same = (a, b) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) > 0.99999;
  for (const [prev, L] of [["S", "P"], ["T", "A"], ["O", "R"], ["R", "T"], ["P", "P"]]) {
    const alone = poseAt(L), after = poseAt(prev + L);
    for (const [bone, q] of alone) assert.ok(same(q, after.get(bone)), `${prev}${L}: ${bone} differs from the letter shown alone`);
  }
});

// ---- idle arm during fingerspelling (WHAT then V-I-S-H-U: hands drifted apart) ----
test("a one-handed letter (V) puts the idle left arm in the spelling position instead of leaving it at the side", () => {
  const out = new Map(completeStep(library.letters.V.steps[0], library, {}, true).map((t) => [t.bone + "|" + t.axis, t.to]));
  const plain = new Map(completeStep(library.letters.V.steps[0], library, {}, false).map((t) => [t.bone + "|" + t.axis, t.to]));
  const st = spellStance(library);
  assert.ok(st.length >= 3 && st.every((t) => /Arm$/.test(t.bone)));
  for (const t of st.filter((x) => x.bone.startsWith("mixamorigLeft"))) assert.equal(out.get(t.bone + "|" + t.axis), t.to);
  assert.notDeepEqual([...out], [...plain]);
});
test("the spelling position never changes a letter that already sets an arm bone, nor the fingers", () => {
  for (const L of Object.keys(library.letters)) {
    const step = library.letters[L].steps[0];
    const a = new Map(completeStep(step, library, {}, true).map((t) => [t.bone + "|" + t.axis, t.to]));
    const b = new Map(completeStep(step, library, {}, false).map((t) => [t.bone + "|" + t.axis, t.to]));
    const used = new Set(step.map((t) => t.bone));
    for (const [k, v] of b) {
      const bone = k.split("|")[0];
      if (used.has(bone) || !/Arm$/.test(bone)) assert.equal(a.get(k), v, `${L} ${k}`);
    }
  }
});
test("words from the library are not given the spelling position", () => {
  const w = Object.keys(library.words)[0];
  const p = new SignPlayer(() => null, library, {});
  p.enqueue([{ name: w, kind: "word", steps: library.words[w].steps }]); p._startNext();
  const got = new Map(p.cur.item.steps[0].map((t) => [t.bone + "|" + t.axis, t.to]));
  const want = new Map(completeStep(library.words[w].steps[0], library, {}, false).map((t) => [t.bone + "|" + t.axis, t.to]));
  assert.deepEqual([...got], [...want]);
});
