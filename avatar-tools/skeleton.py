"""
skeleton.py - the avatar's skeleton: Mixamo bone names / hierarchy, joint positions from avatar_spec.

Why Mixamo naming and an all-identity rest pose?
  The reference sign data (Sign-Kit style) addresses bones by name ("mixamorigRightHandIndex1") and sets
  Euler angles on them ("rotation z = PI/2").  Those numbers only mean the same thing on another skeleton if
    * the bones carry the same names, and
    * every bone's local axes start out aligned with the world axes (the Mixamo T-pose: rest rotation = identity,
      x = her left, y = up, z = forward).
  So every bone here has an identity rest rotation; only translations differ (they follow this avatar's body).

Coordinates: avatar_spec uses Blender-style axes (+Z up, the character faces -Y, her left is +X).
glTF/three.js use Y-up with the character facing +Z, so blender (x, y, z) -> gltf (x, z, -y).
"""
import numpy as np

import avatar_spec as S

PREFIX = "mixamorig:"
MIXAMO_NAMES = None  # filled lazily (the standard 67 Mixamo joints)


def to_gltf(p):
    p = np.asarray(p, float)
    return np.array([p[0], p[2], -p[1]])


def mirror_name(name):
    """LeftArm <-> RightArm, mixamorig:LeftHandIndex1 <-> mixamorig:RightHandIndex1."""
    if "Left" in name:
        return name.replace("Left", "Right")
    if "Right" in name:
        return name.replace("Right", "Left")
    if name.endswith("L"):
        return name[:-1] + "R"
    if name.endswith("R"):
        return name[:-1] + "L"
    return name


def build():
    """Returns an ordered list of joints: dict(name, parent, pos) in *Blender* coordinates (metres).
    Names carry the 'mixamorig:' prefix for the standard Mixamo joints."""
    spec = S.build_skeleton()
    short_to_full = {}
    out = []

    def full(short):
        if short in ("EyeL", "EyeR"):
            short = "LeftEye" if short == "EyeL" else "RightEye"
        custom = short.startswith(("Brow", "Ponytail"))
        return short if custom else PREFIX + short

    for b in spec:
        nm = full(b["name"])
        short_to_full[b["name"]] = nm
        out.append(dict(name=nm, parent=short_to_full.get(b["parent"]) if b["parent"] else None,
                        pos=np.array(b["head"], float), tail=np.array(b["tail"], float), kind=b["kind"]))
    by_name = {j["name"]: j for j in out}

    def add_end(name, parent, pos):
        out.append(dict(name=name, parent=parent, pos=np.array(pos, float), tail=np.array(pos, float), kind="end"))
        by_name[name] = out[-1]

    # Mixamo "4th" finger joints (the tips), HeadTop_End and Toe_End
    for side in ("Left", "Right"):
        for f in ("Thumb", "Index", "Middle", "Ring", "Pinky"):
            last = by_name[f"{PREFIX}{side}Hand{f}3"]
            add_end(f"{PREFIX}{side}Hand{f}4", last["name"], last["tail"])
        tb = by_name[f"{PREFIX}{side}ToeBase"]
        add_end(f"{PREFIX}{side}Toe_End", tb["name"], tb["tail"])
    head = by_name[PREFIX + "Head"]
    add_end(PREFIX + "HeadTop_End", head["name"], head["tail"])

    # parents must come before children
    order, seen = [], set()

    def visit(j):
        if j["name"] in seen:
            return
        if j["parent"]:
            visit(by_name[j["parent"]])
        seen.add(j["name"])
        order.append(j)

    for j in out:
        visit(j)
    return order


def mixamo_standard_names():
    """The 67 joints of a standard Mixamo skeleton (with fingers)."""
    names = ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "HeadTop_End", "LeftEye", "RightEye"]
    for side in ("Left", "Right"):
        names += [f"{side}Shoulder", f"{side}Arm", f"{side}ForeArm", f"{side}Hand"]
        for f in ("Thumb", "Index", "Middle", "Ring", "Pinky"):
            names += [f"{side}Hand{f}{i}" for i in (1, 2, 3, 4)]
    for side in ("Left", "Right"):
        names += [f"{side}UpLeg", f"{side}Leg", f"{side}Foot", f"{side}ToeBase", f"{side}Toe_End"]
    return [PREFIX + n for n in names]


if __name__ == "__main__":
    sk = build()
    have = {j["name"] for j in sk}
    std = mixamo_standard_names()
    missing = [n for n in std if n not in have]
    extra = [j["name"] for j in sk if j["name"] not in std]
    print(len(sk), "joints | standard Mixamo joints:", len(std), "| missing:", missing, "| extra:", extra)
