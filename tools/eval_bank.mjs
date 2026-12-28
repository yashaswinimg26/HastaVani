// Used by eval_bank.py:  node tools/eval_bank.mjs <split_dir> <variant>   -> JSON on stdout
// Loads train.json as the built-in bank (exactly like the app does with bank.json) and classifies val.json / test.json.
import { readFileSync } from "node:fs";
import { SignRecognizer } from "../frontend/src/sign2speech/recognizer.js";
const [dir, variant = "current"] = process.argv.slice(2);
const VARIANTS = { current: {}, plain: { mirror: false, kBest: 1, absLoc: 1, locGain: 1 } };   // plain = ablation: no mirror/k-best/position-invariance
if (!VARIANTS[variant]) throw new Error("variant must be current or plain");
const rec = new SignRecognizer(VARIANTS[variant]);
const bank = SignRecognizer.fromJSON(JSON.parse(readFileSync(`${dir}/train.json`)), VARIANTS[variant]);
rec.addBank(bank);
const out = [];
for (const split of ["val", "test"]) {
  let samples = [];
  try { samples = JSON.parse(readFileSync(`${dir}/${split}.json`)); } catch { continue; }
  for (const s of samples) {
    const seq = s.seq.map((f) => Float32Array.from(f));
    const t0 = performance.now();
    const p = rec.predict(seq);
    out.push({ split, truth: s.label, best: p.best, accepted: p.accepted, confidence: p.confidence ?? null, margin: p.margin ?? null,
      top3: (p.suggestions || []).map((r) => r.label), ms: performance.now() - t0 });
  }
}
console.log(JSON.stringify({ variant, labels: rec.bankLabels().length, predictions: out }));
