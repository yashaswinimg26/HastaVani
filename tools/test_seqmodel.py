"""SYNTHETIC end-to-end check of train_sequence.py (simulated hands, simulated signers; NOT real accuracy).
Proves: signer-independent split, BiLSTM + Transformer train, unknown words are rejected, DTW baseline is compared on the same clips,
the exported BiLSTM json is complete, and shuffled labels score near chance (so the evaluation cannot be fooled).   python tools/test_seqmodel.py"""
import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np

T = Path(__file__).parent
rng = np.random.default_rng(5)
C, SIGNERS, REPS = 12, 6, 3

def clip(c, signer):
    curl = [((c * 7 + f * 3) % 5) / 4 for f in range(5)]
    raw = np.zeros((30, 126), np.float32)
    ox, oy = 0.5 + 0.04 * (signer - 2.5) + rng.normal(0, 0.02), 0.5 + rng.normal(0, 0.03)
    size = 0.08 + 0.01 * (signer % 3)
    for i in range(30):
        t = i / 29
        wx = ox + 0.15 * np.cos(2 * np.pi * (1 + c % 3) * t + c); wy = oy + 0.12 * np.sin(2 * np.pi * (1 + (c >> 1) % 3) * t)
        pts = [[wx, wy, 0]]
        for f in range(5):
            for j in range(1, 5):
                a = (f - 2) * 0.35; L = size * (0.5 + 0.35 * j * (1 - curl[f]))
                pts.append([wx + np.sin(a) * L * 0.6, wy - np.cos(a) * L, curl[f] * j * 0.001])
        raw[i, :63] = (np.array(pts) + rng.normal(0, 0.004 + 0.001 * signer, (21, 3))).reshape(-1)
        if c % 2:                                                    # odd words use the second hand too
            raw[i, 63:] = (np.array(pts) + [-0.25, 0.05, 0] + rng.normal(0, 0.004, (21, 3))).reshape(-1)
    return raw

def make(path, shuffle=False):
    X, y, src = [], [], []
    for c in range(C):
        for s in range(SIGNERS):
            for k in range(REPS):
                X.append(clip(c, s)); y.append(c); src.append(f"P{s}_w{c}_{k}.mp4")
    if shuffle:
        y = list(rng.permutation(y))
    np.savez_compressed(path, X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array([f"word{c}" for c in range(C)]), src=np.array(src))

tmp = Path(tempfile.mkdtemp())
make(tmp / "good.npz"); make(tmp / "shuf.npz", True)

def run(npz, out, extra=()):
    r = subprocess.run([sys.executable, str(T / "train_sequence.py"), str(npz), "--out", str(out), "--epochs", "30", "--patience", "8", "--signer-regex", r"^(P\d+)_", *extra],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stdout[-1500:] + r.stderr[-1500:]
    return json.loads((out / "results.json").read_text())

g = run(tmp / "good.npz", tmp / "og", ["--unknown-classes", "3"])
assert g["split"]["mode"] == "signer" and not set(g["split"]["test_signers"]) & set(g["split"]["val_signers"]), g["split"]
E = g["engines"]
for name in ("bilstm", "mopgru", "transformer", "dtw_knn"):
    print(f"{name:12s} top1 {E[name]['top1']:.2f} macroF1 {E[name]['macro_f1']:.2f} confidently-wrong {E[name]['confidently_wrong']:.2f} unknown-rejected {E[name]['unknown_rejection']}")
assert E["mopgru"]["top1"] >= 0.7 and (tmp / "og" / "seqmodel_mopgru.json").exists()
assert E["bilstm"]["top1"] >= 0.8 and E["transformer"]["top1"] >= 0.7 and E["dtw_knn"]["top1"] >= 0.7, E
assert E["bilstm"]["unknown_rejection"] is not None and E["bilstm"]["threshold_calibrated_on_unknown_words"] is True
m = json.loads((tmp / "og" / "seqmodel.json").read_text())
assert m["format"] == "isl-bridge-seqmodel-v1" and m["input_dim"] == 162 and len(m["labels"]) == C - 3 and len(m["lstm"]) == 2 and len(m["mean"]) == 162
assert (tmp / "og" / "report.md").exists() and (tmp / "og" / "confusion_bilstm.csv").exists() and (tmp / "og" / "transformer.pt").exists()
s = run(tmp / "shuf.npz", tmp / "os")
print(f"shuffled-label control: bilstm top1 {s['engines']['bilstm']['top1']:.2f} (chance {1 / C:.2f})")
assert s["engines"]["bilstm"]["top1"] <= 0.35, "shuffled labels must score near chance"
print("train_sequence pipeline ok; model saved to", tmp / "og" / "seqmodel.json")
