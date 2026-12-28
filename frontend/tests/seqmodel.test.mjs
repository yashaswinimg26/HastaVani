import test from "node:test";
import assert from "node:assert/strict";
import { SeqModel, combine } from "../src/sign2speech/seqmodel.js";
import { seqFeatures, DIM } from "../src/sign2speech/seqfeatures.js";

const mk = (label, conf, accepted = true) => ({ label: accepted ? label : null, best: label, accepted, confidence: conf, suggestions: [{ label, confidence: conf }] });
const dtw = (label, accepted = true) => ({ label: accepted ? label : null, best: label, accepted, distance: 1, threshold: 2, margin: 0.4, confidence: 0.8, suggestions: [{ label, confidence: 0.8 }] });

test("combine: user's own taught word wins; agreement; single acceptance; disagreement is refused unless very sure", () => {
  const user = new Set(["mine"]);
  assert.equal(combine(mk("hello", 0.99), dtw("mine"), user).label, "mine");
  assert.equal(combine(mk("hello", 0.8), dtw("hello"), user).engine, "agree");
  assert.equal(combine(mk("hello", 0.8), dtw("x", false), user).label, "hello");
  assert.equal(combine(mk("hello", 0.5, false), dtw("water"), user).label, "water");
  const dis = combine(mk("hello", 0.8), dtw("water"), user);
  assert.equal(dis.accepted, false); assert.equal(dis.engine, "disagree"); assert.ok(dis.suggestions.length >= 2);
  assert.equal(combine(mk("hello", 0.95), dtw("water"), user).label, "hello");
  const none = combine(mk("hello", 0.3, false), dtw("water", false), user);
  assert.equal(none.accepted, false); assert.ok(none.suggestions.length >= 2);
  assert.equal(combine(null, dtw("a")).label, "a");
});

test("features: missing hands stay zero, velocity points the way the hand moves, 162 numbers per frame", () => {
  const frames = Array.from({ length: 16 }, (_, i) => { const f = new Float32Array(128); for (let k = 0; k < 60; k++) f[k] = (k % 3 === 1 ? -0.5 : 0.1) + 0.01 * k; f[120] = 0.3 + 0.02 * i; f[121] = 0.5; f[126] = 1; return f; });
  const out = seqFeatures(frames);
  assert.equal(out.length, 16); assert.equal(out[0].length, DIM); assert.equal(DIM, 162);
  assert.ok(out[5][128] > 0 && Math.abs(out[5][129]) < 1e-9, "moving right = positive x velocity");
  assert.equal(out[5][130], 0); assert.equal(out[5][131], 0);                    // second hand never present
  for (let k = 0; k < 15; k++) assert.equal(out[5][132 + 15 + k], 0);            // its angles are zero, not invented
  assert.ok(out[5].slice(132, 147).some((v) => v > 0));
});

test("model file checks: wrong format or different feature size is refused", () => {
  assert.throws(() => new SeqModel({ format: "nope" }));
  assert.throws(() => new SeqModel({ format: "isl-bridge-seqmodel-v1", type: "bilstm", input_dim: 10, frames: 16 }));
});
