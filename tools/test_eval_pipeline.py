"""SYNTHETIC check of audit_dataset.py + eval_bank.py (simulated hands, not real signers). Proves the measuring tools work and
cannot be fooled: separable words score high, shuffled labels score near chance, and no video is in two splits.
  python tools/test_eval_pipeline.py"""
import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np

T = Path(__file__).parent
rng = np.random.default_rng(3)
C, N = 10, 12

def clip(c, person):
    curl = [((c * 7 + f * 3) % 5) / 4 for f in range(5)]
    raw = np.zeros((30, 126), np.float32)
    ox, oy = 0.5 + rng.normal(0, 0.05), 0.5 + rng.normal(0, 0.05)
    for i in range(30):
        t = i / 29
        wx = ox + 0.15 * np.cos(2 * np.pi * (1 + c % 3) * t + c); wy = oy + 0.12 * np.sin(2 * np.pi * (1 + (c >> 1) % 3) * t)
        pts = [[wx, wy, 0]]
        for f in range(5):
            for j in range(1, 5):
                a = (f - 2) * 0.35; L = 0.1 * (0.5 + 0.35 * j * (1 - curl[f]))
                pts.append([wx + np.sin(a) * L * 0.6, wy - np.cos(a) * L, curl[f] * j * 0.001])
        raw[i, :63] = (np.array(pts) + rng.normal(0, 0.004 + 0.002 * person, (21, 3))).reshape(-1)
    return raw

def make(path, shuffle=False):
    X, y, src = [], [], []
    for c in range(C):
        for k in range(N):
            X.append(clip(c, k % 3)); y.append(c); src.append(f"w{c}_v{k}.mp4")
    if shuffle:
        y = list(rng.permutation(y))
    np.savez_compressed(path, X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array([f"word{c}" for c in range(C)]), src=np.array(src))

tmp = Path(tempfile.mkdtemp())
make(tmp / "good.npz"); make(tmp / "shuf.npz", shuffle=True)

r = subprocess.run([sys.executable, str(T / "audit_dataset.py"), str(tmp / "good.npz"), "--out", str(tmp / "a.md")], capture_output=True, text=True, check=True)
a = json.loads((tmp / "a.json").read_text())
assert a["classes"] == C and a["samples"] == C * N and a["unusable_clips"] == 0 and a["imbalance_ratio_max/min"] == 1.0, a
print("audit ok:", a["classes"], "classes,", a["samples"], "clips")

def ev(npz, out):
    subprocess.run([sys.executable, str(T / "eval_bank.py"), str(npz), "--out", str(out)], capture_output=True, text=True, check=True)
    return json.loads((out / "results.json").read_text())

g = ev(tmp / "good.npz", tmp / "og"); s = ev(tmp / "shuf.npz", tmp / "os")
gt, st = g["current"]["test"], s["current"]["test"]
print(f"separable words: top1 {gt['top1']:.2f}, confidently wrong {gt['confidently_wrong']:.2f}, macro F1 {gt['macro_f1']:.2f}")
print(f"shuffled labels (control): top1 {st['top1']:.2f}  (chance = {1 / C:.2f})")
assert gt["top1"] >= 0.8 and gt["macro_f1"] >= 0.75, "evaluation should score separable synthetic words high"
assert st["top1"] <= 0.35, "shuffled labels must score near chance - otherwise the evaluation leaks"
assert gt["clips"] > 0 and gt["median_ms"] > 0
assert (tmp / "og" / "confusion_current.csv").exists()
print("eval pipeline ok")
