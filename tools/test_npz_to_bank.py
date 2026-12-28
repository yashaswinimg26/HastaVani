"""Checks npz_to_bank.py against the app's JavaScript feature code, and that the output loads as a recogniser.  python tools/test_npz_to_bank.py"""
import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import npz_to_bank as nb

ROOT = Path(__file__).resolve().parent.parent
rng = np.random.default_rng(0)

def fake_raw(n=30, both=True):
    raw = np.zeros((n, 126), np.float32)
    for i in range(n):
        for s in ([0, 1] if both else [1]):
            base = rng.random(3) * 0.5 + 0.2
            pts = base + rng.normal(0, 0.05, (21, 3)) + np.arange(21)[:, None] * 0.01
            raw[i, s * 63:(s + 1) * 63] = pts.reshape(-1)
    raw[3] = 0  # a frame with no hands
    return raw

raws = [fake_raw(30, True), fake_raw(30, False)]
tmp = Path(tempfile.mkdtemp())
(tmp / "in.json").write_text(json.dumps([r.tolist() for r in raws]))
py = []
for r in raws:
    tr = nb.SlotTracker(12); py.append([None if (f := nb.frame_features(x, tr)) is None else f.tolist() for x in r])

js = r'''
import fs from "fs";
import { frameFeatures, SlotTracker } from "%s/frontend/src/sign2speech/features.js";
const raws = JSON.parse(fs.readFileSync(process.argv[2]));
const out = raws.map(r => { const sl = new SlotTracker(12); return r.map(f => { const hands = [];
  for (const s of [0,1]) { const p = f.slice(s*63,(s+1)*63); if (p.some(v => v !== 0)) {
    const lm = []; for (let i=0;i<21;i++) lm.push({x:p[i*3],y:p[i*3+1],z:p[i*3+2]});
    hands.push({landmarks: lm, label: s ? "Right" : "Left"}); } }
  const g = frameFeatures(hands, sl); return g ? Array.from(g) : null; }); });
console.log(JSON.stringify(out));
''' % ROOT
(tmp / "p.mjs").write_text(js)
res = subprocess.run(["node", str(tmp / "p.mjs"), str(tmp / "in.json")], capture_output=True, text=True, check=True)
jsout = json.loads(res.stdout)
worst = 0.0
for a_seq, b_seq in zip(py, jsout):
    for a, b in zip(a_seq, b_seq):
        assert (a is None) == (b is None), "no-hand frame handling differs"
        if a is not None:
            worst = max(worst, float(np.max(np.abs(np.array(a) - np.array(b)))))
assert worst < 1e-3, f"python and js features differ by {worst}"
print(f"feature parity python vs javascript: max diff {worst:.2e}")

# whole pipeline: npz -> bank.json -> loadable few-shot file with the right shape
X = np.stack([fake_raw() for _ in range(6)]); y = np.array([0, 0, 0, 1, 1, 1])
np.savez_compressed(tmp / "d.npz", X=X, y=y, labels=np.array(["Hello", "Thank You"]), src=np.array(["a"] * 6))
subprocess.run([sys.executable, str(Path(nb.__file__)), str(tmp / "d.npz"), "--out", str(tmp / "bank.json"), "--per-class", "2"], check=True)
b = json.loads((tmp / "bank.json").read_text())
assert b["format"] == "isl-bridge-fewshot-v1" and b["frames"] == 16
assert set(b["signs"]) == {"hello", "thank you"} and all(len(v) == 2 for v in b["signs"].values())
assert len(b["signs"]["hello"][0]) == 16 and len(b["signs"]["hello"][0][0]) == 128
print("bank format ok")
