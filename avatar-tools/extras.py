"""
extras.py - the small details that make the avatar look like the character sheet:
eyes (white, big glossy iris, pupil, highlight), eyelid line, eyebrows, smile, blush, pearl earrings,
shirt collar, buttons, hair tie.

All of them are plain geometry (no textures) made from maths and attached rigidly to ONE bone, so they follow
the head / chest without any extra rigging.  Called by build_avatar.py:  extras.add_all(g, rig, scene, skin_idx, mat_idx, names)
Edit the numbers at the top of each function, re-run build_avatar.py, look at the result.

Coordinates: the same "Blender" world as avatar_spec.py (+Z up, the character faces -Y, her left = +X);
converted to glTF (x, z, -y) when a mesh is written.
"""
import numpy as np

import avatar_spec as S
import skinning as SKN

C = S.COLORS


# ----------------------------------------------------------------------------------------------- geometry kit
def uv_sphere(center, radii, rot=None, nu=28, nv=18):
    """Ellipsoid mesh.  rot (3x3) turns it about its centre.  Returns (verts, faces)."""
    v = np.linspace(0, np.pi, nv)
    u = np.linspace(0, 2 * np.pi, nu, endpoint=False)
    uu, vv = np.meshgrid(u, v)
    pts = np.stack([np.sin(vv) * np.cos(uu), np.sin(vv) * np.sin(uu), np.cos(vv)], axis=-1).reshape(-1, 3) * np.asarray(radii)
    if rot is not None:
        pts = pts @ np.asarray(rot).T
    pts = pts + np.asarray(center)
    faces = []
    for j in range(nv - 1):
        for i in range(nu):
            a = j * nu + i
            b = j * nu + (i + 1) % nu
            c = (j + 1) * nu + i
            d = (j + 1) * nu + (i + 1) % nu
            faces += [[a, c, b], [b, c, d]]
    return pts, np.array(faces, np.int32)


def tube(points, radius, sides=10, squash=1.0, up=(0, 0, 1)):
    """Tube along a polyline.  radius: scalar or per-point array.  Ends are closed by shrinking the radius to 0
    over one extra ring.  squash<1 flattens the cross-section along `up`-ish direction (a ribbon)."""
    P = np.asarray(points, float)
    n = len(P)
    r = np.broadcast_to(np.asarray(radius, float), (n,)).copy()
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
    up = np.asarray(up, float)
    rings = []
    for k in range(n):
        N = np.cross(T[k], up)
        if np.linalg.norm(N) < 1e-6:
            N = np.cross(T[k], [1, 0, 0])
        N /= np.linalg.norm(N)
        B = np.cross(T[k], N)
        B /= np.linalg.norm(B)
        ang = np.linspace(0, 2 * np.pi, sides, endpoint=False)
        ring = P[k] + r[k] * (np.cos(ang)[:, None] * N + squash * np.sin(ang)[:, None] * B)
        rings.append(ring)
    verts = [P[0]] + [x for ring in rings for x in ring] + [P[-1]]
    faces = []
    for i in range(sides):
        faces.append([0, 1 + (i + 1) % sides, 1 + i])
    for k in range(n - 1):
        for i in range(sides):
            a = 1 + k * sides + i
            b = 1 + k * sides + (i + 1) % sides
            c = 1 + (k + 1) * sides + i
            d = 1 + (k + 1) * sides + (i + 1) % sides
            faces += [[a, b, c], [b, d, c]]
    last = 1 + (n - 1) * sides
    end = len(verts) - 1
    for i in range(sides):
        faces.append([end, last + i, last + (i + 1) % sides])
    return np.array(verts), np.array(faces, np.int32)


def merge(parts):
    vs, fs, off = [], [], 0
    for v, f in parts:
        vs.append(v)
        fs.append(f + off)
        off += len(v)
    return np.vstack(vs), np.vstack(fs)


def rot_from_to(a, b):
    a = np.asarray(a, float) / np.linalg.norm(a)
    b = np.asarray(b, float) / np.linalg.norm(b)
    v = np.cross(a, b)
    c = float(a @ b)
    if np.linalg.norm(v) < 1e-9:
        return np.eye(3) if c > 0 else np.diag([1, -1, -1])
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * (1.0 / (1.0 + c))


def normals(v, f):
    n = np.zeros_like(v)
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for k in range(3):
        np.add.at(n, f[:, k], fn)
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def orient_outward(v, f, inside):
    """Make triangle winding face away from `inside` (a point in the middle of the shape)."""
    fc = v[f].mean(axis=1)
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    bad = (np.einsum("ij,ij->i", fn, fc - inside) < 0)
    f = f.copy()
    f[bad] = f[bad][:, ::-1]
    return f


# ----------------------------------------------------------------------------------------------- face curves
def head_pt(x, z, out=0.0015):
    """World point on the face surface at head-space (x, z), pushed `out` metres forward (towards -y)."""
    y = S.surface_y_front(x, z)
    p = S.h2w([x, y, z])
    return p + np.array([0.0, -out, 0.0])


def face_curve(xs, zs, out=0.0015):
    return np.array([head_pt(x, z, out) for x, z in zip(xs, zs)])


def ear_point(sign, z_head):
    """Head-space search along x for the outside of the ear at height z (returns WORLD point)."""
    lo, hi = 0.02, 0.20
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        d = S.sdf_head_h(np.array([[sign * mid, 0.012, z_head]]))[0]
        if d > 0:
            hi = mid
        else:
            lo = mid
    return S.h2w([sign * 0.5 * (lo + hi), 0.012, z_head])


def shirt_front_y(x, z):
    lo, hi = -0.25, 0.0
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        d = S.sdf_shirt(np.array([[x, mid, z]]))[0]
        if d > 0:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


# ----------------------------------------------------------------------------------------------- builders
def face_parts():
    """-> dict material_key -> list of (verts, faces) attached to the Head bone."""
    # eyes, lashes and eyebrows are built per side so they can follow their own bones (eye bone = blink, brow bone = raise / lower)
    out = {"lip": [], "blush": [], "earring": []}
    for sd in ("L", "R"):
        for k in ("eye_white", "iris", "pupil", "highlight", "lash", "browline"):
            out[f"{k}_{sd}"] = []
    lm = S.face_landmarks()
    for side, sgn in (("L", 1), ("R", -1)):
        E = lm["eye" + side]
        n = S.surface_normal(E)
        n = n / np.linalg.norm(n)
        R = rot_from_to([0, -1, 0], n)
        # --- eyeball: white, big iris, pupil, highlight (ellipsoids whose short axis points out of the face)
        W = 0.0215 * 1.0, 0.0105, 0.0262          # half width, half depth, half height
        centre = E - n * 0.0035
        out["eye_white_" + side].append(uv_sphere(centre, W, R))
        ic = centre + n * 0.0040
        out["iris_" + side].append(uv_sphere(ic - [0, 0, 0.0006], (0.0172, 0.0098, 0.0212), R))
        out["pupil_" + side].append(uv_sphere(ic + n * 0.0027 - [0, 0, 0.0006], (0.0106, 0.0075, 0.0128), R))
        hl = ic + n * 0.0062 + R @ np.array([-sgn * 0.0068, 0, 0.0092])
        out["highlight_" + side].append(uv_sphere(hl, (0.0042, 0.0030, 0.0042), R))
        hl2 = ic + n * 0.0058 + R @ np.array([sgn * 0.0070, 0, -0.0085])
        out["highlight_" + side].append(uv_sphere(hl2, (0.0022, 0.0018, 0.0022), R))
        # --- upper lid line / lashes: an arc over the top of the eye, thicker at the outer corner
        ex = S.EYE_X * sgn
        xs = ex + sgn * np.linspace(-0.0205, 0.0215, 11) / S.HEAD_S
        zs = S.EYE_Z + (0.0235 - 0.030 * ((xs - ex) / (0.021 / S.HEAD_S)) ** 2 * 0.55) / S.HEAD_S
        arc = face_curve(xs, zs, out=0.0132)
        rad = 0.0021 + 0.0017 * np.clip((sgn * (xs - ex)) / (0.021 / S.HEAD_S), 0, 1) ** 1.5
        rad[0] *= 0.5
        out["lash_" + side].append(tube(arc, rad, 8, squash=0.8))
        # --- eyebrow: a soft arch
        bx = S.EYE_X * 1.05 * sgn
        t = np.linspace(-1, 1, 12)
        xs = bx + sgn * t * 0.0185 / S.HEAD_S * 1.0
        zs = S.EYE_Z + (0.0405 + 0.0050 * (1 - t ** 2) - 0.0030 * np.clip(sgn * 0 + t, 0, 1)) / S.HEAD_S
        arc = face_curve(xs, zs, out=0.0016)
        rad = 0.0026 * (1 - 0.55 * np.abs(t) ** 2.2) + 0.0006
        out["browline_" + side].append(tube(arc, rad, 8, squash=0.7))
        # --- blush
        cx = 0.058 * sgn
        cz = 1.425
        bc = head_pt(cx, cz, out=-0.0002)
        nb = S.surface_normal(bc)
        out["blush"].append(uv_sphere(bc, (0.0190, 0.0016, 0.0120), rot_from_to([0, -1, 0], nb)))
    # --- smile
    t = np.linspace(-1, 1, 17)
    xs = t * 0.0235
    zs = 1.3935 + 0.0075 * t ** 2 - 0.0020
    arc = face_curve(xs, zs, out=0.0010)
    rad = 0.0030 * (1 - 0.75 * np.abs(t) ** 3) + 0.0004
    out["lip"].append(tube(arc, rad, 8, squash=0.8))
    # lower lip (a little fuller), upper lip line is the smile itself
    xs = t[3:-3] * 0.0150
    zs = 1.3850 + 0.0030 * t[3:-3] ** 2
    arc = face_curve(xs, zs, out=0.0006)
    rad = 0.0034 * (1 - 0.8 * np.abs(t[3:-3]) ** 3) + 0.0004
    out["lip"].append(tube(arc, rad, 8, squash=0.7))
    # --- pearl earrings
    for sgn in (1, -1):
        lobe = ear_point(sgn, 1.452)
        out["earring"].append(uv_sphere(lobe + np.array([sgn * 0.0045, 0.002, -0.0125]), (0.0072, 0.0072, 0.0072)))
        out["earring"].append(uv_sphere(lobe + np.array([sgn * 0.0020, 0.002, -0.0050]), (0.0028, 0.0028, 0.0028)))
    return out


def collar_parts():
    """Shirt collar (two wings around the neck) + placket buttons.  -> (collar parts, button parts)."""
    cx, cy = 0.0, 0.012
    parts = []
    # collar band around the back of the neck, then each wing down the V opening
    for sgn in (1, -1):
        pts = []
        for a in np.linspace(0.0, 1.0, 14):               # from the centre back round to the front side
            th = np.pi * (1.0 - a * 0.80)                  # angle measured from the FRONT: pi = back, 0.2pi = front-ish
            r = 0.0545 + 0.004 * a
            x = sgn * r * np.sin(th) * 0.92
            y = cy + r * 0.95 * np.cos(th) * -1.0 * -1.0
            y = cy + r * np.cos(th) * 0.95
            z = 1.320 - 0.010 * a ** 1.5 + 0.004 * (1 - a)
            pts.append([x, y, z])
        # wing: from the front-side point down along the V edge
        x0, y0, z0 = pts[-1]
        for a in np.linspace(0.12, 1.0, 7):
            pts.append([sgn * (0.0455 - 0.010 * a), y0 - 0.050 * a - 0.005, z0 - 0.088 * a])
        pts = np.array(pts)
        rad = np.concatenate([np.full(14, 0.0105), np.linspace(0.0115, 0.0070, 7)])
        parts.append(tube(pts, rad, 10, squash=0.45, up=(0, 0, 1)))
    buttons = []
    for z in (1.185, 1.115, 1.045):
        y = shirt_front_y(0.0, z)
        buttons.append(uv_sphere([0.0, y - 0.0005, z], (0.0058, 0.0030, 0.0058)))
    return parts, buttons


def hair_tie_parts():
    """A small band where the ponytail leaves the head."""
    p1 = np.array(S.build_skeleton_dict()["Ponytail1"]["head"]) if hasattr(S, "build_skeleton_dict") else None
    return p1


# ----------------------------------------------------------------------------------------------- entry
def add_all(g, rig, scene, skin_idx, mat_idx, names):
    bone_index = {n: i for i, n in enumerate(names)}
    head_b, chest_b, spine1_b = rig.full("Head"), rig.full("Spine2"), rig.full("Spine1")

    def put(name, vf, bone, mat, inside=None):
        v, f = vf
        if inside is not None:
            f = orient_outward(v, f, np.asarray(inside))
        wd = {bone: np.ones(len(v))}
        joints, weights = SKN.to_arrays(wd, bone_index, len(v))
        pos_g = np.stack([v[:, 0], v[:, 2], -v[:, 1]], axis=1)
        nrm_g = normals(pos_g, f)
        mesh = g.mesh(name, pos_g, nrm_g, f, mat_idx[name.split(":")[0]] if ":" in name else mat_idx[mat], joints, weights)
        scene.append(g.node(name.replace(":", "_"), mesh=mesh, skin=skin_idx))

    mat_idx["eye_white"] = g.material("eye_white", C["eye_white"], 0.12)
    mat_idx["iris"] = g.material("iris", C["iris"], 0.10)
    mat_idx["pupil"] = g.material("pupil", C["pupil"], 0.08)
    mat_idx["highlight"] = g.material("highlight", "#FFFFFF", 0.05, emissive="#FFFFFF")
    mat_idx["brow"] = g.material("brow", C["brow"], 0.6)
    mat_idx["lash"] = mat_idx["brow"]; mat_idx["browline"] = mat_idx["brow"]
    mat_idx["lip"] = g.material("lip", C["lip"], 0.45)
    mat_idx["blush"] = g.material("blush", "#E78F86", 0.9, double_sided=True, alpha=0.20)
    mat_idx["earring"] = g.material("earring", C["earring"], 0.22)
    mat_idx["button"] = g.material("button", C["button"], 0.5)
    mat_idx["shirt"] = mat_idx.get("shirt", g.material("shirt", C["shirt"], 0.85))

    fp = face_parts()
    for key, items in fp.items():
        if not items:
            continue
        v, f = merge(items)
        base, _, side = key.rpartition("_")
        if side in ("L", "R") and base in ("eye_white", "iris", "pupil", "highlight", "lash"):
            bone = rig.full("LeftEye" if side == "L" else "RightEye")       # follows the eye bone: blinks when the bone is squashed
        elif side in ("L", "R") and base == "browline":
            bone = rig.full("Brow" + side)      # follows the brow bone: raised / lowered
        else:
            bone, base = head_b, key
        put("face_" + key, (v, f), bone, base)

    collar, buttons = collar_parts()
    put("collar", merge(collar), chest_b, "shirt")
    put("buttons", merge(buttons), spine1_b, "button")
    print("extras: eyes, brows, smile, blush, earrings, collar, buttons added")
