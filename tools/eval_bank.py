"""
eval_bank.py - MEASURE how well the word recogniser works on your own landmarks files. Runs on your computer (needs Node).

  python tools/eval_bank.py include_landmarks.npz [more.npz] --out eval_out [--per-class 8] [--seed 0]

What it does
  1. turns every clip into the app's features (same code as npz_to_bank.py),
  2. splits the clips into TRAIN / VALIDATION / TEST: BY SIGNER when you give --signers / --signer-regex, otherwise by video (see tools/dataprep.py),
  3. builds the bank from TRAIN only, and classifies VAL and TEST clips with the real app recogniser (recognizer.js),
  4. writes eval_out/report.md, results.json, confusion_<variant>.csv.
  It compares two settings on the SAME test clips: "current" (what the app uses) and "plain" (an ablation with mirror matching,
  k-best and position-invariance switched off). "plain" is NOT the old v5 model; it only shows what those features add.

Read the numbers carefully
  * The split is by video, not by signer. If the dataset has no signer ids, the same person can appear in train and test, so the
    numbers can be OPTIMISTIC. Check the dataset's own signer list; the safest test is a new person signing in front of the camera.
  * "correct & accepted" is what a user experiences: the app said a word and it was right. "confidently wrong" is the number to keep low.
"""
import argparse
import collections
import csv
import json
import random
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from npz_to_bank import sequence_features  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def write_split(d, tr, va, te):
    d.mkdir(parents=True, exist_ok=True)
    signs = collections.defaultdict(list)
    for it in tr:
        signs[it["label"]].append(np.round(it["feats"], 4).tolist())
    (d / "train.json").write_text(json.dumps({"format": "isl-bridge-fewshot-v1", "frames": 16, "signs": signs}))
    for name, part in (("val", va), ("test", te)):
        (d / f"{name}.json").write_text(json.dumps([{"label": it["label"], "seq": np.round(it["feats"], 4).tolist()} for it in part]))


def metrics(preds, labels):
    n = len(preds)
    if not n:
        return {}
    top1 = sum(p["best"] == p["truth"] for p in preds) / n
    top3 = sum(p["truth"] in p["top3"] for p in preds) / n
    acc = [p for p in preds if p["accepted"]]
    right = sum(p["best"] == p["truth"] for p in acc)
    per = {}
    for c in labels:
        tp = sum(p["best"] == c and p["truth"] == c for p in preds)
        fp = sum(p["best"] == c and p["truth"] != c for p in preds)
        fn = sum(p["best"] != c and p["truth"] == c for p in preds)
        pr = tp / (tp + fp) if tp + fp else 0.0
        rc = tp / (tp + fn) if tp + fn else 0.0
        per[c] = {"precision": pr, "recall": rc, "f1": 2 * pr * rc / (pr + rc) if pr + rc else 0.0, "support": tp + fn}
    sup = [c for c in labels if per[c]["support"]]
    ms = sorted(p["ms"] for p in preds)
    return {
        "clips": n, "top1": top1, "top3": top3,
        "accepted_share": len(acc) / n, "correct_and_accepted": right / n,
        "accuracy_when_accepted": right / len(acc) if acc else None,
        "confidently_wrong": (len(acc) - right) / n,
        "macro_precision": float(np.mean([per[c]["precision"] for c in sup])),
        "macro_recall": float(np.mean([per[c]["recall"] for c in sup])),
        "macro_f1": float(np.mean([per[c]["f1"] for c in sup])),
        "median_ms": ms[len(ms) // 2], "p95_ms": ms[int(len(ms) * 0.95) - 1 if len(ms) > 1 else 0],
        "_per_class": per,
    }


def confusion(preds, labels, path):
    idx = {c: i for i, c in enumerate(labels)}
    m = np.zeros((len(labels), len(labels)), int)
    for p in preds:
        if p["truth"] in idx and p["best"] in idx:
            m[idx[p["truth"]], idx[p["best"]]] += 1
    with open(path, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh); w.writerow(["true \\ predicted"] + labels)
        for c, row in zip(labels, m):
            w.writerow([c] + row.tolist())
    pairs = [(m[i, j], labels[i], labels[j]) for i in range(len(labels)) for j in range(len(labels)) if i != j and m[i, j]]
    return sorted(pairs, reverse=True)[:10]


def run_node(d, variant):
    r = subprocess.run(["node", str(ROOT / "tools" / "eval_bank.mjs"), str(d), variant], capture_output=True, text=True, cwd=ROOT)
    if r.returncode:
        sys.exit("node failed:\n" + r.stderr)
    return json.loads(r.stdout)


def fmt(x):
    return "-" if x is None else (f"{100 * x:.1f}%" if isinstance(x, float) and x <= 1.0 else f"{x:.1f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("npz", nargs="+")
    ap.add_argument("--out", default="eval_out")
    ap.add_argument("--per-class", type=int, default=8)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--signers", help="CSV src,signer: split BY SIGNER (needed for any signer-independent claim)")
    ap.add_argument("--signer-regex", help="regex whose group 1 is the signer id in the clip name, e.g. '^(P\\d+)_'")
    ap.add_argument("--label-map", help="JSON {\"dataset label\": \"app word\"}")
    ap.add_argument("--drop-duplicates", action="store_true")
    a = ap.parse_args()
    import dataprep as dp
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    items, skipped = dp.load_items(a.npz, dp.load_label_map(a.label_map))
    dup = dp.find_duplicates(items)
    if a.drop_duplicates:
        items, _ = dp.drop_duplicates(items)
    tr, va, te, info = dp.split_items(items, a.seed, dp.make_signer_of(a.signers, a.signer_regex), a.per_class)
    write_split(out, tr, va, te)
    labels = sorted({x["label"] for x in tr})
    dropped = sorted({x["label"] for x in items} - set(labels))
    lines = ["# Recogniser evaluation", "",
             f"- files: {', '.join(Path(p).name for p in a.npz)}", f"- clips used: {len(items)} (unusable skipped: {skipped})",
             f"- words in bank: {len(labels)}; train/val/test clips: {len(tr)}/{len(va)}/{len(te)}; seed {a.seed}",
             f"- split: **{info['mode']}**" + (f" (test signers {info.get('test_signers')})" if info["mode"] == "signer" else ""),
             f"- words with too few clips or not in training (excluded): {len(dropped)} {dropped[:15]}",
             f"- duplicate clips: exact {len(dup['exact_duplicates'])}, near {len(dup['near_duplicates'])}, same clip under two labels {len(dup['label_conflicts'])}"
             + (" (removed)" if a.drop_duplicates else " (kept - they can inflate the numbers)")]
    if info["warning"]:
        lines.append(f"- **WARNING**: {info['warning']}")
    lines.append("")
    results = {}
    for variant in ("current", "plain"):
        res = run_node(out, variant)
        results[variant] = {}
        for sp in ("val", "test"):
            preds = [p for p in res["predictions"] if p["split"] == sp and p["truth"] in set(labels)]
            m = metrics(preds, labels)
            results[variant][sp] = {k: v for k, v in m.items() if k != "_per_class"}
            if sp == "test" and m:
                top = confusion(preds, labels, out / f"confusion_{variant}.csv")
                pc = sorted(m["_per_class"].items(), key=lambda kv: kv[1]["f1"])[:10]
                results[variant]["worst_classes_f1"] = [(k, round(v["f1"], 2), v["support"]) for k, v in pc]
                results[variant]["top_confusions"] = [(int(n), t, p) for n, t, p in top]
                (out / f"per_class_{variant}.json").write_text(json.dumps(m["_per_class"], indent=1))
    keys = ["clips", "top1", "top3", "accepted_share", "correct_and_accepted", "accuracy_when_accepted", "confidently_wrong",
            "macro_precision", "macro_recall", "macro_f1", "median_ms", "p95_ms"]
    for sp in ("val", "test"):
        lines += [f"## {sp.upper()} set (same clips for both settings)", "", "| metric | current | plain (ablation) |", "|---|---|---|"]
        for k in keys:
            lines.append(f"| {k} | {fmt(results['current'][sp].get(k))} | {fmt(results['plain'][sp].get(k))} |")
        lines.append("")
    for v in ("current", "plain"):
        lines += [f"### {v}: weakest words on test (word, F1, test clips)", str(results[v].get("worst_classes_f1")),
                  f"### {v}: most common confusions (count, true, predicted)", str(results[v].get("top_confusions")), ""]
    lines += ["Files: confusion_current.csv / confusion_plain.csv (open in Excel), per_class_*.json (precision/recall/F1 per word).",
              "'Training accuracy' is not reported on purpose: this recogniser stores examples, so on its own examples it is trivially 100%."]
    (out / "report.md").write_text("\n".join(lines), encoding="utf-8")
    (out / "results.json").write_text(json.dumps(results, indent=1))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
