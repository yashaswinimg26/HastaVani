"""
npz_to_bank.py - turn the landmarks file made by extract_landmarks.py (Colab/Kaggle) into a sign bank the app can load.

  python tools/npz_to_bank.py amrita_landmarks.npz emergency_landmarks.npz --out frontend/public/recogniser/bank.json
        [--per-class 12] [--min-signers N]

Input  .npz : X (N,30,126) raw MediaPipe hand landmarks (slot0 = "Left", slot1 = "Right", zeros = hand not seen),
              y (N,), labels (C,), src (N,)
Output .json: the app's few-shot format ("isl-bridge-fewshot-v1"): per word, example sequences of 16 frames x 128 features,
              computed EXACTLY like frontend/src/sign2speech/features.js (checked by tools/test_npz_to_bank.py).
Several .npz files are merged (same word in two datasets -> more examples for that word).

The app loads public/recogniser/bank.json automatically when it exists and adds it to what the user taught.
Licence: you are responsible for the licences of the datasets you put in the bank (CC BY 4.0 needs credit - see About page).
"""
import argparse
import collections
import datetime
import json
import math
from pathlib import Path

import numpy as np

FRAMES = 16
SHAPE = 60
FEATURE_LENGTH = 2 * SHAPE + 4 + 2 + 2  # 128


class SlotTracker:
    """Same rule as frontend/src/sign2speech/features.js SlotTracker (v22): two hands -> the one further left in the picture is slot 0;
    one hand -> keeps the slot of the nearest remembered wrist, slot 0 when nothing is remembered.  The .npz stores hands by MediaPipe's
    Left/Right label, which flips; the app does not use that label any more, so the bank must not either."""
    def __init__(self, max_miss=12):
        self.max_miss, self.w, self.miss = max_miss, [None, None], 0

    def assign(self, present, wrists):
        """present: list of source slot indexes (0/1) that have a hand; wrists: {src slot: (x, y)} -> [src for slot0 or None, src for slot1 or None]"""
        if not present:
            self.miss += 1
            if self.miss > self.max_miss:
                self.w = [None, None]
            return [None, None]
        self.miss = 0
        order = sorted(present, key=lambda i: wrists[i][0])
        if len(order) >= 2:
            slots = [order[0], order[-1]]
        else:
            h = order[0]; px, py = wrists[h]
            d = lambda w: float("inf") if w is None else math.hypot(w[0] - px, w[1] - py)
            slots = [None, None]; slots[1 if d(self.w[1]) < d(self.w[0]) else 0] = h
        for i, h in enumerate(slots):
            if h is not None:
                self.w[i] = wrists[h]
        return slots


def frame_features(f, tracker=None):
    """f: 126 numbers (2 hands x 21 x xyz) -> 128 features, or None when no hand is visible (same as features.js; slot rule: see SlotTracker)."""
    src = f.reshape(2, 21, 3)
    has = [bool(np.any(src[s] != 0)) for s in range(2)]
    present = [s for s in range(2) if has[s]]
    wr = {s: (float(src[s][0][0]), float(src[s][0][1])) for s in present}
    if tracker is not None:
        slots = tracker.assign(present, wr)
    else:  # picture order only (stateless)
        order = sorted(present, key=lambda i: wr[i][0])
        slots = [None, None]
        if len(order) == 1:
            slots[0] = order[0]
        elif len(order) >= 2:
            slots = [order[0], order[-1]]
    if not present:
        return None
    hands = np.zeros((2, 21, 3), np.float64)
    for sl, so in enumerate(slots):
        if so is not None:
            hands[sl] = src[so]
    present = [slots[0] is not None, slots[1] is not None]
    out = np.zeros(FEATURE_LENGTH, np.float32)
    wrists, scales = [None, None], [1.0, 1.0]
    for s in range(2):
        if not present[s]:
            continue
        lm = hands[s].astype(np.float64)
        sc = max(math.dist(lm[0], lm[9]), 1e-4)
        scales[s], wrists[s] = sc, lm[0]
        out[s * SHAPE:(s + 1) * SHAPE] = ((lm[1:] - lm[0]) / sc).reshape(-1)
        out[2 * SHAPE + s * 2] = lm[0][0]
        out[2 * SHAPE + s * 2 + 1] = lm[0][1]
        out[FEATURE_LENGTH - 2 + s] = 1
    if present[0] and present[1]:
        sc = (scales[0] + scales[1]) / 2
        out[2 * SHAPE + 4] = (wrists[1][0] - wrists[0][0]) / sc
        out[2 * SHAPE + 5] = (wrists[1][1] - wrists[0][1]) / sc
    return out


def resample(seq, n):
    m = len(seq)
    out = []
    for i in range(n):
        p = 0 if n == 1 else i * (m - 1) / (n - 1)
        a = int(math.floor(p))
        b = min(a + 1, m - 1)
        t = p - a
        out.append(seq[a] * (1 - t) + seq[b] * t)
    return np.stack(out)


def sequence_features(raw):
    tr = SlotTracker(max_miss=4)   # the 30 sampled frames are about 3 camera frames apart, so 4 samples ~ the 12 camera frames of the app
    frames = [x for x in (frame_features(f.astype(np.float32), tr) for f in raw) if x is not None]
    return resample(np.stack(frames), FRAMES) if len(frames) >= 4 else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("npz", nargs="+")
    ap.add_argument("--out", default="bank.json")
    ap.add_argument("--label-map", help="JSON {\"dataset label\": \"app word\"} applied before anything else (lower-case)")
    ap.add_argument("--provenance", help="JSON {\"file.npz\": {\"dataset\": ..., \"licence\": ..., \"url\": ...}} stored in the bank and shown in the app")
    ap.add_argument("--drop-duplicates", action="store_true", help="skip clips that are identical (or nearly) to one already kept for the same word")
    ap.add_argument("--per-class", type=int, default=12, help="max examples kept per word (keeps the file small and matching fast)")
    a = ap.parse_args()

    lmap = {}
    if a.label_map:
        lmap = {str(k).strip().lower(): str(v).strip().lower() for k, v in json.loads(Path(a.label_map).read_text(encoding="utf-8")).items()}
    prov_in = json.loads(Path(a.provenance).read_text(encoding="utf-8")) if a.provenance else {}
    signs, dropped, dups, sources = {}, 0, 0, []
    for path in a.npz:
        d = np.load(path, allow_pickle=False)
        labels = [str(x).strip().lower() for x in d["labels"]]
        used = collections.Counter()
        for x, y in zip(d["X"].astype(np.float32), d["y"]):
            word = lmap.get(labels[int(y)], labels[int(y)])
            if not word:
                continue
            arr = signs.setdefault(word, [])
            if len(arr) >= a.per_class:
                continue
            feats = sequence_features(x)
            if feats is None:
                dropped += 1
                continue
            f = np.round(feats, 4)
            if a.drop_duplicates and any(float(np.abs(f - np.array(o)).mean()) < 0.004 for o in arr):
                dups += 1
                continue
            arr.append(f.tolist()); used[word] += 1
        p = prov_in.get(Path(path).name, {})
        sources.append({"file": Path(path).name, "dataset": p.get("dataset", "UNKNOWN - add it with --provenance"), "licence": p.get("licence", "UNKNOWN - check before sharing"),
                        "url": p.get("url", ""), "words": len(used), "clips": int(sum(used.values()))})
    signs = {k: v for k, v in sorted(signs.items()) if v}
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps({"format": "isl-bridge-fewshot-v1", "frames": FRAMES, "signs": signs,
        "meta": {"sources": sources, "created": datetime.date.today().isoformat(), "tool": "tools/npz_to_bank.py", "slotRule": "v22", "verified_by_isl_signer": False,
                 "label_map_used": bool(lmap), "duplicates_skipped": dups}}, separators=(",", ":"), ensure_ascii=False))
    n = sum(len(v) for v in signs.values())
    for so in sources:
        if so["licence"].startswith("UNKNOWN"):
            print(f"WARNING: no licence recorded for {so['file']} - do not share this bank until you know it")
    print(f"{a.out}: {len(signs)} words, {n} examples, {Path(a.out).stat().st_size / 1e6:.1f} MB ({dropped} unusable clips skipped)")


if __name__ == "__main__":
    main()
