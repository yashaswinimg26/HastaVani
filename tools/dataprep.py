"""
dataprep.py - shared dataset preparation for audit_dataset.py, eval_bank.py and train_sequence.py.

  load_items(npz_paths, label_map=None)  -> items [{label, src, signer?, raw(30x126), feats(16x128)}]   (label map applied, clips with no usable hand skipped)
  find_duplicates(items)                 -> exact and near-duplicate clips (same label) and clips that look identical under DIFFERENT labels
  drop_duplicates(items)                 -> items without exact/near duplicates (first one kept)
  split_items(items, seed, signer_of)    -> train / val / test, BY SIGNER when signers are known (else by video, with a warning)
  balance(items, per_class, seed)        -> at most per_class clips per word (deterministic)

Signers: the .npz 'src' names rarely contain a signer id. Provide one of
  --signers file.csv   (two columns: src,signer)       or      --signer-regex "^(P\\d+)_"   (group 1 of a regex on the src name)
A "signer-independent" claim is only valid when one of these was used.
"""
import csv
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from npz_to_bank import sequence_features  # noqa: E402


def load_label_map(path):
    if not path:
        return {}
    m = json.loads(Path(path).read_text(encoding="utf-8"))
    return {str(k).strip().lower(): str(v).strip().lower() for k, v in m.items()}


def load_signer_map(path):
    out = {}
    with open(path, newline="", encoding="utf-8") as fh:
        for row in csv.reader(fh):
            if len(row) >= 2 and row[0].lower() != "src":
                out[row[0].strip()] = row[1].strip()
    return out


def make_signer_of(signer_csv=None, regex=None):
    """-> function(src) -> signer or None"""
    if signer_csv:
        m = load_signer_map(signer_csv)
        return lambda s: m.get(s) or m.get(Path(s).name) or m.get(s.split(":", 1)[-1])
    if regex:
        rx = re.compile(regex)
        return lambda s: (lambda g: g.group(1) if g else None)(rx.search(s.split(":", 1)[-1]))
    return lambda s: None


def load_items(paths, label_map=None):
    label_map = label_map or {}
    items, skipped = [], 0
    for p in paths:
        d = np.load(p, allow_pickle=False)
        labels = [str(x).strip().lower() for x in d["labels"]]
        src = [str(s) for s in d["src"]] if "src" in d.files else [f"{i}" for i in range(len(d["y"]))]
        for x, y, s in zip(d["X"].astype(np.float32), d["y"], src):
            lab = label_map.get(labels[int(y)], labels[int(y)])
            f = sequence_features(x)
            if not lab or f is None:
                skipped += 1
                continue
            items.append({"label": lab, "src": f"{Path(p).name}:{s}", "raw": x, "feats": f.astype(np.float32)})
    return items, skipped


def find_duplicates(items, near=0.004):
    """exact: identical rounded features; near: mean |difference| < near. Same label = duplicate clip; different label = label conflict."""
    flat = np.stack([it["feats"].reshape(-1) for it in items]) if items else np.zeros((0, 1))
    seen, exact, nearp, conflicts = {}, [], [], []
    for i, it in enumerate(items):
        key = np.round(flat[i], 3).tobytes()
        if key in seen:
            j = seen[key]
            (exact if items[j]["label"] == it["label"] else conflicts).append((items[j]["src"], it["src"], items[j]["label"], it["label"]))
        else:
            seen[key] = i
    for lab in {it["label"] for it in items}:
        idx = [i for i, it in enumerate(items) if it["label"] == lab]
        for a in range(len(idx)):
            for b in range(a + 1, len(idx)):
                d = float(np.abs(flat[idx[a]] - flat[idx[b]]).mean())
                if near > 0 and 0 < d < near:
                    nearp.append((items[idx[a]]["src"], items[idx[b]]["src"], round(d, 5)))
    return {"exact_duplicates": exact, "near_duplicates": nearp, "label_conflicts": conflicts}


def drop_duplicates(items, near=0.004):
    rep = find_duplicates(items, near)
    drop = {b for _, b, *_ in rep["exact_duplicates"]} | {b for _, b, _ in rep["near_duplicates"]}
    return [it for it in items if it["src"] not in drop], rep


def balance(items, per_class, seed=0):
    rng = np.random.default_rng(seed)
    by = defaultdict(list)
    for it in items:
        by[it["label"]].append(it)
    out = []
    for lab in sorted(by):
        arr = by[lab]
        idx = rng.permutation(len(arr))[:per_class] if per_class else range(len(arr))
        out += [arr[i] for i in sorted(idx)]
    return out


def split_items(items, seed=0, signer_of=None, per_class_train=None):
    """-> train, val, test, info.  Signer split when >= 3 signers are known for most clips, else per-word video split."""
    rng = np.random.default_rng(seed)
    signer_of = signer_of or (lambda s: None)
    for it in items:
        it["signer"] = signer_of(it["src"])
    known = [it for it in items if it["signer"]]
    signers = sorted({it["signer"] for it in known})
    info = {"mode": "video", "signers": len(signers), "warning": None}
    if items and len(known) >= 0.8 * len(items) and len(signers) >= 3:
        order = list(rng.permutation(signers))
        n_te = max(1, round(0.2 * len(order))); n_va = max(1, round(0.2 * len(order)))
        te_s, va_s = set(order[:n_te]), set(order[n_te:n_te + n_va])
        tr = [it for it in items if it["signer"] not in te_s | va_s]
        va = [it for it in items if it["signer"] in va_s]
        te = [it for it in items if it["signer"] in te_s]
        info.update(mode="signer", test_signers=sorted(te_s), val_signers=sorted(va_s))
        trl = {it["label"] for it in tr}
        va = [it for it in va if it["label"] in trl]; te = [it for it in te if it["label"] in trl]   # a word never seen in training cannot be a "known" test word
    else:
        info["warning"] = ("signers unknown or fewer than 3: split BY VIDEO. Numbers can be optimistic (the same person may be in train and test). "
                           "Pass --signers file.csv or --signer-regex to split by signer.")
        by = defaultdict(list)
        for it in items:
            by[it["label"]].append(it)
        tr, va, te = [], [], []
        for lab in sorted(by):
            arr = [by[lab][i] for i in rng.permutation(len(by[lab]))]
            n = len(arr)
            if n < 3:
                continue
            n_te = max(1, round(0.2 * n)); n_va = 0 if n == 3 else max(1, round(0.2 * n))
            te += arr[:n_te]; va += arr[n_te:n_te + n_va]; tr += arr[n_te + n_va:]
    if per_class_train:
        tr = balance(tr, per_class_train, seed)
    ids = lambda xs: {x["src"] for x in xs}
    assert not (ids(tr) & ids(va) or ids(tr) & ids(te) or ids(va) & ids(te)), "a clip ended up in two splits"
    if info["mode"] == "signer":
        s = lambda xs: {x["signer"] for x in xs}
        assert not (s(tr) & s(va) or s(tr) & s(te) or s(va) & s(te)), "a signer ended up in two splits"
    return tr, va, te, info
