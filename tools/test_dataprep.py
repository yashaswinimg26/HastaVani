"""python tools/test_dataprep.py  - label map, duplicates, balancing, signer-aware splitting (SYNTHETIC clips)."""
import json, sys, tempfile
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import dataprep as dp

rng = np.random.default_rng(0)
def clip(c):
    raw = np.zeros((30, 126), np.float32)
    for i in range(30):
        base = np.array([0.4 + 0.1 * c, 0.5, 0]) + rng.normal(0, 0.01, 3)
        raw[i, :63] = (base + rng.normal(0, 0.02, (21, 3)) + np.arange(21)[:, None] * 0.01 * (1 + c)).reshape(-1)
    return raw
tmp = Path(tempfile.mkdtemp())
X, y, src = [], [], []
for c in range(4):
    for sg in range(5):
        for k in range(2):
            X.append(clip(c)); y.append(c); src.append(f"P{sg}_{['a','b','c','d'][c]}_{k}.mp4")
X.append(X[0].copy()); y.append(0); src.append("P9_dup.mp4")                    # exact duplicate of clip 0
X.append(X[2].copy()); y.append(1); src.append("P9_conflict.mp4")                 # same movement, different label
np.savez_compressed(tmp / "d.npz", X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array(["Hello", "Water", "Help", "Doctor"]), src=np.array(src))
(tmp / "map.json").write_text(json.dumps({"hello": "namaste", "water": "neeru"}))

items, skipped = dp.load_items([tmp / "d.npz"], dp.load_label_map(tmp / "map.json"))
assert {i["label"] for i in items} == {"namaste", "neeru", "help", "doctor"} and skipped == 0
rep = dp.find_duplicates(items)
assert len(rep["exact_duplicates"]) >= 1 and len(rep["label_conflicts"]) >= 1, rep
clean, _ = dp.drop_duplicates(items); assert len(clean) == len(items) - len({b for _, b, *_ in rep["exact_duplicates"]} | {b for _, b, _ in rep["near_duplicates"]})
bal = dp.balance(items, 3); from collections import Counter
assert max(Counter(i["label"] for i in bal).values()) == 3
so = dp.make_signer_of(regex=r"^(P\d+)_")
tr, va, te, info = dp.split_items(clean, 0, so)
assert info["mode"] == "signer" and tr and te and not {i["signer"] for i in tr} & {i["signer"] for i in te}, info
tr2, va2, te2, info2 = dp.split_items(clean, 0, None)
assert info2["mode"] == "video" and info2["warning"] and not {i["src"] for i in tr2} & {i["src"] for i in te2}
(tmp / "s.csv").write_text("src,signer\n" + "\n".join(f"{s},S{int(s[1])%3}" for s in src))
assert dp.make_signer_of(signer_csv=tmp / "s.csv")(f"d.npz:{src[0]}") is not None
print("dataprep ok: signer split", {k: info[k] for k in ("mode", "signers")}, "| video split warns:", bool(info2["warning"]))
