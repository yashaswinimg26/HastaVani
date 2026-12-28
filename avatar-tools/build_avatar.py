"""
build_avatar.py - assemble avatar.glb: meshes + Mixamo-compatible skeleton + skin weights.

Run (plain Python, no Blender):
    pip install -r requirements.txt
    python gen_meshes.py            # body shapes -> cache/parts.npz        (a few seconds)
    python build_avatar.py          # -> ../frontend/public/models/avatar.glb

It never overwrites a different file by accident: the output path is printed, and an existing avatar.glb is
only replaced when you pass --force.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import avatar_spec as S  # noqa: E402
import skeleton as SK  # noqa: E402
import skinning as SKN  # noqa: E402
from glb_writer import GLB  # noqa: E402

PARTS_NPZ = HERE / "cache" / "parts.npz"
DEFAULT_OUT = HERE.parent / "frontend" / "public" / "models" / "avatar.glb"
P = SK.PREFIX


# ------------------------------------------------------------------------------------------ mesh helpers
def decimate(v, f, target_tris):
    import fast_simplification
    if target_tris >= len(f):
        return v.astype(np.float32), f.astype(np.int32)
    red = 1.0 - target_tris / len(f)
    v2, f2 = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_reduction=red, agg=5)
    return v2.astype(np.float32), f2.astype(np.int32)


def vertex_normals(v, f):
    n = np.zeros_like(v, dtype=np.float64)
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    fn = np.cross(b - a, c - a)  # area-weighted
    for k in range(3):
        np.add.at(n, f[:, k], fn)
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    ln[ln == 0] = 1
    return (n / ln).astype(np.float32)


def mirror(v, f):
    v2 = v.copy()
    v2[:, 0] *= -1
    return v2, f[:, ::-1].copy()


# ------------------------------------------------------------------------------------------ skeleton helpers
class Rig:
    def __init__(self):
        self.joints = SK.build()
        self.by = {j["name"]: j for j in self.joints}
        self.index = {j["name"]: i for i, j in enumerate(self.joints)}

    def pos(self, short):
        return self.by[P + short]["pos"] if (P + short) in self.by else self.by[short]["pos"]

    def tail(self, short):
        return self.by[P + short]["tail"] if (P + short) in self.by else self.by[short]["tail"]

    def full(self, short):
        return P + short if (P + short) in self.by else short


def weights_for(rig, part, V):
    """Skin weights for vertices V (Blender coords) of a LEFT-side or centre part.
    Returns dict full_bone_name -> (N,) array (not yet limited to 4 influences)."""
    pos, tail, F = rig.pos, rig.tail, rig.full
    n = len(V)
    one = np.ones(n)

    spine_J = np.array([pos("Hips"), pos("Spine"), pos("Spine1"), pos("Spine2"), pos("Neck"), pos("Head"), tail("Head")])
    spine_B = [F(b) for b in ("Hips", "Spine", "Spine1", "Spine2", "Neck", "Head")]

    def spine_w(blend=0.5):
        w, _, _ = SKN.chain_weights(V, spine_J, spine_B, blend=blend)
        return w

    def arm_chain(side):
        J = np.array([pos(f"{side}Shoulder"), pos(f"{side}Arm"), pos(f"{side}ForeArm"), pos(f"{side}Hand"), tail(f"{side}Hand")])
        B = [F(f"{side}{b}") for b in ("Shoulder", "Arm", "ForeArm", "Hand")]
        return J, B

    def leg_chain(side):
        J = np.array([pos(f"{side}UpLeg"), pos(f"{side}Leg"), pos(f"{side}Foot"), pos(f"{side}ToeBase")])
        B = [F(f"{side}{b}") for b in ("UpLeg", "Leg", "Foot")]
        return J, B

    if part in ("chest",):
        return spine_w(0.45)

    if part == "head":
        return spine_w(0.45)

    if part == "arm_L":
        side = "Left"
        J, B = arm_chain(side)
        W, _, _ = SKN.chain_weights(V, J, B, blend=0.4)
        hand_x0 = pos(f"{side}Hand")[0] - 0.012          # from here on a vertex may belong to a finger
        knuckle_x = pos(f"{side}HandIndex1")[0]
        # candidate finger chains
        cands = []   # (name, joints, bones, radius)
        for f in ("Index", "Middle", "Ring", "Pinky"):
            Jf = np.array([pos(f"{side}Hand{f}1"), pos(f"{side}Hand{f}2"), pos(f"{side}Hand{f}3"), pos(f"{side}Hand{f}4")])
            Bf = [F(f"{side}Hand{f}{i}") for i in (1, 2, 3)]
            cands.append((f, Jf, Bf, S.FINGER_SPECS[f][3]))
        Jt = np.array([pos(f"{side}HandThumb1"), pos(f"{side}HandThumb2"), pos(f"{side}HandThumb3"), pos(f"{side}HandThumb4")])
        Bt = [F(f"{side}HandThumb{i}") for i in (1, 2, 3)]
        cands.append(("Thumb", Jt, Bt, S.THUMB["radius"]))

        hand_bone = F(f"{side}Hand")
        # normalised distance of every vertex to every finger polyline and to the palm axis
        nd = np.full((n, len(cands)), np.inf)
        for k, (_, Jf, _, rad) in enumerate(cands):
            _, d = SKN.project_on_polyline(V, Jf)
            nd[:, k] = d / rad
        palm_a, palm_b = pos(f"{side}Hand"), np.array([knuckle_x, pos(f"{side}Hand")[1], pos(f"{side}Hand")[2]])
        _, dpalm = SKN.project_on_polyline(V, np.array([palm_a, palm_b]))
        in_hand_zone = V[:, 0] > hand_x0
        best = nd.argmin(axis=1)
        best_nd = nd[np.arange(n), best]
        # SOFT finger membership (hard on/off made jagged "sawtooth" edges at the palm/finger boundary):
        # 1 close to a finger axis, fading to 0 between 1.7 and 2.7 radii; also fades in along x at the wrist.
        x_in = SKN.smoothstep(hand_x0, hand_x0 + 0.018, V[:, 0])
        thumb_k = len(cands) - 1
        lo = np.where(best == thumb_k, 1.9, 1.7)
        hi = np.where(best == thumb_k, 3.0, 2.7)
        mask = x_in * (1.0 - SKN.smoothstep(lo, hi, best_nd))
        arm_hand = W.get(hand_bone, np.zeros(n)).copy()
        for k, (name, Jf, Bf, rad) in enumerate(cands):
            sel = (best == k) & (mask > 1e-4)
            if not sel.any():
                continue
            m = mask[sel]
            wf, _, _ = SKN.chain_weights(V[sel], Jf, Bf, blend=0.45, parent_ramp=0.010, extend_start=True)
            hand_part = wf.pop(None)
            for b in list(W):                      # arm-chain bones fade out by the membership
                if b not in Bf and b != hand_bone:
                    W[b][sel] *= (1.0 - m)
            for b, w in wf.items():
                arr = W.setdefault(b, np.zeros(n))
                arr[sel] = m * w
            W.setdefault(hand_bone, np.zeros(n))[sel] = (1.0 - m) * arm_hand[sel] + m * hand_part
        return W

    if part == "shirt":
        out = {}
        Wt = spine_w(0.45)
        ax = np.abs(V[:, 0])
        m = SKN.smoothstep(0.13, 0.20, ax)
        for sgn, side in ((1, "Left"), (-1, "Right")):
            J, B = arm_chain(side)
            J = J.copy()
            if side == "Right":
                J[:, 0] *= 1.0   # right-arm joints already have negative x
            Wa, _, _ = SKN.chain_weights(V, J, B, blend=0.4)
            mask = (np.sign(V[:, 0] + 1e-9) == sgn).astype(float)
            out = SKN.combine((out, 1.0), (Wa, m * mask))
        out = SKN.combine((out, 1.0), (Wt, 1.0 - m))
        return out

    if part == "jeans":
        out = {}
        Wt = spine_w(0.45)
        z = V[:, 2]
        legm = 1.0 - SKN.smoothstep(0.76, 0.88, z)             # 1 below the hips, 0 at the waist
        wl = SKN.smoothstep(-0.02, 0.02, V[:, 0])             # 1 = left leg, 0 = right leg
        for side, fac in (("Left", wl), ("Right", 1.0 - wl)):
            J, B = leg_chain(side)
            Wl, _, _ = SKN.chain_weights(V, J, B, blend=0.4)
            out = SKN.combine((out, 1.0), (Wl, legm * fac))
        out = SKN.combine((out, 1.0), (Wt, 1.0 - legm))
        return out

    if part in ("shoe_L", "sole_L"):
        side = "Left"
        J = np.array([pos(f"{side}Foot"), pos(f"{side}ToeBase"), tail(f"{side}ToeBase")])
        B = [F(f"{side}Foot"), F(f"{side}ToeBase")]
        W, _, _ = SKN.chain_weights(V, J, B, blend=0.5)
        return W

    if part == "hair":
        Jp = np.array([pos("Ponytail1"), pos("Ponytail2"), pos("Ponytail3"), tail("Ponytail3")])
        Bp = [F("Ponytail1"), F("Ponytail2"), F("Ponytail3")]
        W, _, _ = SKN.chain_weights(V, Jp, Bp, blend=0.45, parent_ramp=0.05, extend_start=True)
        head = W.pop(None)
        W[F("Head")] = head
        # the cap on the head (above the ponytail root) is rigid on the head
        cap = V[:, 2] > 1.40
        for b in list(W):
            if b != F("Head"):
                W[b] = np.where(cap, 0.0, W[b])
        W[F("Head")] = np.where(cap, 1.0, W[F("Head")])
        return W

    raise KeyError(part)


def rename_to_right(wd):
    return {SK.mirror_name(b): w for b, w in wd.items()}


# ------------------------------------------------------------------------------------------ main
PART_TABLE = [
    # name,    source key,  target tris, material key, mirrored-from
    ("head",    "head",   14000, "skin",  None),
    ("chest",   "chest",   3500, "skin",  None),
    ("arm_L",   "arm_L",  17000, "skin",  None),
    ("arm_R",   None,     0,     "skin",  "arm_L"),
    ("shirt",   "shirt",  17000, "shirt", None),
    ("jeans",   "jeans",  15000, "jeans", None),
    ("shoe_L",  "shoe_L",  5500, "shoe",  None),
    ("shoe_R",  None,     0,     "shoe",  "shoe_L"),
    ("sole_L",  "sole_L",  3000, "sole",  None),
    ("sole_R",  None,     0,     "sole",  "sole_L"),
    ("hair",    "hair",   11000, "hair",  None),
]

MATERIALS = {
    "skin": ("skin", S.COLORS["skin"], 0.72, 0.0),
    "shirt": ("shirt", S.COLORS["shirt"], 0.85, 0.0),
    "jeans": ("jeans", S.COLORS["jeans"], 0.92, 0.0),
    "shoe": ("shoe", S.COLORS["shoe"], 0.55, 0.0),
    "sole": ("sole", S.COLORS["sole"], 0.65, 0.0),
    "hair": ("hair", S.COLORS["hair"], 0.42, 0.0),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--force", action="store_true", help="replace an existing avatar.glb")
    ap.add_argument("--no-extras", action="store_true", help="skip face / collar / detail meshes")
    args = ap.parse_args()
    out = Path(args.out)
    if out.exists() and not args.force:
        sys.exit(f"{out} already exists. Re-run with --force to replace it (nothing was changed).")
    if not PARTS_NPZ.exists():
        sys.exit("cache/parts.npz is missing. Run:  python gen_meshes.py")

    t0 = time.time()
    rig = Rig()
    parts = np.load(PARTS_NPZ)
    g = GLB()
    names = [j["name"] for j in rig.joints]

    # ---- skeleton nodes (identity rotations; translations only) -------------------------------------
    gl_pos = {j["name"]: SK.to_gltf(j["pos"]) for j in rig.joints}
    node_of = {}
    children = {n: [] for n in names}
    for j in rig.joints:
        if j["parent"]:
            children[j["parent"]].append(j["name"])

    def make(name):
        j = rig.by[name]
        local = gl_pos[name] - (gl_pos[j["parent"]] if j["parent"] else np.zeros(3))
        kids = [make(c) for c in children[name]]
        idx = g.node(name, translation=local, children=kids or None)
        node_of[name] = idx
        return idx

    root_hips = make(P + "Hips")
    armature = g.node("Armature", children=[root_hips])
    joint_nodes = [node_of[n] for n in names]
    ibm = []
    for n in names:
        m = np.eye(4)
        m[:3, 3] = -gl_pos[n]
        ibm.append(m.T.reshape(-1))            # glTF is column-major
    skin_idx = g.skin(joint_nodes, np.array(ibm))

    # ---- meshes -----------------------------------------------------------------------------------------
    mat_idx = {k: g.material(*MATERIALS[k]) for k in MATERIALS}
    built = {}
    report = {"parts": {}, "bones": len(names)}
    scene = [armature]
    for name, src, target, mat, mirror_of in PART_TABLE:
        if mirror_of is None:
            v, f = parts[src + "_v"], parts[src + "_f"]
            v, f = decimate(v, f, target)
            wd = weights_for(rig, name, v.astype(float))
            built[name] = (v, f, wd)
        else:
            v0, f0, wd0 = built[mirror_of]
            v, f = mirror(v0, f0)
            wd = rename_to_right(wd0)
            built[name] = (v, f, wd)
        bone_index = {n: i for i, n in enumerate(names)}
        joints, weights = SKN.to_arrays(wd, bone_index, len(v))
        pos_g = np.stack([v[:, 0], v[:, 2], -v[:, 1]], axis=1)
        nrm_g = vertex_normals(pos_g, f)
        mesh = g.mesh(name, pos_g, nrm_g, f, mat_idx[mat], joints, weights)
        scene.append(g.node(name, mesh=mesh, skin=skin_idx))
        report["parts"][name] = {"verts": int(len(v)), "tris": int(len(f))}

    if not args.no_extras:
        try:
            import extras
            extras.add_all(g, rig, scene, skin_idx, mat_idx, names)
        except ImportError:
            print("(no extras.py yet: face / collar / details skipped)")

    out.parent.mkdir(parents=True, exist_ok=True)
    size = g.save(str(out), scene)
    report["tris"] = int(sum(p["tris"] for p in report["parts"].values()))
    report["bytes"] = int(size)
    (HERE / "cache" / "avatar_report.json").write_text(json.dumps(report, indent=1))
    print(f"wrote {out}  {size/1e6:.1f} MB, {report['tris']} triangles, {len(names)} bones, {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
