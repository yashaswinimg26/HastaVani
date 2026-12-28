"""
HastaVani - turn sign-language VIDEOS into a small landmarks file.

Run this on Google Colab or Kaggle (they can reach the dataset sites; this
workspace cannot). It does NOT upload your videos anywhere.

Setup (Colab cell):
    !pip install -q mediapipe==0.10.14 opencv-python-headless numpy
Usage:
    python extract_landmarks.py --videos /content/INCLUDE --out include_landmarks.npz \
        --max-classes 50 --max-per-class 16

Folder layout expected: <videos>/<anything>/<ClassName>/<video files>
(the class label is the video's parent folder name; a leading "12. " number is
stripped). For INCLUDE this is Category/NN. Word/video.mp4.
For a flat dataset with one folder per word, it works the same way.

Output (.npz, compressed, float16):
    X      (N, 30, 126)  30 evenly spaced frames; per frame 2 hands x 21 points x (x,y,z)
                         slot 0 = Left hand, slot 1 = Right hand (zeros if not seen)
    y      (N,)          class index
    labels (C,)          class names
    src    (N,)          video file name (so you can build a fair train/test split)
Expect roughly 7 KB per video, so 800 videos is about 6 MB.
"""
import argparse, os, re, sys, random
import numpy as np
import cv2
import mediapipe as mp

VIDEO_EXT = (".mp4", ".mov", ".avi", ".mkv", ".webm", ".MOV", ".MP4")
T = 30


def clean_label(name):
    name = re.sub(r"^\s*\d+\s*[.\-_)]\s*", "", name)  # "12. Hello" -> "Hello"
    return name.strip().replace("_", " ")


def find_videos(root):
    by_class = {}
    for d, _, files in os.walk(root):
        for f in files:
            if f.endswith(VIDEO_EXT):
                by_class.setdefault(clean_label(os.path.basename(d)), []).append(os.path.join(d, f))
    return by_class


def frame_vector(res):
    v = np.zeros((2, 21, 3), np.float32)
    if res.multi_hand_landmarks and res.multi_handedness:
        for lm, hd in zip(res.multi_hand_landmarks, res.multi_handedness):
            # MediaPipe assumes a mirrored selfie image; dataset videos are not
            # mirrored, so its "Left" label is the signer's right hand. Slots are
            # only used consistently, so this is fine as long as train and
            # live-camera use the same convention (the app will).
            slot = 0 if hd.classification[0].label == "Left" else 1
            v[slot] = [[p.x, p.y, p.z] for p in lm.landmark]
    return v.reshape(-1)


def video_to_seq(path, hands):
    cap = cv2.VideoCapture(path)
    frames = []
    while True:
        ok, img = cap.read()
        if not ok:
            break
        h, w = img.shape[:2]
        if max(h, w) > 640:  # speed: 1080p is not needed
            s = 640 / max(h, w)
            img = cv2.resize(img, (int(w * s), int(h * s)))
        frames.append(frame_vector(hands.process(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))))
    cap.release()
    if len(frames) < 5:
        return None, 0
    frames = np.stack(frames)
    seen = float((np.abs(frames).sum(1) > 0).mean())  # fraction of frames with a hand
    idx = np.linspace(0, len(frames) - 1, T).round().astype(int)
    return frames[idx], seen


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--videos", required=True)
    ap.add_argument("--out", default="landmarks.npz")
    ap.add_argument("--max-classes", type=int, default=50)
    ap.add_argument("--max-per-class", type=int, default=16)
    ap.add_argument("--min-hand-frames", type=float, default=0.3,
                    help="skip videos where hands are seen in fewer than this fraction of frames")
    ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()

    by_class = find_videos(a.videos)
    if not by_class:
        sys.exit("No videos found under " + a.videos)
    random.seed(a.seed)
    # keep the classes with the most videos first, deterministic
    names = sorted(by_class, key=lambda k: (-len(by_class[k]), k))[: a.max_classes]
    names.sort()
    print(f"{len(by_class)} classes found, using {len(names)}")

    X, y, src, skipped = [], [], [], 0
    with mp.solutions.hands.Hands(static_image_mode=False, max_num_hands=2,
                                  min_detection_confidence=0.5,
                                  min_tracking_confidence=0.5) as hands:
        for ci, name in enumerate(names):
            vids = sorted(by_class[name])
            random.shuffle(vids)
            kept = 0
            for p in vids:
                if kept >= a.max_per_class:
                    break
                seq, seen = video_to_seq(p, hands)
                if seq is None or seen < a.min_hand_frames:
                    skipped += 1
                    continue
                X.append(seq.astype(np.float16)); y.append(ci); src.append(os.path.basename(p)); kept += 1
            print(f"[{ci+1}/{len(names)}] {name}: {kept} videos")

    np.savez_compressed(a.out, X=np.stack(X), y=np.array(y), labels=np.array(names), src=np.array(src))
    print(f"saved {a.out}: {len(X)} samples, {len(names)} classes, skipped {skipped} "
          f"({os.path.getsize(a.out)/1e6:.1f} MB)")


if __name__ == "__main__":
    main()
