"""Checks that the browser code (seqfeatures.js + seqmodel.js) gives the SAME numbers as the Python/PyTorch training code.   python tools/test_seqmodel_parity.py"""
import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np, torch
sys.path.insert(0, str(Path(__file__).parent))
import seqmodel as sm
ROOT = Path(__file__).resolve().parent.parent
rng = np.random.default_rng(1); torch.manual_seed(1)
# realistic 16x128 inputs: shapes of a fake hand, one hand missing in some frames
def seq():
    f = np.zeros((16, 128), np.float32)
    for i in range(16):
        for s in range(2):
            if s == 1 and 5 <= i < 9: continue
            f[i, s * 60:(s + 1) * 60] = rng.normal(0, 1, 60) + np.tile([0.1, -0.5, 0.0], 20)
            f[i, 120 + 2 * s:122 + 2 * s] = [0.4 + 0.1 * s + 0.02 * i, 0.5 + 0.01 * i * (1 + s)]
            f[i, 126 + s] = 1
        f[i, 124:126] = rng.normal(0, 0.2, 2)
    return f
N, labels = 5, ["a", "b", "c", "d", "e"]
model = sm.build_models(torch, N, "bilstm", hidden=16).eval()
mean = rng.normal(0, 0.1, sm.DIM); std = rng.uniform(0.2, 1.2, sm.DIM)
seqs = [seq() for _ in range(4)]
feats = [sm.seq_features(s) for s in seqs]
with torch.no_grad():
    probs = [torch.softmax(model(torch.tensor(((f - mean) / std)[None], dtype=torch.float32)), 1)[0].numpy() for f in feats]
tmp = Path(tempfile.mkdtemp())
(tmp / "model.json").write_text(json.dumps(sm.export_bilstm(model, labels, mean, std, 0.5, {})))
(tmp / "in.json").write_text(json.dumps([s.tolist() for s in seqs]))
(tmp / "run.mjs").write_text(f'''
import fs from "fs";
import {{ seqFeatures }} from "{ROOT}/frontend/src/sign2speech/seqfeatures.js";
import {{ SeqModel }} from "{ROOT}/frontend/src/sign2speech/seqmodel.js";
const m = new SeqModel(JSON.parse(fs.readFileSync("{tmp}/model.json")));
const ins = JSON.parse(fs.readFileSync("{tmp}/in.json"));
const out = ins.map((s) => {{ const fr = s.map((r) => Float32Array.from(r)); const f = seqFeatures(fr);
  const xs = f.map((row) => Float64Array.from(row, (v, k) => (v - m.j.mean[k]) / m.j.std[k]));
  return {{ feat: f.map((r) => Array.from(r)), probs: m._forward(xs), pred: m.predict(fr) }}; }});
console.log(JSON.stringify(out));''')
res = json.loads(subprocess.run(["node", str(tmp / "run.mjs")], capture_output=True, text=True, check=True).stdout)
df = max(float(np.abs(np.array(r["feat"]) - f).max()) for r, f in zip(res, feats))
dp = max(float(np.abs(np.array(r["probs"]) - p).max()) for r, p in zip(res, probs))
print(f"feature parity python vs javascript: max diff {df:.2e};  BiLSTM probability parity vs PyTorch: max diff {dp:.2e}")
assert df < 1e-4 and dp < 1e-4
assert all(r["pred"]["best"] == labels[int(np.argmax(p))] for r, p in zip(res, probs))
print("parity ok")

# ---- MOPGRU (GRU variant): same check, with non-trivial batch-norm statistics ----
torch.manual_seed(2)
gm = sm.build_models(torch, N, "mopgru").eval()
for b in gm.bns:                       # give the batch-norm layers realistic, non-default statistics
    b.running_mean.copy_(torch.randn_like(b.running_mean) * 0.3); b.running_var.copy_(torch.rand_like(b.running_var) + 0.5)
    b.weight.data.copy_(torch.rand_like(b.weight) + 0.5); b.bias.data.copy_(torch.randn_like(b.bias) * 0.2)
with torch.no_grad():
    gprobs = [torch.softmax(gm(torch.tensor(((f - mean) / std)[None], dtype=torch.float32)), 1)[0].numpy() for f in feats]
(tmp / "gru.json").write_text(json.dumps(sm.export_mopgru(gm, labels, mean, std, 0.5, {})))
(tmp / "run2.mjs").write_text((tmp / "run.mjs").read_text().replace("model.json", "gru.json"))
res2 = json.loads(subprocess.run(["node", str(tmp / "run2.mjs")], capture_output=True, text=True, check=True).stdout)
dg = max(float(np.abs(np.array(r["probs"]) - p).max()) for r, p in zip(res2, gprobs))
print(f"MOPGRU probability parity vs PyTorch: max diff {dg:.2e}")
assert dg < 1e-4 and all(r["pred"]["best"] == labels[int(np.argmax(p))] for r, p in zip(res2, gprobs))
print("mopgru parity ok")
