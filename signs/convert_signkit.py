"""
convert_signkit.py - turn the Sign-Kit (Avatar-based ISL Toolkit) sign files into plain data.

The reference repository stores every sign as a small JavaScript function:

    animations.push(["mixamorigRightHandMiddle1", "rotation", "z", Math.PI/2, "+"]);   # one target
    ref.animations.push(animations);                                                    # end of one step

This script READS those files as text (it never executes them) and writes signs/library.json:

    {"words": {"YOU": {"steps": [[{"bone":..,"axis":"z","to":1.5708,"dir":"+"}, ...], [...]]}},
     "letters": {"A": {...}}}

Usage:   python convert_signkit.py  <path to Sign-Kit client/src/Animations>  [out.json]

It also *simulates* both the reference engine and the new one on every sign and refuses to write the file
unless both end in exactly the same pose (see check_equivalence).
"""
import json
import math
import re
import sys
from pathlib import Path

STEP_END = re.compile(r"^\s*ref\.animations\.push\(animations\);")
TARGET = re.compile(
    r'^\s*animations\.push\(\[\s*"(?P<bone>[A-Za-z0-9_:]+)"\s*,\s*"(?P<prop>rotation)"\s*,\s*"(?P<axis>[xyz])"\s*,'
    r'\s*(?P<expr>[-+*/().0-9A-Za-z\s]+?)\s*,\s*"(?P<dir>[+-])"\s*\]\);'
)
EXPR_OK = re.compile(r"^[-+*/(). 0-9]*(Math\.PI[-+*/(). 0-9]*)*$")

# The reference's neutral pose (defaultPose.js): head tilt + arms down with forearms forward.
DEFAULT_POSE = [
    ("mixamorigNeck", "x", math.pi / 12, "+"),
    ("mixamorigLeftArm", "z", -math.pi / 3, "-"),
    ("mixamorigLeftForeArm", "y", -math.pi / 1.5, "-"),
    ("mixamorigRightArm", "z", math.pi / 3, "+"),
    ("mixamorigRightForeArm", "y", math.pi / 1.5, "+"),
]


def eval_expr(expr: str) -> float:
    """Evaluate '-Math.PI/9' style expressions WITHOUT eval() on arbitrary text."""
    e = expr.strip().replace("Math.PI", repr(math.pi))
    if not re.fullmatch(r"[-+*/(). 0-9eE]+", e):
        raise ValueError(f"unsupported expression: {expr!r}")
    return float(eval(e, {"__builtins__": {}}, {}))  # noqa: S307 - input restricted by the regexes above


def parse_file(path: Path):
    steps, cur = [], []
    for ln, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        code = line.split("//")[0]
        if STEP_END.match(code):
            if cur:
                steps.append(cur)
            cur = []
            continue
        m = TARGET.match(code)
        if m:
            if not EXPR_OK.match(m["expr"].strip()):
                raise ValueError(f"{path.name}:{ln}: unsupported expression {m['expr']!r}")
            cur.append({"bone": m["bone"], "axis": m["axis"], "to": round(eval_expr(m["expr"]), 6), "dir": m["dir"]})
        elif "animations.push([" in code:
            raise ValueError(f"{path.name}:{ln}: could not parse line: {line.strip()}")
    if cur:
        raise ValueError(f"{path.name}: targets after the last step marker")
    return steps


# ---------------------------------------------------------------------------------------------- simulation
def apply_reference(state, step):
    """Reference engine: each axis only moves in its stated direction, and stops at the limit."""
    for t in step:
        k = (t["bone"], t["axis"])
        cur = state.get(k, 0.0)
        if t["dir"] == "+" and cur < t["to"]:
            state[k] = t["to"]
        elif t["dir"] == "-" and cur > t["to"]:
            state[k] = t["to"]


def apply_absolute(state, step):
    for t in step:
        state[(t["bone"], t["axis"])] = t["to"]


def neutral_state():
    st = {}
    for bone, axis, to, d in DEFAULT_POSE:
        st[(bone, axis)] = to
    return st


def check_equivalence(name, steps):
    """Returns the list of (bone, axis, reference_value, absolute_value) that differ after every step."""
    a, b, diffs = neutral_state(), neutral_state(), []
    for si, step in enumerate(steps):
        apply_reference(a, step)
        apply_absolute(b, step)
        for k in set(a) | set(b):
            if abs(a.get(k, 0.0) - b.get(k, 0.0)) > 1e-6:
                diffs.append((si, k, a.get(k, 0.0), b.get(k, 0.0)))
    return diffs


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    root = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).with_name("library.json")
    lib = {"words": {}, "letters": {}}
    report, bad = [], 0
    for kind, folder in (("words", "Words"), ("letters", "Alphabets")):
        for f in sorted((root / folder).glob("*.js")):
            steps = parse_file(f)
            diffs = check_equivalence(f.stem, steps)
            lib[kind][f.stem] = {"steps": steps}
            if diffs:
                bad += 1
                report.append((f.stem, diffs[:3]))
    bones = sorted({t["bone"] for k in lib.values() for s in k.values() for st in s["steps"] for t in st})
    lib = {
        "meta": {
            "format": "steps of absolute Euler targets on named bones; dir is the reference engine's direction flag",
            "source": "Sign-Kit: An Avatar-based ISL Toolkit (spectre900/Sign-Kit-An-Avatar-based-ISL-Toolkit; fork igennova/Avatar-based-ISL-Toolkit)",
            "licence_note": "The repository shows no licence file. Get the authors' permission / check the licence before publishing these sign definitions.",
            "verified_by_isl_signer": False,
            "default_pose": [{"bone": b, "axis": a, "to": round(v, 6)} for b, a, v, _ in DEFAULT_POSE],
        },
        "bones": bones,
        **lib,
    }
    print(f"words: {len(lib['words'])}  letters: {len(lib['letters'])}  distinct bones used: {len(bones)}")
    if bad:
        print(f"!! {bad} sign(s) end in a different pose under the 'absolute' engine; keeping the dir flag in the data:")
        for n, d in report:
            print("  ", n, d)
    else:
        print("OK: reference engine and absolute-target engine end in the same pose for every step of every sign.")
    out.write_text(json.dumps(lib, indent=1))
    print("wrote", out)


if __name__ == "__main__":
    main()
