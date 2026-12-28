import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import en from "../src/app/lang/en.js";
import kn from "../src/app/lang/kn.js";
import { stagesFor } from "../src/app/stages.js";

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const SRC = new URL("../src", import.meta.url).pathname;

test("English and Kannada have exactly the same keys", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(kn).sort());
});
test("no Kannada text is empty and every {placeholder} matches English", () => {
  for (const k of Object.keys(en)) {
    assert.ok(kn[k].trim(), k);
    const ph = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
    assert.equal(ph(kn[k]), ph(en[k]), `placeholders differ in ${k}`);
  }
});
test("every t('key') used in the code exists in the dictionaries", () => {
  const used = new Set();
  for (const f of walk(SRC)) {
    if (!/\.jsx?$/.test(f) || f.includes("/lang/") || f.includes("/tools/")) continue;
    for (const m of fs.readFileSync(f, "utf8").matchAll(/\bt\(\s*["']([a-z0-9_.]+\.[a-z0-9_.]+)["']/gi)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !(k in en));
  assert.deepEqual(missing, []);
});

const st = (o) => Object.fromEntries(stagesFor(o).map((s) => [s.id, s.state]));
test("stages: nothing started", () => assert.ok(Object.values(st({})).every((s) => s === "pending")));
test("stages: recording and transcribing are one active 'heard' step", () => {
  assert.equal(st({ source: "voice", rec: "recording" }).heard, "active");
  assert.equal(st({ source: "voice", rec: "processing" }).heard, "active");
});
test("stages: full voice run", () => assert.deepEqual(Object.values(st({ source: "voice", rec: "done", pipe: "done", hasSigns: true })), ["done", "done", "done"]));
test("stages: voice, translating", () => { const s = st({ source: "voice", rec: "done", pipe: "loading" }); assert.equal(s.heard, "done"); assert.equal(s.translated, "active"); assert.equal(s.ready, "pending"); });
test("stages: typed Kannada skips 'heard'", () => { const s = st({ source: "kannada", pipe: "done", hasSigns: true }); assert.deepEqual([s.heard, s.translated, s.ready], ["skipped", "done", "done"]); });
test("stages: typed English also skips translation", () => { const s = st({ source: "english", pipe: "done", hasSigns: true }); assert.deepEqual([s.heard, s.translated, s.ready], ["skipped", "skipped", "done"]); });
test("stages: done with zero signs is not 'signs ready'", () => assert.equal(st({ source: "kannada", pipe: "done", hasSigns: false }).ready, "pending"));
test("stages: mic error, ASR error and pipeline error", () => {
  assert.equal(st({ rec: "error", recError: "mic" }).heard, "error");
  assert.equal(st({ source: "voice", rec: "error", recError: "asr" }).heard, "error");
  assert.equal(st({ source: "kannada", pipe: "error" }).translated, "error");
  assert.equal(st({ source: "english", pipe: "error" }).ready, "error");
});
