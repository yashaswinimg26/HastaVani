import test from "node:test";
import assert from "node:assert/strict";
import * as store from "../src/app/store.js";
import { PHRASES, DOMAINS, allPhrases } from "../src/app/phrases.js";
import { assessLighting, readiness } from "../src/sign2speech/camera_assist.js";
import * as cor from "../src/sign2speech/corrections.js";

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test("history: add, newest first, delete, JSON/CSV, bad direction rejected, storage round trip", () => {
  const st = mem(); let l = [];
  l = store.addEntry(l, { direction: "speech2isl", english: "Where is the counter?", signs: ["WHERE", "COUNTER"] }, 1000);
  l = store.addEntry(l, { direction: "isl2speech", kannada: "ನಮಸ್ಕಾರ", english: "Hello", signs: ["HELLO"] }, 2000);
  assert.equal(l[0].direction, "isl2speech"); assert.equal(l.length, 2);
  store.saveEntries(l, st); assert.deepEqual(store.loadEntries(st).map((e) => e.id), l.map((e) => e.id));
  assert.equal(store.removeEntry(l, l[0].id).length, 1);
  assert.throws(() => store.addEntry([], { direction: "nope" }));
  assert.match(store.toCSV(l), /ನಮಸ್ಕಾರ/); assert.equal(JSON.parse(store.toJSONText(l)).entries.length, 2);
  st.setItem(store.HISTORY_KEY, "{not json"); assert.deepEqual(store.loadEntries(st), []);   // corrupt storage never crashes
});
test("consent: history on by default, corrections sharing OFF by default, changes persist", () => {
  const st = mem(); assert.deepEqual(store.loadConsent(st), { storeHistory: true, shareCorrections: false });
  store.saveConsent({ storeHistory: false }, st); assert.equal(store.loadConsent(st).storeHistory, false);
  assert.equal(store.loadConsent(st).shareCorrections, false);
});
test("public-service phrases: all domains present, include the requested examples, no empty text", () => {
  for (const d of DOMAINS) assert.ok(PHRASES[d].length >= 3, d);
  for (const p of ["Where is the counter?", "I need help.", "I want to apply.", "Where can I get a passport?", "Please help me.", "What is the procedure?", "I need an appointment."])
    assert.ok(allPhrases().includes(p), p);
  assert.ok(allPhrases().every((p) => p.trim().length > 0));
});
test("lighting: dark, bright, backlit, fine, and empty input", () => {
  const W = 8, H = 6, fill = (f) => Float32Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)));
  assert.equal(assessLighting(fill(() => 0.05), W, H).issue, "dark");
  assert.equal(assessLighting(fill(() => 0.95), W, H).issue, "bright");
  assert.equal(assessLighting(fill((x, y) => (x >= 2 && x < 6 && y >= 2 && y < 4 ? 0.2 : 0.7)), W, H).issue, "backlit");
  assert.equal(assessLighting(fill(() => 0.5), W, H).issue, null);
  assert.equal(assessLighting(null, 0, 0).issue, null);
});
test("readiness: one clear message in priority order", () => {
  assert.equal(readiness({ camera: "off" }).key, "ca.off");
  assert.equal(readiness({ camera: "error" }).key, "ca.err");
  assert.equal(readiness({ camera: "on", handsSeen: 1, lightIssue: "dark" }).key, "ca.light.dark");
  assert.equal(readiness({ camera: "on", handsSeen: 0 }).key, "ca.nohand");
  assert.equal(readiness({ camera: "on", handsSeen: 1, handIssue: "small" }).key, "ca.small");
  assert.deepEqual(readiness({ camera: "on", handsSeen: 1 }), { ready: true, key: "ca.ready" });
});
test("corrections: nothing is recorded without consent; records are unverified; import is validated", () => {
  assert.equal(cor.makeCorrection({ predicted: "water", corrected: "help", consent: false }), null);
  assert.equal(cor.makeCorrection({ predicted: "water", corrected: "water", consent: true }), null);
  const r = cor.makeCorrection({ predicted: "water", corrected: "help", confidence: 0.61234, modelVersion: "gru-1", consent: true }, 5);
  assert.equal(r.verified, false); assert.equal(r.confidence, 0.612); assert.equal(r.modelVersion, "gru-1");
  const st = mem(); cor.saveCorrections([r], st); assert.equal(cor.loadCorrections(st).length, 1);
  const back = cor.parseCorrections(cor.toJSONText([r])); assert.equal(back.length, 1); assert.equal(back[0].verified, false);
  assert.equal(cor.parseCorrections(JSON.stringify([{ predicted: "a", corrected: "a" }, { x: 1 }, { predicted: "a", corrected: "b", verified: true }]))[0].verified, false);
  assert.throws(() => cor.parseCorrections('{"nope":1}'));
});
