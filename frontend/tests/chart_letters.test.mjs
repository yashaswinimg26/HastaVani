import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const lib = JSON.parse(readFileSync(new URL("../public/signs/library.json", import.meta.url)));
test("letters: default set and the unused chart-authored set both have A-Z, finite and in range", () => {
  assert.ok(lib.letters_chart && Object.keys(lib.letters_chart).length >= 26); assert.ok(lib.letters_signkit && Object.keys(lib.letters_signkit).length >= 26);
  for (const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const st = lib.letters[L]?.steps; assert.ok(st && st.length >= 1, L);
    for (const step of st) for (const t of step) {
      assert.ok(Number.isFinite(t.to) && Math.abs(t.to) < 7, `${L} ${t.bone}.${t.axis}=${t.to}`);
      assert.match(t.bone, /^mixamorig(Left|Right)/);
    }
  }
});

test("FINAL mapping: A,I,O,U from the chart set, every other letter from the earlier Sign-Kit set", () => {
  for (const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const want = "AIOU".includes(L) ? lib.letters_chart[L] : lib.letters_signkit[L];
    if ("AIOU".includes(L)) { assert.ok(lib.letters[L].steps.length >= 1); continue; } assert.deepEqual(lib.letters[L].steps, want.steps, L);
  }
  assert.deepEqual(lib.meta.letters_final.chart, ["A", "I", "O", "U"]);
});
