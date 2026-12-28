"""
audit_dataset.py - check a landmarks file (.npz from extract_landmarks.py) BEFORE you trust it.  Runs on your computer.

  python tools/audit_dataset.py include_landmarks.npz [more.npz ...] [--out audit_report.md] [--min-per-class 6]
  python tools/audit_dataset.py --videos D:\\datasets\\INCLUDE          (optional: only counts videos per class and tries to open them)

Reports: classes and videos per class, class imbalance, clips with too few hand frames, clips the app cannot use,
duplicate video names, classes too small to evaluate, label spelling clashes, and whether the labels look like
a word list the app can use.  It measures only what is in the file; it cannot tell you if a sign is correct.
"""
import argparse
import collections
import json
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from npz_to_bank import sequence_features  # noqa: E402  (same feature code as the app)


def hand_fraction(x):
    """share of the 30 frames in which at least one hand was found"""
    return float((np.abs(x.astype(np.float32)).sum(1) > 0).mean())


def audit_npz(paths, min_per_class=6, signer_of=None):
    rows = []  # (label, src, hand_frac, usable, dataset)
    for p in paths:
        d = np.load(p, allow_pickle=False)
        labels = [str(x).strip() for x in d["labels"]]
        src = [str(s) for s in d["src"]] if "src" in d.files else [f"{Path(p).name}#{i}" for i in range(len(d["y"]))]
        for x, y, s in zip(d["X"], d["y"], src):
            rows.append((labels[int(y)], s, hand_fraction(x), sequence_features(x.astype(np.float32)) is not None, Path(p).name))
    rep = {"files": [Path(p).name for p in paths], "samples": len(rows)}
    per = collections.defaultdict(list)
    for r in rows:
        per[r[0].lower()].append(r)
    counts = {k: len(v) for k, v in per.items()}
    usable = {k: sum(1 for r in v if r[3]) for k, v in per.items()}
    fr = np.array([r[2] for r in rows]) if rows else np.zeros(0)
    rep["classes"] = len(per)
    rep["unusable_clips"] = sum(1 for r in rows if not r[3])
    rep["low_hand_clips(<50% frames with a hand)"] = int((fr < 0.5).sum())
    rep["mean_hand_frame_share"] = round(float(fr.mean()), 3) if len(fr) else 0
    if counts:
        c = np.array(list(counts.values()))
        rep["videos_per_class"] = {"min": int(c.min()), "median": float(np.median(c)), "max": int(c.max())}
        rep["imbalance_ratio_max/min"] = round(float(c.max() / max(c.min(), 1)), 2)
    rep["classes_below_min_usable(%d)" % min_per_class] = sorted(k for k, v in usable.items() if v < min_per_class)
    names = collections.Counter(r[1] for r in rows)
    rep["duplicate_video_names"] = sorted(n for n, k in names.items() if k > 1)[:20]
    norm = collections.defaultdict(set)
    for k in per:
        norm[re.sub(r"[^a-z]", "", k)].add(k)
    rep["labels_that_collide_after_cleaning"] = [sorted(v) for v in norm.values() if len(v) > 1]
    rep["labels_without_letters"] = sorted(k for k in per if not re.search(r"[a-z]", k))
    rep["worst_classes_by_hand_share"] = sorted(
        ((k, round(float(np.mean([r[2] for r in v])), 2)) for k, v in per.items()), key=lambda t: t[1])[:10]
    datasets = collections.defaultdict(set)
    for r in rows:
        datasets[r[0].lower()].add(r[4])
    rep["words_present_in_more_than_one_file"] = sorted(k for k, v in datasets.items() if len(v) > 1)[:30]
    import dataprep as dp
    items, _ = dp.load_items(paths)
    dup = dp.find_duplicates(items)
    rep["exact_duplicate_clips"] = len(dup["exact_duplicates"]); rep["near_duplicate_clips"] = len(dup["near_duplicates"])
    rep["same_clip_under_different_labels"] = [(a, b, la, lb) for a, b, la, lb in dup["label_conflicts"]][:10]
    if signer_of:
        sg = collections.Counter(signer_of(it["src"]) or "(unknown)" for it in items)
        rep["signers"] = {"count": len([k for k in sg if k != "(unknown)"]), "clips_per_signer": dict(sg.most_common(20)),
                          "signer_independent_split_possible": len([k for k in sg if k != "(unknown)"]) >= 3 and sg.get("(unknown)", 0) < 0.2 * len(items)}
    else:
        rep["signers"] = "not given (--signers file.csv or --signer-regex): a signer-independent evaluation is NOT possible without it"
    rep["_per_class"] = {k: {"videos": counts[k], "usable": usable[k]} for k in sorted(per)}
    return rep


def audit_videos(root):
    import cv2  # only needed in this mode
    ext = (".mp4", ".mov", ".avi", ".mkv", ".webm")
    per, bad = collections.defaultdict(int), []
    for p in Path(root).rglob("*"):
        if p.suffix.lower() in ext:
            cap = cv2.VideoCapture(str(p)); ok, _ = cap.read(); cap.release()
            name = re.sub(r"^\s*\d+\s*[.\-_)]\s*", "", p.parent.name).strip().lower()
            per[name] += 1
            if not ok:
                bad.append(str(p))
    c = np.array(list(per.values())) if per else np.zeros(1)
    return {"classes": len(per), "videos": int(c.sum()), "unreadable_videos": bad[:50], "unreadable_count": len(bad),
            "videos_per_class": {"min": int(c.min()), "median": float(np.median(c)), "max": int(c.max())},
            "_per_class": {k: {"videos": v} for k, v in sorted(per.items())}}


def to_md(rep):
    lines = ["# Dataset audit", ""]
    for k, v in rep.items():
        if k.startswith("_"):
            continue
        lines.append(f"- **{k}**: {v}")
    lines += ["", "## Per class", "", "| class | videos | usable |", "|---|---|---|"]
    for k, v in rep["_per_class"].items():
        lines.append(f"| {k} | {v['videos']} | {v.get('usable', '')} |")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("npz", nargs="*")
    ap.add_argument("--videos")
    ap.add_argument("--out", default="audit_report.md")
    ap.add_argument("--min-per-class", type=int, default=6)
    ap.add_argument("--signers"); ap.add_argument("--signer-regex")
    a = ap.parse_args()
    if not a.npz and not a.videos:
        ap.error("give one or more .npz files, or --videos FOLDER")
    sys.path.insert(0, str(Path(__file__).parent))
    import dataprep as dp
    so = dp.make_signer_of(a.signers, a.signer_regex) if (a.signers or a.signer_regex) else None
    rep = audit_videos(a.videos) if a.videos else audit_npz(a.npz, a.min_per_class, so)
    Path(a.out).write_text(to_md(rep), encoding="utf-8")
    Path(a.out).with_suffix(".json").write_text(json.dumps(rep, indent=1), encoding="utf-8")
    print(to_md(rep).split("## Per class")[0])
    print(f"full report: {a.out}  (paste the part above back to me)")


if __name__ == "__main__":
    main()
