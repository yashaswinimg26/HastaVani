"""python tools/test_bank_provenance.py - label map, duplicate skipping, provenance/licence record in the bank, signer info in the audit (SYNTHETIC clips)"""
import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
T = Path(__file__).parent; rng = np.random.default_rng(2)
def clip(c):
    raw = np.zeros((30, 126), np.float32)
    for i in range(30):
        raw[i, :63] = ((np.array([0.4 + 0.1 * c, 0.5, 0]) + rng.normal(0, 0.01, 3)) + rng.normal(0, 0.02, (21, 3)) + np.arange(21)[:, None] * 0.01 * (1 + c)).reshape(-1)
    return raw
tmp = Path(tempfile.mkdtemp()); X, y, src = [], [], []
for c in range(3):
    for k in range(4):
        X.append(clip(c)); y.append(c); src.append(f"P{k % 3}_{c}_{k}.mp4")
X.append(X[0].copy()); y.append(0); src.append("P0_dup.mp4")
np.savez_compressed(tmp / "set.npz", X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array(["Hello", "Water", "Help"]), src=np.array(src))
(tmp / "map.json").write_text(json.dumps({"hello": "namaste"}))
(tmp / "prov.json").write_text(json.dumps({"set.npz": {"dataset": "Synthetic test set", "licence": "CC0 (test)", "url": "https://example.invalid"}}))
def bank(*extra):
    r = subprocess.run([sys.executable, str(T / "npz_to_bank.py"), str(tmp / "set.npz"), "--out", str(tmp / "b.json"), *extra], capture_output=True, text=True, check=True)
    return json.loads((tmp / "b.json").read_text()), r.stdout
b, out = bank("--label-map", str(tmp / "map.json"), "--provenance", str(tmp / "prov.json"), "--drop-duplicates")
assert "namaste" in b["signs"] and "hello" not in b["signs"] and len(b["signs"]["namaste"]) == 4, {k: len(v) for k, v in b["signs"].items()}
assert b["meta"]["duplicates_skipped"] == 1 and b["meta"]["sources"][0]["licence"] == "CC0 (test)" and b["meta"]["sources"][0]["words"] == 3
assert "WARNING" not in out
b2, out2 = bank()
assert b2["meta"]["sources"][0]["licence"].startswith("UNKNOWN") and "WARNING" in out2 and len(b2["signs"]["hello"]) == 5
subprocess.run([sys.executable, str(T / "audit_dataset.py"), str(tmp / "set.npz"), "--signer-regex", r"^(P\d+)_", "--out", str(tmp / "a.md")], capture_output=True, text=True, check=True)
a = json.loads((tmp / "a.json").read_text())
assert a["signers"]["count"] == 3 and a["signers"]["signer_independent_split_possible"] is True and a["exact_duplicate_clips"] >= 1, a["signers"]
subprocess.run([sys.executable, str(T / "audit_dataset.py"), str(tmp / "set.npz"), "--out", str(tmp / "a2.md")], capture_output=True, text=True, check=True)
assert "NOT possible" in json.loads((tmp / "a2.json").read_text())["signers"]
print("bank provenance / label map / duplicates / audit signers ok")
