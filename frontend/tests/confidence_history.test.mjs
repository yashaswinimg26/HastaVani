import test from "node:test";
import assert from "node:assert/strict";
import { confidenceState } from "../src/sign2speech/confidence.js";
import { addEntry, toCSV, toJSONText, loadHistory, saveHistory, HISTORY_MAX } from "../src/sign2speech/history.js";

test("confidence states follow the 85% / 70% levels and a rejected result is never 'confirmed'", () => {
  assert.deepEqual(confidenceState({ accepted: true, confidence: 0.93 }), { percent: 93, state: "confirmed" });
  assert.equal(confidenceState({ accepted: true, confidence: 0.78 }).state, "tentative");
  assert.equal(confidenceState({ accepted: true, confidence: 0.4 }).state, "unclear");
  assert.equal(confidenceState({ accepted: false, confidence: 0.99 }).state, "tentative");
  assert.equal(confidenceState({ accepted: false, confidence: 0.3 }).state, "unclear");
  assert.deepEqual(confidenceState(null), { percent: null, state: "none" });
  assert.equal(confidenceState({ accepted: true, confidence: 7 }).percent, 100);
});

test("history: newest first, repeat of the same signs replaces, capped, exports keep Kannada", () => {
  let h = [];
  h = addEntry(h, { tokens: ["your", "name", "what"], english: "What is your name?", kannada: "ನಿಮ್ಮ ಹೆಸರೇನು?", minConfidence: 0.9, avgConfidence: 0.95 }, 1);
  h = addEntry(h, { tokens: ["hello"], english: 'Say "hi"', kannada: "ನಮಸ್ಕಾರ" }, 2);
  h = addEntry(h, { tokens: ["hello"], english: "Hello.", kannada: "ನಮಸ್ಕಾರ" }, 3);
  assert.equal(h.length, 2); assert.equal(h[0].english, "Hello."); assert.equal(h[1].tokens.length, 3);
  for (let i = 0; i < HISTORY_MAX + 10; i++) h = addEntry(h, { tokens: ["w" + i], english: "e", kannada: "k" }, 10 + i);
  assert.equal(h.length, HISTORY_MAX);
  const csv = toCSV(h.slice(0, 2)); assert.ok(csv.startsWith("﻿")); assert.ok(csv.split("\r\n").length === 3);
  const j = JSON.parse(toJSONText(h.slice(0, 1))); assert.equal(j.format, "isl-bridge-history-v1"); assert.equal(j.entries.length, 1);
  assert.ok(toCSV([{ at: 1, tokens: ["a"], english: 'He said "x"', kannada: "ನ" }]).includes('"He said ""x"""'));
});

test("history storage round trip and a broken/blocked storage never throws", () => {
  const mem = new Map(); const st = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveHistory([{ id: "1", at: 1, tokens: ["a"], english: "A", kannada: "ಎ" }], st);
  assert.equal(loadHistory(st)[0].kannada, "ಎ");
  mem.set("isl-bridge-history-v1", "{not json"); assert.deepEqual(loadHistory(st), []);
  assert.deepEqual(loadHistory({ getItem() { throw new Error("blocked"); } }), []);
  saveHistory([], { setItem() { throw new Error("full"); } });
});
