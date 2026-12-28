#!/usr/bin/env python3
"""
include_extract.py  -  MediaPipe feature extraction for the INCLUDE dataset, built to run INSIDE Kaggle.

What it does
  1. Scans the dataset folder and builds a labelled manifest (label from the folder, never from guesses).
  2. Runs MediaPipe Hands + Pose on EVERY frame of every video (several processes, resumable).
  3. Writes  /kaggle/working/INCLUDE_features.npz        (fixed 30-frame sequences + all labels/metadata)
             /kaggle/working/INCLUDE_features_full.npz   (every frame, variable length, for temporal models)
             /kaggle/working/INCLUDE_manifest.csv, INCLUDE_extraction_report.json

Layout it understands (checked against the real listing in your notebook):
    <root>/<Category>_<k>of<n>/<Category>/<NN. Label>/<video>.MOV|.MP4
    <root>/<Category>_<k>of<n>/<Category>/<NN. Label>/Extra|extra/<video>   <- 27 videos; they belong to <Label>
  "NN." is only a running number inside a category, "Ex." is one odd folder name ("Ex. Monsoon").
  The video FILE NAME IS NOT UNIQUE (508 names repeat across labels), so the relative path is the video id.

Usage (Kaggle cell):   !python include_extract.py --root /kaggle/input/datasets/daskoushik/include --out /kaggle/working
  --check-only   only scan + write the manifest + print the structure report (no MediaPipe needed)
  --test         extract 2 videos from each of 6 different labels into INCLUDE_features_TEST.npz and print timing
  --verify FILE  re-open an .npz and check shapes / labels / NaN / compatibility with tools/npz_to_bank.py

Output arrays (INCLUDE_features.npz), N = videos, T = 30
  X           (N,30,126)  float16  2 hands x 21 landmarks x (x,y,z); slot 0 = MediaPipe "Left", slot 1 = "Right";
                          0.0 = hand not detected.  (Same convention as tools/extract_landmarks.py -> works with
                          tools/npz_to_bank.py, dataprep.py, train_sequence.py unchanged.)
  y           (N,)        int32   index into labels
  labels      (C,)        str     clean label names ("loud", "Dog", ...)           [kept in dataset spelling]
  src         (N,)        str     video path relative to the dataset root (unique id)
  pose        (N,30,132)  float16 33 pose landmarks x (x,y,z,visibility); 0.0 = pose not detected
  hand_mask   (N,30,2)    bool    hand seen in that sampled frame (slot 0, slot 1)
  hand_score  (N,30,2)    float16 MediaPipe handedness confidence of that hand
  pose_mask   (N,30)      bool
  frame_idx   (N,30)      int32   index of each sampled frame in the ORIGINAL video   <- temporal information
  timestamps  (N,30)      float32 seconds from the start of the video
  fps, duration, n_frames, width, height   (N,)   per video
  hand_frac, both_hands_frac, pose_frac    (N,)   share of ALL frames with the hand(s)/pose detected
  quality_ok  (N,)        bool    hand_frac >= 0.30  (a flag only - nothing is dropped)
  category, label_folder, part (N,) str ; is_extra (N,) bool ; mvi_number (N,) int32 (-1 if none)
  label_category (C,) str, label_folder_names (C,) str
  meta        0-d str     JSON: versions, parameters, counts, discrepancies, conventions
There is NO signer column: this copy of INCLUDE has no signer information and no Train_Test_Split folder.
"""
import argparse
import collections
import csv
import datetime
import hashlib
import json
import multiprocessing as mp_proc
import os
import re
import sys
import time
from pathlib import Path

import numpy as np

VERSION = "1.0"
T = 30                      # sampled frames per video (same as tools/extract_landmarks.py)
VIDEO_EXT = (".mov", ".mp4", ".avi", ".mkv", ".webm", ".m4v")
HAND_DIM, POSE_DIM = 126, 132
MIN_HAND_FRAC = 0.30
PART_RE = re.compile(r"^(?P<cat>.+)_(?P<k>\d+)of(?P<n>\d+)$")
NUM_PREFIX = re.compile(r"^\s*(?:\d+|Ex)\s*[.\-_)]\s*", re.I)
MVI_RE = re.compile(r"MVI_(\d+)", re.I)


# ----------------------------------------------------------------------------- manifest
def clean_label(folder):
    return NUM_PREFIX.sub("", folder).strip()


def autodetect_root():
    base = Path("/kaggle/input")
    if not base.exists():
        return None
    for d, dirs, _ in os.walk(base):
        if any(PART_RE.match(x) for x in dirs):
            return d
    return None


def build_manifest(root):
    """-> (rows, problems). One row per video. Raises nothing; layout surprises go to `problems`."""
    root = Path(root)
    rows, problems = [], []
    for dp, dirs, files in os.walk(root):
        dirs.sort()
        vids = sorted(f for f in files if f.lower().endswith(VIDEO_EXT))
        if not vids:
            continue
        rel_dir = Path(dp).relative_to(root).parts            # (part, Category, "NN. Label"[, "Extra"])
        is_extra = False
        if len(rel_dir) == 4 and rel_dir[3].lower() == "extra":
            is_extra, rel_dir = True, rel_dir[:3]
        if len(rel_dir) != 3 or not PART_RE.match(rel_dir[0]):
            problems.append(f"unexpected layout, skipped {len(vids)} video(s) in: {'/'.join(Path(dp).relative_to(root).parts)}")
            continue
        part, category, folder = rel_dir
        for f in vids:
            p = Path(dp) / f
            m = MVI_RE.search(f)
            try:
                size = p.stat().st_size
            except OSError:
                size = -1
            rows.append({"src": p.relative_to(root).as_posix(), "category": category, "label_folder": folder,
                         "label": clean_label(folder), "part": part, "is_extra": is_extra,
                         "mvi_number": int(m.group(1)) if m else -1, "size_bytes": size})
    rows.sort(key=lambda r: (r["category"], r["label"].lower(), r["src"]))
    return rows, problems


def structure_report(rows, problems):
    by_label = collections.Counter((r["category"], r["label"]) for r in rows)
    names = collections.defaultdict(set)
    for c, l in by_label:
        names[l.lower()].add(c)
    counts = sorted(by_label.values())
    rep = {
        "videos": len(rows), "labels": len(by_label), "categories": len({r["category"] for r in rows}),
        "extensions": dict(collections.Counter(Path(r["src"]).suffix.lower() for r in rows)),
        "videos_in_Extra_subfolders": sum(r["is_extra"] for r in rows),
        "zero_or_unreadable_files": sum(1 for r in rows if r["size_bytes"] <= 0),
        "videos_per_label_min_median_max": [counts[0], counts[len(counts) // 2], counts[-1]] if counts else None,
        "label_names_used_in_more_than_one_category": sorted(n for n, c in names.items() if len(c) > 1),
        "duplicate_file_names_across_folders": sum(1 for n, c in collections.Counter(Path(r["src"]).name for r in rows).items() if c > 1),
        "layout_problems": problems[:20], "layout_problem_count": len(problems),
        "per_category": {c: sum(v for (cc, _), v in by_label.items() if cc == c) for c in sorted({r["category"] for r in rows})},
    }
    return rep


def write_manifest_csv(rows, path):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


# ----------------------------------------------------------------------------- per-video extraction
_DET = {}


def _init_worker(hand_cx, pose_cx, max_side):
    import cv2  # noqa: F401
    import mediapipe as mp
    if not hasattr(mp, "solutions"):
        raise RuntimeError("This mediapipe has no legacy 'solutions' API (needs mediapipe==0.10.14 on Python <= 3.12).")
    _DET["hands"] = mp.solutions.hands.Hands(static_image_mode=False, max_num_hands=2, model_complexity=hand_cx,
                                             min_detection_confidence=0.5, min_tracking_confidence=0.5)
    _DET["pose"] = mp.solutions.pose.Pose(static_image_mode=False, model_complexity=pose_cx, smooth_landmarks=True,
                                          min_detection_confidence=0.5, min_tracking_confidence=0.5)
    _DET["max_side"] = max_side


def hands_to_slots(res):
    """MediaPipe result -> (126,) landmarks, (2,) scores. slot 0 = 'Left', 1 = 'Right'. Two hands with the same label:
    the second goes to the free slot (so no hand is silently overwritten); with both slots taken the higher score wins."""
    v = np.zeros((2, 21, 3), np.float32)
    sc = np.zeros(2, np.float32)
    if res.multi_hand_landmarks and res.multi_handedness:
        found = []
        for lm, hd in zip(res.multi_hand_landmarks, res.multi_handedness):
            c = hd.classification[0]
            found.append((0 if c.label == "Left" else 1, float(c.score), np.array([[p.x, p.y, p.z] for p in lm.landmark], np.float32)))
        found.sort(key=lambda t: -t[1])
        for slot, score, pts in found:
            if sc[slot] == 0:
                v[slot], sc[slot] = pts, score
            elif sc[1 - slot] == 0:
                v[1 - slot], sc[1 - slot] = pts, score
    return v.reshape(-1), sc


def pose_to_vec(res):
    if not res.pose_landmarks:
        return np.zeros(POSE_DIM, np.float32), False
    return np.array([[p.x, p.y, p.z, p.visibility] for p in res.pose_landmarks.landmark], np.float32).reshape(-1), True


def extract_video(path, stride=1, hands=None, pose=None, max_side=720):
    """All frames of one video -> dict of arrays. `hands`/`pose` are MediaPipe-like objects with .process(rgb)."""
    import cv2
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        return {"error": "cannot open video"}
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    H, Wd, idxs, hv, ps, pv, pm = [], [], [], [], [], [], []
    i = 0
    width = height = 0
    while True:
        ok, img = cap.read()
        if not ok:
            break
        if i % stride == 0:
            h, w = img.shape[:2]
            width, height = w, h
            if max(h, w) > max_side:
                s = max_side / max(h, w)
                img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
            rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
            hvec, hsc = hands_to_slots(hands.process(rgb))
            pvec, pok = pose_to_vec(pose.process(rgb))
            idxs.append(i); hv.append(hvec); ps.append(hsc); pv.append(pvec); pm.append(pok)
        i += 1
    cap.release()
    if len(idxs) < 5:
        return {"error": f"only {len(idxs)} readable frame(s)"}
    if fps < 1 or fps > 240:           # missing/odd metadata: say so instead of inventing a rate
        fps = 0.0
    return {"hands": np.stack(hv).astype(np.float16), "pose": np.stack(pv).astype(np.float16),
            "score": np.stack(ps).astype(np.float16), "pose_ok": np.array(pm, bool),
            "frame_idx": np.array(idxs, np.int32), "n_frames": i, "fps": fps, "width": width, "height": height}


def _cache_name(src):
    return hashlib.sha1(src.encode("utf-8")).hexdigest()[:20] + ".npz"


def _work(job):
    src, abs_path, cache_dir, stride = job
    cp = Path(cache_dir) / _cache_name(src)
    if cp.exists():
        return src, "cached", 0.0
    t0 = time.time()
    try:
        r = extract_video(abs_path, stride, _DET["hands"], _DET["pose"], _DET["max_side"])
    except Exception as e:  # noqa: BLE001  one bad video must not stop 4000 others
        r = {"error": f"{type(e).__name__}: {e}"}
    if "error" in r:
        Path(str(cp) + ".err").write_text(r["error"], encoding="utf-8")
        return src, "error: " + r["error"], time.time() - t0
    np.savez_compressed(str(cp) + ".tmp.npz", **{k: np.asarray(v) for k, v in r.items()})
    os.replace(str(cp) + ".tmp.npz", cp)
    return src, "ok", time.time() - t0


# ----------------------------------------------------------------------------- sampling + assembly
def sample_indices(n, t=T):
    """t evenly spaced positions 0..n-1 (same rule as tools/extract_landmarks.py)."""
    return np.linspace(0, n - 1, t).round().astype(int)


def assemble(rows, cache_dir, out_dir, meta_extra, name="INCLUDE_features"):
    cache_dir, out_dir = Path(cache_dir), Path(out_dir)
    ok_rows, data, failed = [], [], []
    for r in rows:
        cp = cache_dir / _cache_name(r["src"])
        if cp.exists():
            with np.load(cp) as z:
                data.append({k: z[k] for k in z.files})
            ok_rows.append(r)
        else:
            err = Path(str(cp) + ".err")
            failed.append({"src": r["src"], "reason": err.read_text(encoding="utf-8") if err.exists() else "not processed yet"})
    if not ok_rows:
        raise SystemExit("No videos were extracted - nothing to write.")
    label_keys = sorted({(r["category"], r["label"]) for r in ok_rows}, key=lambda k: (k[0], k[1].lower()))
    lab_id = {k: i for i, k in enumerate(label_keys)}
    folder_of = {}
    for r in ok_rows:
        folder_of.setdefault((r["category"], r["label"]), r["label_folder"])
    N = len(ok_rows)
    X = np.zeros((N, T, HAND_DIM), np.float16); P = np.zeros((N, T, POSE_DIM), np.float16)
    HM = np.zeros((N, T, 2), bool); HS = np.zeros((N, T, 2), np.float16); PM = np.zeros((N, T), bool)
    FI = np.zeros((N, T), np.int32); TS = np.zeros((N, T), np.float32)
    fps = np.zeros(N, np.float32); dur = np.zeros(N, np.float32); nfr = np.zeros(N, np.int32)
    W = np.zeros(N, np.int32); Hh = np.zeros(N, np.int32)
    hfrac = np.zeros(N, np.float32); bfrac = np.zeros(N, np.float32); pfrac = np.zeros(N, np.float32)
    off = [0]
    full_h, full_p, full_s, full_i = [], [], [], []
    for n, d in enumerate(data):
        s = sample_indices(len(d["frame_idx"]))
        X[n], P[n], HS[n], PM[n] = d["hands"][s], d["pose"][s], d["score"][s], d["pose_ok"][s]
        HM[n] = d["score"][s] > 0
        FI[n] = d["frame_idx"][s]
        f = float(d["fps"])
        fps[n] = f; nfr[n] = int(d["n_frames"]); W[n], Hh[n] = int(d["width"]), int(d["height"])
        TS[n] = FI[n] / f if f > 0 else np.nan
        dur[n] = nfr[n] / f if f > 0 else np.nan
        seen = d["score"] > 0
        hfrac[n], bfrac[n], pfrac[n] = seen.any(1).mean(), seen.all(1).mean(), d["pose_ok"].mean()
        full_h.append(d["hands"]); full_p.append(d["pose"]); full_s.append(d["score"]); full_i.append(d["frame_idx"])
        off.append(off[-1] + len(d["frame_idx"]))
    src = np.array([r["src"] for r in ok_rows])
    y = np.array([lab_id[(r["category"], r["label"])] for r in ok_rows], np.int32)
    meta = {"tool": "tools/include_extract.py", "version": VERSION, "created": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "videos_in_manifest": len(rows), "videos_extracted": N, "videos_failed_or_missing": len(failed), "labels": len(label_keys),
            "frames_per_video_fixed": T, "min_hand_frac_for_quality_ok": MIN_HAND_FRAC,
            "conventions": {"hand_slot0": "MediaPipe 'Left' label (frames are not mirrored, so this is usually the signer's RIGHT hand; used consistently)",
                            "zeros": "landmark vectors of a hand/pose that was not detected are all 0 - see hand_mask/pose_mask",
                            "sampling": "30 evenly spaced frames: np.linspace(0, F-1, 30).round() over the processed frames; frame_idx/timestamps give their true place in the video",
                            "no_signer_info": "this INCLUDE copy has no signer column or Train_Test_Split; do not claim signer-independent results from it"},
            **meta_extra}
    out_dir.mkdir(parents=True, exist_ok=True)
    main = out_dir / f"{name}.npz"
    np.savez_compressed(main, X=X, y=y, labels=np.array([k[1] for k in label_keys]), src=src, pose=P, hand_mask=HM, hand_score=HS,
                        pose_mask=PM, frame_idx=FI, timestamps=TS, fps=fps, duration=dur, n_frames=nfr, width=W, height=Hh,
                        hand_frac=hfrac, both_hands_frac=bfrac, pose_frac=pfrac, quality_ok=hfrac >= MIN_HAND_FRAC,
                        category=np.array([r["category"] for r in ok_rows]), label_folder=np.array([r["label_folder"] for r in ok_rows]),
                        part=np.array([r["part"] for r in ok_rows]), is_extra=np.array([r["is_extra"] for r in ok_rows]),
                        mvi_number=np.array([r["mvi_number"] for r in ok_rows], np.int32),
                        label_category=np.array([k[0] for k in label_keys]), label_folder_names=np.array([folder_of[k] for k in label_keys]),
                        meta=np.array(json.dumps(meta, ensure_ascii=False)))
    full = out_dir / f"{name}_full.npz"
    np.savez_compressed(full, hands=np.concatenate(full_h), pose=np.concatenate(full_p), hand_score=np.concatenate(full_s),
                        frame_idx=np.concatenate(full_i), offsets=np.array(off, np.int64), src=src, y=y,
                        labels=np.array([k[1] for k in label_keys]), fps=fps,
                        meta=np.array(json.dumps({"note": "video n = rows offsets[n]:offsets[n+1]; same order as the main file", **meta}, ensure_ascii=False)))
    return main, full, failed, meta


# ----------------------------------------------------------------------------- verification
def verify(path):
    problems = []
    d = np.load(path, allow_pickle=False)
    need = {"X", "y", "labels", "src", "pose", "frame_idx", "timestamps", "hand_mask"}
    miss = need - set(d.files)
    if miss:
        return [f"missing arrays: {sorted(miss)}"], {}
    N = len(d["y"])
    shapes = {"X": (N, T, HAND_DIM), "pose": (N, T, POSE_DIM), "hand_mask": (N, T, 2), "frame_idx": (N, T)}
    for k, s in shapes.items():
        if d[k].shape != s:
            problems.append(f"{k} shape {d[k].shape} != {s}")
    if len(set(d["src"])) != N:
        problems.append("src values are not unique")
    if N and (d["y"].min() < 0 or d["y"].max() >= len(d["labels"])):
        problems.append("y has indices outside labels")
    for k in ("X", "pose"):
        if not np.isfinite(d[k].astype(np.float32)).all():
            problems.append(f"{k} has NaN/inf")
    fi = d["frame_idx"]
    if (np.diff(fi, axis=1) < 0).any():
        problems.append("frame_idx is not monotonic (temporal order broken)")
    used = set(d["y"].tolist())
    unused = [d["labels"][i] for i in range(len(d["labels"])) if i not in used]
    if unused:
        problems.append(f"labels with no video: {unused[:5]}")
    # hand mask must agree with the landmark values
    seen_vals = (np.abs(d["X"].astype(np.float32)).reshape(N, T, 2, 21 * 3).sum(-1) > 0)
    if not (seen_vals == d["hand_mask"]).all():
        problems.append("hand_mask disagrees with X")
    # does the existing consumer accept it?
    tools = Path(__file__).resolve().parent
    if (tools / "npz_to_bank.py").exists():
        sys.path.insert(0, str(tools))
        try:
            import npz_to_bank
            ok = sum(1 for x in d["X"][: min(N, 200)].astype(np.float32) if npz_to_bank.sequence_features(x) is not None)
        except Exception as e:  # noqa: BLE001
            problems.append(f"npz_to_bank could not use it: {e}")
            ok = -1
    else:
        ok = None
    info = {"videos": N, "labels": int(len(d["labels"])), "hand_frac_mean": float(d["hand_frac"].mean()) if "hand_frac" in d.files else None,
            "quality_ok_share": float(d["quality_ok"].mean()) if "quality_ok" in d.files else None,
            "usable_by_npz_to_bank_first200": ok}
    return problems, info


# ----------------------------------------------------------------------------- main
def pick_test_subset(rows, labels=6, per_label=2):
    seen, out = collections.OrderedDict(), []
    for r in rows:
        seen.setdefault((r["category"], r["label"]), []).append(r)
    keys = list(seen)
    step = max(1, len(keys) // labels)
    for k in keys[::step][:labels]:
        out.extend(seen[k][:per_label])
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root"); ap.add_argument("--out", default="/kaggle/working")
    ap.add_argument("--cache", help="per-video cache folder (default: <out>/include_cache) - makes the run resumable")
    ap.add_argument("--workers", type=int, default=min(4, os.cpu_count() or 1))
    ap.add_argument("--stride", type=int, default=1, help="process every k-th frame (1 = every frame, best; 2 = twice as fast)")
    ap.add_argument("--max-side", type=int, default=720); ap.add_argument("--hand-complexity", type=int, default=1, choices=[0, 1])
    ap.add_argument("--pose-complexity", type=int, default=1, choices=[0, 1, 2])
    ap.add_argument("--time-budget-min", type=float, default=0, help="stop starting new videos after this many minutes, then write what is done (re-run to continue)")
    ap.add_argument("--limit", type=int, default=0); ap.add_argument("--check-only", action="store_true")
    ap.add_argument("--test", action="store_true"); ap.add_argument("--verify")
    a = ap.parse_args(argv)

    if a.verify:
        probs, info = verify(a.verify)
        print(json.dumps(info, indent=1))
        print("VERIFY OK" if not probs else "VERIFY PROBLEMS:\n - " + "\n - ".join(probs))
        return 0 if not probs else 1

    root = a.root or autodetect_root()
    if not root or not Path(root).exists():
        sys.exit("Dataset folder not found. Pass --root (in Kaggle: /kaggle/input/datasets/<owner>/include).")
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rows, problems = build_manifest(root)
    if not rows:
        sys.exit(f"No videos found under {root}")
    rep = structure_report(rows, problems)
    print("STRUCTURE REPORT\n" + json.dumps(rep, indent=1, ensure_ascii=False))
    write_manifest_csv(rows, out / "INCLUDE_manifest.csv")
    if a.check_only:
        return 0
    if a.test:
        rows = pick_test_subset(rows)
    elif a.limit:
        rows = rows[: a.limit]
    name = "INCLUDE_features_TEST" if a.test else "INCLUDE_features"
    cache = Path(a.cache or out / ("include_cache_test" if a.test else "include_cache")); cache.mkdir(parents=True, exist_ok=True)

    try:
        import cv2, mediapipe as mp  # noqa: F401,E401
        mp_version = mp.__version__
        if not hasattr(mp, "solutions"):
            sys.exit("Installed mediapipe %s has no legacy 'solutions' (and no bundled models). In Kaggle run:  pip install mediapipe==0.10.14 'numpy<2'  (needs Python 3.9-3.12)." % mp_version)
    except ImportError as e:
        sys.exit(f"Missing package ({e}). In Kaggle run:  pip install mediapipe==0.10.14 opencv-python-headless 'numpy<2'  and turn Internet ON in the notebook settings.")

    jobs = [(r["src"], str(Path(root) / r["src"]), str(cache), a.stride) for r in rows]
    todo = [j for j in jobs if not (cache / _cache_name(j[0])).exists()]
    print(f"\n{len(jobs)} videos selected, {len(jobs) - len(todo)} already cached, {len(todo)} to do, {a.workers} worker(s)")
    t0, done, errors = time.time(), 0, 0
    budget = a.time_budget_min * 60
    ctx = mp_proc.get_context("spawn")
    with ctx.Pool(a.workers, initializer=_init_worker, initargs=(a.hand_complexity, a.pose_complexity, a.max_side)) as pool:
        for src, status, secs in pool.imap_unordered(_work, todo, chunksize=1):
            done += 1
            if status.startswith("error"):
                errors += 1
                print(f"  ! {src}: {status}", flush=True)
            if done % 25 == 0 or done == len(todo):
                el = time.time() - t0
                print(f"  {done}/{len(todo)} done, {errors} errors, {el/60:.1f} min elapsed, about {(len(todo)-done)*el/done/60:.1f} min left", flush=True)
            if budget and time.time() - t0 > budget:
                print(f"Time budget reached - stopping after {done} videos. Re-run the same command to continue.")
                pool.terminate()
                break
    el = time.time() - t0
    if a.test and todo:
        print(f"TIMING: {el/max(1,len(todo)):.1f} s per video with {a.workers} worker(s) -> full set ({len(build_manifest(root)[0])} videos) is roughly {len(build_manifest(root)[0])*el/max(1,len(todo))/3600:.1f} h")

    try:
        import mediapipe as mp
        mpv = mp.__version__
    except Exception:  # noqa: BLE001
        mpv = "unknown"
    extra = {"dataset_root": str(root), "structure": rep, "mediapipe": mpv, "stride": a.stride, "max_side": a.max_side,
             "hand_model_complexity": a.hand_complexity, "pose_model_complexity": a.pose_complexity, "test_subset": bool(a.test), "limit": a.limit}
    main_f, full_f, failed, meta = assemble(rows, cache, out, extra, name)
    (out / "INCLUDE_extraction_report.json").write_text(json.dumps({"meta": meta, "failed": failed}, indent=1, ensure_ascii=False), encoding="utf-8")
    probs, info = verify(str(main_f))
    print(f"\nwrote {main_f} ({main_f.stat().st_size/1e6:.1f} MB) and {full_f} ({full_f.stat().st_size/1e6:.1f} MB)")
    print(json.dumps(info, indent=1))
    print(f"{len(failed)} video(s) failed or not processed" + (f" - see INCLUDE_extraction_report.json (first: {failed[0]})" if failed else ""))
    print("VERIFY OK" if not probs else "VERIFY PROBLEMS:\n - " + "\n - ".join(probs))
    return 0 if not probs else 1


if __name__ == "__main__":
    sys.exit(main())
