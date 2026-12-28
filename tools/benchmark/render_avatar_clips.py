#!/usr/bin/env python3
"""Render the avatar signing every sign it has (26 letters + the library words) as short clips of still frames, under several
camera conditions.  Step 1 of the benchmark; step 2 (extract_avatar_landmarks.py) runs the REAL MediaPipe Hands on the frames.

  python tools/benchmark/render_avatar_clips.py --url http://127.0.0.1:5173 --out /tmp/bench [--classes ABC] [--clips-per-class 10]

What is varied (so the clips of one sign are not copies): per clip the finger/hand joint targets get Gaussian noise (sigma 0.07 rad),
the speed of the movement differs, and the image gets a camera condition (applied in step 2): std / far / near / shift / dim / bright.
This is a STAND-IN for different signers: ONE avatar body, so accuracy measured with it is not accuracy on real people."""
import argparse, asyncio, base64, json, random
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
LIB = json.loads((ROOT / "frontend/public/signs/library.json").read_text())
CONDS_TEST = ["std", "far", "near", "shift", "dim", "bright"]   # 6 test clips per class; 3 train clips are always "std"
HANDISH = ("Hand",)  # bones whose name contains Hand (wrist + fingers) get the noise


def neutral_map():
    return {(t["bone"], t["axis"]): t["to"] for t in LIB["meta"]["default_pose"]}


def stance():
    I = (LIB.get("letters_signkit") or LIB["letters"])["I"]["steps"][0]
    return {(t["bone"], t["axis"]): t["to"] for t in I if t["bone"].endswith(("Arm", "ForeArm"))}


def step_map(step):
    return {(t["bone"], t["axis"]): t["to"] for t in step}


def keyposes(cls):
    """list of full poses (dict (bone,axis)->angle). letters: rest -> letter. words: rest -> step1 -> step2 ..."""
    neu = neutral_map()
    if len(cls) == 1:
        tgt = step_map(LIB["letters"][cls]["steps"][0]); used = {b for b, _ in tgt}
        base = dict(neu)
        for k, v in stance().items():
            if k[0] not in used: base[k] = v
        base.update(tgt)
        return [dict(neu), base]
    out = [dict(neu)]
    cur = dict(neu)
    for st in LIB["words"][cls]["steps"]:
        cur = {**cur, **step_map(st)}
        out.append(dict(cur))
    return out


def lerp(a, b, s):
    keys = set(a) | set(b)
    return {k: a.get(k, 0) + (b.get(k, 0) - a.get(k, 0)) * s for k in keys}


def clip_poses(cls, rng):
    kp = keyposes(cls)
    noise = {}
    def noisy(p):
        out = {}
        for k, v in p.items():
            if HANDISH[0] in k[0]:
                noise.setdefault(k, rng.gauss(0, 0.07))
                out[k] = v + noise[k]
            else:
                out[k] = v
        return out
    kp = [noisy(p) for p in kp]
    poses = []                                    # (pose, repeat) : repeat = how many video frames this still stands for
    nt = rng.randint(2, 3)
    for i in range(len(kp) - 1):
        for j in range(1, nt + 1):
            s = j / nt; s = s * s * (3 - 2 * s)
            poses.append((lerp(kp[i], kp[i + 1], s), 1 if j < nt else rng.randint(6, 12)))
    return poses


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:5173"); ap.add_argument("--out", required=True)
    ap.add_argument("--classes", default=""); ap.add_argument("--clips-per-class", type=int, default=9); ap.add_argument("--seed", type=int, default=7); ap.add_argument("--test-only", action="store_true", help="every clip is a test clip (cond cycles std,far,near,shift,dim,bright): a fresh, never-tuned-on set")
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    classes = list(a.classes) if a.classes else list("ABCDEFGHIJKLMNOPQRSTUVWXYZ") + list(LIB["words"])
    rng = random.Random(a.seed)
    index = json.loads((out / 'index.json').read_text()) if (out / 'index.json').exists() else []   # resumable
    done = {c['cls'] for c in index}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
                                    args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1100, "height": 1000})
        await pg.goto(a.url + "/speech-to-isl")
        await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready && !!window.__islAvatar.setPose", timeout=180000, polling=500)
        el = await pg.query_selector("canvas"); print("canvas", await el.bounding_box(), flush=True)
        for cls in classes:
            if cls in done: continue
            rng = random.Random(a.seed + ord(cls[0]) * 31 + len(cls))
            conds = CONDS_TEST if a.test_only else ["std"] * 3 + CONDS_TEST
            for n in range(a.clips_per_class):
                cond = conds[n % len(conds)]; split = "test" if a.test_only else ("train" if n < 3 else "test")
                d = out / "frames" / f"{cls}_{n}"; d.mkdir(parents=True, exist_ok=True)
                frames = []
                for i, (pose, rep) in enumerate(clip_poses(cls, rng)):
                    targets = [{"bone": k[0], "axis": k[1], "to": v} for k, v in pose.items()]
                    await pg.evaluate("(t)=>window.__islAvatar.setPose(t)", targets); await pg.wait_for_timeout(30)
                    u = await pg.evaluate("async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return document.querySelector('canvas').toDataURL('image/png')}")  # much faster than a page screenshot
                    fn = d / f"{i}.png"; fn.write_bytes(base64.b64decode(u.split(',')[1])); frames.append({"file": str(fn.relative_to(out)), "repeat": rep})
                index.append({"id": f"{cls}_{n}", "cls": cls, "split": split, "cond": cond, "frames": frames})
            print(cls, "done", flush=True)
            (out / "index.json").write_text(json.dumps(index))
        await b.close()
    (out / "index.json").write_text(json.dumps(index))

asyncio.run(main())
