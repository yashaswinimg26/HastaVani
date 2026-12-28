"""
avatar_to_refs.py - turn the avatar's hand joint positions (extract_avatar_landmarks.py) into references for ISL -> SPEECH.

  python tools/avatar_refs/avatar_to_refs.py avatar_fk.json --bank frontend/public/recogniser/bank-avatar.json
        --letters-json /tmp/avatar_letters_hands.json [--per-word 3] [--seed 0]

It places the avatar in front of a VIRTUAL WEBCAM and writes what MediaPipe Hands would report:
  * x,y in 0..1 picture units, z relative to the wrist (negative = towards the camera), wrist-relative like MediaPipe
  * the avatar's anatomical RIGHT hand appears on the picture's LEFT and gets MediaPipe's label "Left" (same convention as the live camera
    and tools/extract_landmarks.py: slot 0 = "Left")
  * a hand that is resting out of the picture (below the frame) is "not seen" (zeros), as it would be for a real signer
ASSUMPTIONS (not measured on real people): the picture is 0.9 m wide at the avatar's depth (arm span ~ 40% of the width), 4:3, shoulders at 68% down.
Words: the 30 frames of each clip -> 30x126 raw landmarks, plus a few perturbed copies (position, size, tilt, speed, noise) so that the matching
tolerates real people being different from the avatar.  Output uses the same few-shot format as npz_to_bank.py (computed by the same code).
"""
import argparse, json, sys
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from npz_to_bank import sequence_features  # noqa: E402

WIDTH_M, ASPECT, SHOULDER_Y, SHOULDER_WORLD_Y = 0.9, 0.75, 0.68, 1.275


def project(joints, cx=0.0):
    """joints: (21,3) world metres (x to the viewer's right, y up, z towards the viewer) -> (21,3) MediaPipe-like picture coordinates"""
    j = np.asarray(joints, np.float64)
    x = 0.5 + (j[:, 0] - cx) / WIDTH_M
    y = SHOULDER_Y + (SHOULDER_WORLD_Y - j[:, 1]) / (WIDTH_M * ASPECT)
    z = -(j[:, 2] - j[0, 2]) / WIDTH_M
    return np.stack([x, y, z], 1)


def visible(p):
    return 0.0 < p[0, 0] < 1.0 and 0.0 < p[0, 1] < 0.98


def frame_raw(frame):
    """frame = [R(21x3), L(21x3)] world -> 126 numbers: slot 0 = avatar's right hand ("Left" label), slot 1 = avatar's left hand"""
    out = np.zeros(126, np.float32)
    for slot, hand in enumerate(frame):            # frame[0] is the avatar's Right hand
        p = project(hand)
        if visible(p):
            out[slot * 63:(slot + 1) * 63] = p.reshape(-1)
    return out


def clip_raw(frames):
    return np.stack([frame_raw(f) for f in frames])


def perturb(raw, rng):
    """position shift, size, in-plane tilt, speed change, noise: the same kinds of difference a different signer/camera makes"""
    n = len(raw)
    speed = rng.uniform(0.8, 1.25)
    idx = np.clip(np.linspace(0, n - 1, n) ** 1.0 * speed, 0, n - 1)   # replay faster/slower, hold the last pose
    lo, hi = np.floor(idx).astype(int), np.minimum(np.ceil(idx).astype(int), n - 1)
    w = (idx - lo)[:, None]
    seq = raw[lo] * (1 - w) + raw[hi] * w
    seq = seq.reshape(n, 2, 21, 3)
    present = np.abs(seq).sum((2, 3)) > 0
    scale, th = rng.uniform(0.85, 1.18), np.radians(rng.uniform(-8, 8))
    shift = rng.normal(0, 0.04, 2)
    c, s = np.cos(th), np.sin(th)
    xy = seq[..., :2] - 0.5
    rot = np.stack([xy[..., 0] * c - xy[..., 1] * s, xy[..., 0] * s + xy[..., 1] * c], -1) * scale + 0.5 + shift
    z = seq[..., 2] * scale
    out = np.concatenate([rot, z[..., None]], -1) + rng.normal(0, 0.003, seq.shape)
    out[~present] = 0
    return out.reshape(n, 126).astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("fk"); ap.add_argument("--bank"); ap.add_argument("--letters-json")
    ap.add_argument("--per-word", type=int, default=3); ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--npz", help="also write the raw 30x126 sequences (for audit/eval tools)")
    a = ap.parse_args()
    d = json.load(open(a.fk)); rng = np.random.default_rng(a.seed)
    if a.letters_json:
        L = {}
        for letter, (r, l) in d["letters"].items():
            hands = []
            for label, joints in (("Left", r), ("Right", l)):      # anatomical right hand is shown on the picture's left = MediaPipe "Left"
                p = project(joints)
                if visible(p):
                    hands.append({"label": label, "landmarks": [{"x": float(u), "y": float(v), "z": float(w)} for u, v, w in p]})
            L[letter] = hands
        Path(a.letters_json).write_text(json.dumps(L))
        print(f"letters: {len(L)} ({sum(len(v) == 2 for v in L.values())} with both hands in view)")
    signs, X, y, labels, src, skipped = {}, [], [], [], [], []
    for word, c in sorted(d["clips"].items()):
        raw = clip_raw(c["frames"])
        base = sequence_features(raw)
        if base is None:
            skipped.append(word); continue
        variants = [raw] + [perturb(raw, rng) for _ in range(max(0, a.per_word - 1))]
        feats = [sequence_features(v) for v in variants]
        signs[word.lower()] = [np.round(f, 4).tolist() for f in feats if f is not None]
        if a.npz:
            for i, v in enumerate(variants):
                X.append(v); y.append(len(labels)); src.append(f"{word}#{i}")
            labels.append(word)
    if a.bank:
        Path(a.bank).parent.mkdir(parents=True, exist_ok=True)
        Path(a.bank).write_text(json.dumps({"format": "isl-bridge-fewshot-v1", "frames": 16, "signs": signs,
            "meta": {"source": "avatar joint positions (speech->ISL clips), virtual webcam", "verified_by_isl_signer": False}}, separators=(",", ":")))
        print(f"{a.bank}: {len(signs)} words, {sum(len(v) for v in signs.values())} examples, {Path(a.bank).stat().st_size / 1e6:.1f} MB; "
              f"no visible hand in the whole clip (skipped): {len(skipped)} {skipped[:12]}")
    if a.npz:
        np.savez_compressed(a.npz, X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array(labels), src=np.array(src))


if __name__ == "__main__":
    main()
