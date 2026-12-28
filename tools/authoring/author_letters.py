#!/usr/bin/env python3
"""Author ISL fingerspelling poses from hand-readable specs (letter_specs.json) with the in-page solver (handsolve.js),
render them with the real avatar, and (optionally) put them side by side with a reference picture for a visual check.

  python tools/authoring/author_letters.py --url http://127.0.0.1:5173 --letters ABCDEF --render out_dir [--tiles tiles_dir]
  python tools/authoring/author_letters.py --url ... --write signs/library_letters_chart.json     (all letters in letter_specs.json)

Spec (per letter, per side "R"/"L" - R = the avatar's right hand, which is on the LEFT of the picture):
   wrist [x,y,z]  metres in avatar space (+x = avatar's left, +y up, +z toward the viewer; chest ~ (0,1.15,0))
   fingers [x,y,z] the direction the fingers point        palm [x,y,z] the direction the palm faces
   curl {index,middle,ring,pinky: 0 straight .. 1 fist}   thumb {fold 0..1, x,y,z}   spread {index..: radians}
   elbow [x,y,z] optional hint for where the elbow points   "mirror": true on the L side = mirror image of R
A side that is not given stays in the relaxed neutral pose.   These are poses read by eye from a chart: NOT verified by an ISL signer.
"""
import argparse, asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
SOLVER = (HERE / "handsolve.js").read_text()


def mirror(spec):
    m = dict(spec)
    for k in ("wrist", "fingers", "palm", "elbow"):
        if k in m:
            m[k] = [-m[k][0], m[k][1], m[k][2]]
    if "thumb" in m:
        t = dict(m["thumb"]); t["y"] = t.get("y", 0); m["thumb"] = t
    return m


REST_R = {"wrist": [-0.19, 0.80, 0.08], "fingers": [0.0, -1.0, 0.15], "palm": [1.0, 0.0, 0.0], "curl": {"index": 0.2, "middle": 0.25, "ring": 0.3, "pinky": 0.35}, "thumb": {"fold": 0.2}}
ACROSS_L = {"wrist": [0.10, 0.88, 0.26], "fingers": [-1.0, 0.0, 0.1], "palm": [0.0, -0.3, -0.9], "curl": {"index": 0.3, "middle": 0.3, "ring": 0.3, "pinky": 0.3}, "thumb": {"fold": 0.3}}


def resolve(letter_spec):
    """-> {"Right": spec, "Left": spec}. A side that is not given hangs relaxed at the side ("rest"); "across" = hand resting across the belly."""
    out = {}
    R, L = letter_spec.get("R"), letter_spec.get("L")
    out["Right"] = R if isinstance(R, dict) else REST_R
    if L == "mirror" and isinstance(R, dict):
        out["Left"] = mirror(R)
    elif L == "across":
        out["Left"] = ACROSS_L
    elif isinstance(L, dict):
        out["Left"] = L
    else:
        out["Left"] = mirror(REST_R)
    return out


async def run(url, letters, specs, render_dir, tiles_dir, write):
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=next(iter(Path("/opt/pw-browsers").glob("chromium-*/chrome-linux*/chrome")), None).as_posix() if Path("/opt/pw-browsers").exists() else None,
                                    args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 900})
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(url + "/speech-to-isl")
        await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready && !!window.__islAvatar.THREE", timeout=180000, polling=500)
        await pg.evaluate(SOLVER)
        el = await pg.query_selector("canvas")
        result = {}
        for L in letters:
            sides = resolve(specs[L])
            targets, notes = [], {}
            for side, sp in sides.items():
                r = await pg.evaluate("([s,sp])=>window.__solver.solveSide(s,sp)", [side, sp])
                targets += r["targets"]; notes[side] = {"reached": r["reached"]}
            result[L] = {"targets": targets, "notes": notes}
            if render_dir:
                await pg.evaluate("(t)=>window.__islAvatar.setPose(t)", targets); await pg.wait_for_timeout(250)
                Path(render_dir).mkdir(parents=True, exist_ok=True)
                await el.screenshot(path=f"{render_dir}/av_{L}.png")
        await b.close()
    if errs:
        print("page errors:", errs[:3])
    return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:5173"); ap.add_argument("--specs", default=str(HERE / "letter_specs.json"))
    ap.add_argument("--letters", default=""); ap.add_argument("--render"); ap.add_argument("--tiles"); ap.add_argument("--write")
    a = ap.parse_args()
    specs = {k: v for k, v in json.loads(Path(a.specs).read_text()).items() if not k.startswith("_")}
    letters = list(a.letters) if a.letters else sorted(specs)
    res = asyncio.run(run(a.url, letters, specs, a.render, a.tiles, a.write))
    for L, r in res.items():
        bad = [s for s, n in r["notes"].items() if not n["reached"]]
        if bad:
            print(f"{L}: wrist out of reach on {bad} (clipped)")
    if a.write:
        Path(a.write).write_text(json.dumps({L: {"targets": r["targets"]} for L, r in res.items()}, indent=0))
        print("wrote", a.write)


if __name__ == "__main__":
    main()
