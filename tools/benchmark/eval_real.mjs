#!/usr/bin/env node
/**
 * eval_real.mjs - judge YOUR real-webcam test recordings offline, and compare the v19 / v20 / v21 recogniser settings on exactly the same recordings.
 *
 *   node tools/benchmark/eval_real.mjs --model my-signs.json --tests test-recordings.json [--out report.json] [--csv results.csv]
 *
 *   my-signs.json         = "Export" from the sign page (your taught examples; old v19/v20 files are migrated automatically)
 *   test-recordings.json  = "Export recordings" from the Test Lab (signs you made AFTER teaching, each labelled with what you meant)
 * Nothing is invented: every number comes from those two files.  With only a handful of recordings the percentages are rough - the report prints the counts.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, v) => (x.startsWith("--") ? [...a, [x.slice(2), v[i + 1]]] : a), []));
if (!args.model || !args.tests) { console.error("usage: node eval_real.mjs --model my-signs.json --tests test-recordings.json [--out r.json] [--csv r.csv]"); process.exit(1); }
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../frontend/src/sign2speech/");
const { SignRecognizer, REC_PRESETS } = await import(pathToFileURL(src + "recognizer.js").href);
const TL = await import(pathToFileURL(src + "testlab.js").href);
const model = JSON.parse(fs.readFileSync(args.model, "utf8")), tests = TL.fromJSON(JSON.parse(fs.readFileSync(args.tests, "utf8")));
const pc = (v) => (v == null ? "–" : (100 * v).toFixed(1) + "%");
const out = { taughtSigns: 0, tests: tests.length, presets: {} };
console.log(`tests: ${tests.length}`);
for (const name of Object.keys(REC_PRESETS)) {
  const rec = SignRecognizer.fromJSON(model); rec.setOptions(name); out.taughtSigns = rec.labels().length;
  const res = TL.run(rec, tests), m = TL.metrics(res);
  out.presets[name] = { ...m, perSign: undefined };
  console.log(`${name}: correct ${m.correct}  wrong ${m.wrong}  rejected ${m.rejected}  accuracy ${pc(m.accuracy)}  precision ${pc(m.precision)}  coverage ${pc(m.coverage)}  nearest-correct ${pc(m.top1IgnoringThresholds)}  false-accept ${pc(m.falseAcceptRate)}  recognition ${m.recognitionMsMean?.toFixed(1)} ms`);
  if (name === "v21") {
    out.perSign = m.perSign; out.sweep = TL.sweep(rec, tests); out.suggest = TL.suggest(out.sweep, m.taughtTests);
    console.log("\nper sign (v21):"); for (const [k, p] of Object.entries(m.perSign)) console.log(`  ${k.padEnd(14)} ${p.correct}/${p.n} correct, ${p.wrong} wrong, ${p.rejected} rejected  ${Object.entries(p.confusedWith).map(([a, n]) => a + "×" + n).join(" ")}`);
    console.log("\nsuggested settings (<=5% wrong):", JSON.stringify(out.suggest));
    if (args.csv) fs.writeFileSync(args.csv, TL.toCSV(res));
  }
}
if (args.out) fs.writeFileSync(args.out, JSON.stringify(out, null, 1));
