"""
avatar_spec.py - single source of truth for the ISL avatar.

Dimensions, colours, skeleton (Mixamo-style names + a few extras) and the organic shapes
(signed-distance fields) all live here.  Pure numpy: no Blender, no scikit-image, so it can be
imported by gen_meshes.py (plain Python), by the Blender scripts, and by tests.

Coordinates are Blender world coordinates, metres:  +Z up, character faces -Y, her LEFT is +X.
The T-pose has arms along +/-X.
"""
import math

import numpy as np

PREFIX = "mixamorig:"          # Mixamo naming. three.js removes the ':' when loading, giving mixamorigLeftArm
HEIGHT = 1.70

COLORS = {
    "skin":     "#EBB48F",
    "shirt":    "#1A1A1D",
    "jeans":    "#6F97C9",
    "shoe":     "#F6F6F4",
    "sole":     "#E6E6E1",
    "hair":     "#2B1C16",
    "eye_white": "#FFFFFF",
    "iris":     "#6A3F26",
    "pupil":    "#0C0C0D",
    "brow":     "#2B1C16",
    "lip":      "#B9544C",
    "earring":  "#EADFC2",
    "button":   "#3A3A3F",
}

# ----------------------------------------------------------------------------------------------
# SDF helpers (all take P of shape (N,3) and return (N,) signed distances, negative inside)
# ----------------------------------------------------------------------------------------------


def _v(*a):
    return np.array(a, dtype=float)


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b * (1 - h) + a * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


def ellipsoid(P, c, r):
    c, r = np.asarray(c, float), np.asarray(r, float)
    q = (P - c) / r
    k0 = np.linalg.norm(q, axis=1)
    k1 = np.linalg.norm(q / r, axis=1)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-9)


def capsule(P, a, b, ra, rb=None, su=1.0, sv=1.0, up=(0, 0, 1)):
    """Round cone from a to b (radius ra->rb) with an optional elliptical cross-section.
    su scales the cross-section along the 'up'-derived axis, sv along the other one."""
    rb = ra if rb is None else rb
    a, b = np.asarray(a, float), np.asarray(b, float)
    ba = b - a
    L2 = float(ba @ ba)
    pa = P - a
    t = np.clip((pa @ ba) / L2, 0.0, 1.0)
    c = a + t[:, None] * ba
    r = ra + (rb - ra) * t
    v = P - c
    if su == 1.0 and sv == 1.0:
        return np.linalg.norm(v, axis=1) - r
    ax = ba / math.sqrt(L2)
    e1 = np.asarray(up, float)
    e1 = e1 - (e1 @ ax) * ax
    if np.linalg.norm(e1) < 1e-6:
        e1 = np.array([1.0, 0, 0]) - ax[0] * ax
    e1 = e1 / np.linalg.norm(e1)
    e2 = np.cross(ax, e1)
    x, y, z = v @ e1, v @ e2, v @ ax
    q = np.sqrt((x / su) ** 2 + (y / sv) ** 2 + z ** 2)
    return (q - r) * min(su, sv, 1.0)


def capsule_chain(P, pts, radii, k=0.0):
    d = None
    for i in range(len(pts) - 1):
        di = capsule(P, pts[i], pts[i + 1], radii[i], radii[i + 1])
        d = di if d is None else smin(d, di, k)
    return d


def loft(P, axis, secs, rounding=0.0):
    """Elliptical loft along a world axis.
    secs: list of (s, cu, cv, hu, hv); (u, v) are the other two axes in cyclic order.
    The solid is flat-capped at the first/last section."""
    ax = {"x": 0, "y": 1, "z": 2}[axis]
    u_i, v_i = (ax + 1) % 3, (ax + 2) % 3
    s = P[:, ax]
    S = np.array([q[0] for q in secs])
    cu = np.interp(s, S, [q[1] for q in secs])
    cv = np.interp(s, S, [q[2] for q in secs])
    hu = np.interp(s, S, [q[3] for q in secs])
    hv = np.interp(s, S, [q[4] for q in secs])
    f = np.sqrt(((P[:, u_i] - cu) / hu) ** 2 + ((P[:, v_i] - cv) / hv) ** 2) - 1.0
    dxy = f * np.minimum(hu, hv)
    ds = np.maximum(S[0] - s, s - S[-1])
    d = np.hypot(np.maximum(dxy, 0), np.maximum(ds, 0)) + np.minimum(np.maximum(dxy, ds), 0)
    return d - rounding


def offset_secs(secs, t):
    return [(s, cu, cv, hu + t, hv + t) for (s, cu, cv, hu, hv) in secs]


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def mirror_x(P):
    Q = P.copy()
    Q[:, 0] = np.abs(Q[:, 0])
    return Q


# ----------------------------------------------------------------------------------------------
# Shapes
# ----------------------------------------------------------------------------------------------
TORSO_CORE = [  # (z, cu=x, cv=y, hu, hv)
    (0.78, 0.0, 0.000, 0.132, 0.096),
    (0.88, 0.0, 0.000, 0.134, 0.098),
    (0.99, 0.0, 0.000, 0.106, 0.078),
    (1.08, 0.0, -0.002, 0.114, 0.084),
    (1.15, 0.0, -0.006, 0.122, 0.092),
    (1.22, 0.0, -0.004, 0.128, 0.084),
    (1.265, 0.0, 0.000, 0.134, 0.072),
    (1.290, 0.0, 0.004, 0.098, 0.056),
    (1.310, 0.0, 0.010, 0.052, 0.050),
]

# ---- head: everything about the head, face and hair is designed in "head space" (the original, natural-size
# head) and then scaled up by HEAD_S about the neck, because the character sheet has a big, cute, Pixar-style
# head.  h2w / w2h convert between the two; the neck stays in world space so it does not get fat.
HEAD_S = 1.27
HEAD_PIV_SPACE = _v(0.0, 0.012, 1.335)     # point of the head-space head that sits on the neck ...
HEAD_PIV_WORLD = _v(0.0, 0.012, 1.355)     # ... and where it lands in the world (a little higher: longer neck)


def h2w(p):
    """head space -> world (works for one point (3,) or many (N,3))."""
    return HEAD_PIV_WORLD + HEAD_S * (np.asarray(p, float) - HEAD_PIV_SPACE)


def w2h(P):
    return HEAD_PIV_SPACE + (np.asarray(P, float) - HEAD_PIV_WORLD) / HEAD_S


# head ellipsoids (head space): (centre, radii)
CRANIUM = (_v(0.0, 0.006, 1.485), _v(0.086, 0.096, 0.121))
CHEEK = (_v(0.0, -0.016, 1.428), _v(0.080, 0.084, 0.078))
CHIN = (_v(0.0, -0.045, 1.382), _v(0.034, 0.036, 0.031))
NECK_SECS = [(1.20, 0.0, 0.014, 0.034, 0.038), (1.40, 0.0, 0.014, 0.034, 0.038), (1.46, 0.0, 0.014, 0.034, 0.038)]


def head_shape(P):
    d = ellipsoid(P, *CRANIUM)
    d = smin(d, ellipsoid(P, *CHEEK), 0.035)
    d = smin(d, ellipsoid(P, *CHIN), 0.030)
    return d


def sdf_head_h(P):
    """Skull + ears + nose in HEAD space (no neck)."""
    d = head_shape(P)
    Q = mirror_x(P)
    ear = ellipsoid(Q, _v(0.087, 0.008, 1.470), _v(0.009, 0.0165, 0.023))
    d = smin(d, ear, 0.008)
    nose = ellipsoid(P, _v(0.0, -0.094, 1.442), _v(0.0105, 0.013, 0.0145))
    d = smin(d, nose, 0.012)
    return d


def sdf_head_skin(P):
    """Head (scaled) + neck, in WORLD space."""
    d = HEAD_S * sdf_head_h(w2h(P))
    return smin(d, loft(P, "z", NECK_SECS), 0.025)


def sdf_chest_skin(P):
    return loft(P, "z", [s for s in TORSO_CORE if s[0] >= 1.10], rounding=0.0)


# --- arm (left; mirror for right) -----------------------------------------------------------
ARM_Z = 1.265
SHOULDER_X, ELBOW_X, WRIST_X, KNUCKLE_X = 0.14, 0.405, 0.635, 0.723

FINGER_SPECS = {
    # name: (knuckle_y, spread_deg, segment lengths, radius)
    # spread is 0 on purpose: in the Mixamo rig that the reference sign data was authored on, all four
    # fingers run parallel to the hand's x axis, and signs rotate them about fixed axes.
    "Index":  (-0.030, 0.0, (0.034, 0.021, 0.018), 0.0076),
    "Middle": (-0.010, 0.0, (0.038, 0.024, 0.019), 0.0079),
    "Ring":   (0.010, 0.0, (0.035, 0.022, 0.018), 0.0074),
    "Pinky":  (0.029, 0.0, (0.028, 0.017, 0.015), 0.0066),
}
FINGER_BASE_X = {"Index": 0.720, "Middle": 0.723, "Ring": 0.719, "Pinky": 0.710}
THUMB = dict(base=(0.661, -0.022, 1.254),
             dirs=((0.715, -0.567, -0.409), (0.775, -0.448, -0.448), (0.775, -0.447, -0.447)),
             lengths=(0.040, 0.032, 0.027), radius=0.0088)


def finger_points(name):
    """Joint positions [base, j2, j3, tip] for a left-hand finger (T-pose, palm down)."""
    y0, spread, lens, _ = FINGER_SPECS[name]
    x0 = FINGER_BASE_X[name]
    ang = math.radians(spread)
    d = np.array([math.cos(ang), math.sin(ang), 0.0])
    p = [np.array([x0, y0, ARM_Z])]
    for L in lens:
        p.append(p[-1] + d * L)
    return p


def thumb_points():
    p = [np.array(THUMB["base"], float)]
    for L, d in zip(THUMB["lengths"], THUMB["dirs"]):
        d = np.array(d, float)
        d /= np.linalg.norm(d)
        p.append(p[-1] + d * L)
    return p


def sdf_arm_skin(P):
    """Left arm skin from inside the sleeve to the finger tips (T-pose, palm down)."""
    z = ARM_Z
    up = (0, 0, 1)
    upper = capsule(P, _v(0.30, 0, z), _v(ELBOW_X, 0, z), 0.0345, 0.0335)
    fore = capsule(P, _v(ELBOW_X, 0, z), _v(WRIST_X, 0, z), 0.0320, 0.0205, su=1.0, sv=1.0)
    d = smin(upper, fore, 0.02)
    # wrist -> palm: a flattened shape (wide in Y, thin in Z)
    palm = capsule(P, _v(WRIST_X - 0.005, 0, z), _v(KNUCKLE_X, -0.001, z), 0.0235, 0.0235, su=1.0, sv=0.5, up=(0, 1, 0))
    # su multiplies along the 'up'(=Y) axis (wide), sv along Z (thin)
    palm = capsule(P, _v(WRIST_X - 0.005, 0, z), _v(KNUCKLE_X, -0.001, z), 0.0235, 0.0245, su=1.55, sv=0.52, up=(0, 1, 0))
    d = smin(d, palm, 0.016)
    fingers = None
    for name, (_, _, _, rad) in FINGER_SPECS.items():
        pts = finger_points(name)
        radii = [rad * 1.02, rad, rad * 0.92, rad * 0.78]
        f = capsule_chain(P, pts, radii)
        fingers = f if fingers is None else np.minimum(fingers, f)
    tp = thumb_points()
    tr = THUMB["radius"]
    thumb = capsule_chain(P, tp, [tr * 1.25, tr * 1.1, tr, tr * 0.82], k=0.004)
    d = smin(d, fingers, 0.004)
    d = smin(d, thumb, 0.010)
    return d


# --- clothes -----------------------------------------------------------------------------------
SHIRT_T = 0.011


def sdf_shirt(P):
    sec = [s for s in TORSO_CORE if s[0] >= 0.88]
    body = loft(P, "z", offset_secs(sec, SHIRT_T), rounding=0.004)
    Q = mirror_x(P)
    # short sleeve (as on the character sheet): ends about two thirds of the way to the elbow, with a rolled cuff band
    sleeve = loft(Q, "x", [(0.09, 0.0, ARM_Z, 0.058, 0.058), (0.20, 0.0, ARM_Z, 0.052, 0.052),
                           (0.262, 0.0, ARM_Z, 0.050, 0.050), (0.282, 0.0, ARM_Z, 0.050, 0.050)], rounding=0.004)
    cuff = loft(Q, "x", [(0.240, 0.0, ARM_Z, 0.0555, 0.0555), (0.285, 0.0, ARM_Z, 0.0555, 0.0555)], rounding=0.006)
    d = smin(body, sleeve, 0.025)
    d = smin(d, cuff, 0.004)
    # neck hole and V opening
    neck_hole = capsule(P, _v(0.0, 0.012, 1.24), _v(0.0, 0.012, 1.40), 0.048)
    vopen = capsule(P, _v(0.0, -0.046, 1.325), _v(0.0, -0.092, 1.230), 0.030)
    d = smax(d, -neck_hole, 0.004)
    d = smax(d, -vopen, 0.012)
    return d


JEANS_T = 0.019
LEG_TOP, LEG_HEM = 0.92, 0.055
LEG_SECS = [(LEG_HEM, 0.074, -0.004, 0.067, 0.069), (0.30, 0.071, -0.002, 0.066, 0.068),
            (0.60, 0.072, 0.0, 0.075, 0.077), (LEG_TOP, 0.072, 0.0, 0.088, 0.094)]


def sdf_jeans(P):
    sec = [(0.72, 0.0, 0.0, 0.100, 0.090), (0.80, 0.0, 0.0, 0.134, 0.098), (0.88, 0.0, 0.0, 0.134, 0.098),
           (0.99, 0.0, 0.0, 0.106, 0.078), (1.015, 0.0, 0.0, 0.106, 0.078)]
    t = [0.016, 0.017, 0.017, 0.016, 0.016]
    sec = [(a, b, c, hu + tt, hv + tt) for (a, b, c, hu, hv), tt in zip(sec, t)]
    hips = loft(P, "z", sec, rounding=0.004)
    Q = mirror_x(P)
    leg = loft(Q, "z", LEG_SECS, rounding=0.003)
    d = smin(hips, leg, 0.045)
    return d


# --- shoes (left; mirror for right) ---------------------------------------------------------------
FOOT_X = 0.072


def _sole_footprint(P):
    heel = ellipsoid(np.c_[P[:, 0], P[:, 1], np.zeros(len(P))], _v(FOOT_X, 0.012, 0.0), _v(0.041, 0.074, 1.0))
    fore = ellipsoid(np.c_[P[:, 0], P[:, 1], np.zeros(len(P))], _v(FOOT_X, -0.100, 0.0), _v(0.044, 0.094, 1.0))
    return smin(heel, fore, 0.030)


def sdf_sole(P):
    f = _sole_footprint(P)
    ds = np.maximum(0.000 - P[:, 2], P[:, 2] - 0.018)
    d = np.hypot(np.maximum(f, 0), np.maximum(ds, 0)) + np.minimum(np.maximum(f, ds), 0)
    return d - 0.002


def sdf_shoe_upper(P):
    mid = ellipsoid(P, _v(FOOT_X, 0.006, 0.058), _v(0.037, 0.078, 0.046))
    toe = ellipsoid(P, _v(FOOT_X, -0.100, 0.037), _v(0.040, 0.088, 0.034))
    d = smin(mid, toe, 0.030)
    collar = capsule(P, _v(FOOT_X, 0.020, 0.075), _v(FOOT_X, 0.020, 0.112), 0.033)
    d = smin(d, collar, 0.020)
    d = smax(d, 0.014 - P[:, 2], 0.004)       # sit on top of the sole
    return d


# --- hair (designed in head space like the head; sdf_hair() maps it to the world) --------------------
PONYTAIL_PTS = [_v(0.0, 0.092, 1.452), _v(0.0, 0.140, 1.420), _v(0.0, 0.158, 1.340), _v(0.0, 0.158, 1.240),
                _v(0.0, 0.144, 1.140), _v(0.0, 0.124, 1.050)]
PONYTAIL_R = [0.027, 0.033, 0.034, 0.031, 0.021, 0.006]


def _hairline_z(P):
    """Height of the hairline (head space): high at the centre parting, sweeping down over the temples."""
    x, y = np.abs(P[:, 0]), P[:, 1]
    front = 1.548 - 0.062 * (x / 0.082) ** 2          # centre 1.548, temple ~1.486
    back = 1.385 + 0.0 * x
    s = smoothstep(0.010, 0.060, y)
    return front * (1 - s) + back * s


def sdf_hair_h(P):
    off = smin(ellipsoid(P, CRANIUM[0], CRANIUM[1] + 0.013),
               ellipsoid(P, _v(0.0, 0.022, 1.450), _v(0.090, 0.100, 0.108)), 0.02)
    cap = np.maximum(off, _hairline_z(P) - P[:, 2])
    ptail = capsule_chain(P, PONYTAIL_PTS, PONYTAIL_R, k=0.018)
    d = smin(cap, ptail, 0.020)
    Q = mirror_x(P)
    ear_free = ellipsoid(Q, _v(0.090, 0.008, 1.469), _v(0.017, 0.028, 0.032))   # keep the ears free
    d = smax(d, -ear_free, 0.004)
    return d


def sdf_hair(P):
    return HEAD_S * sdf_hair_h(w2h(P))


# ----------------------------------------------------------------------------------------------
# Face landmarks (on the head surface)
# ----------------------------------------------------------------------------------------------
def surface_y_front(x, z, y_range=(-0.20, 0.0)):
    """HEAD-space y of the head's front surface at head-space (x, z), by bisection on the skin SDF."""
    lo, hi = y_range
    for _ in range(40):
        mid = 0.5 * (lo + hi)
        d = sdf_head_h(np.array([[x, mid, z]]))[0]
        if d > 0:
            lo = mid      # outside -> surface is further +y
        else:
            hi = mid
    return 0.5 * (lo + hi)


def surface_normal(p, eps=0.0015):
    """WORLD-space outward normal of the head/neck skin at world point p."""
    p = np.asarray(p, float)
    g = np.zeros(3)
    for i in range(3):
        e = np.zeros(3)
        e[i] = eps
        g[i] = sdf_head_skin((p + e)[None])[0] - sdf_head_skin((p - e)[None])[0]
    return g / np.linalg.norm(g)


EYE_X, EYE_Z = 0.040, 1.468          # head space


def face_landmarks():
    """Face landmark points on the skin surface, WORLD coordinates."""
    lm = {}
    for side, sx in (("L", 1), ("R", -1)):
        x = EYE_X * sx
        lm["eye" + side] = h2w([x, surface_y_front(x, EYE_Z), EYE_Z])
        lm["brow" + side] = h2w([x * 1.05, surface_y_front(x * 1.05, EYE_Z + 0.037), EYE_Z + 0.037])
    lm["mouth"] = h2w([0.0, surface_y_front(0.0, 1.392), 1.392])
    lm["nose"] = h2w([0.0, surface_y_front(0.0, 1.440), 1.440])
    return lm


# ----------------------------------------------------------------------------------------------
# Skeleton
# ----------------------------------------------------------------------------------------------
def _mirror(p):
    return (-p[0], p[1], p[2])


def build_skeleton():
    """Returns an ordered list of bone dicts: name, parent, head, tail, up, tau, kind."""
    bones = []

    def add(name, parent, head, tail, up, tau, kind="body"):
        bones.append(dict(name=name, parent=parent, head=tuple(map(float, head)), tail=tuple(map(float, tail)),
                          up=up, tau=tau, kind=kind))

    FWD = (0, -1, 0)
    UP = (0, 0, 1)
    add("Hips", None, (0, 0.0, 0.82), (0, 0, 0.88), FWD, 0.05)
    add("Spine", "Hips", (0, 0, 0.88), (0, 0, 1.02), FWD, 0.05)
    add("Spine1", "Spine", (0, 0, 1.02), (0, 0, 1.15), FWD, 0.05)
    add("Spine2", "Spine1", (0, 0, 1.15), (0, 0, 1.285), FWD, 0.04)
    add("Neck", "Spine2", (0, 0, 1.285), tuple(HEAD_PIV_WORLD * (0, 0, 1)), FWD, 0.015)
    add("Head", "Neck", tuple(HEAD_PIV_WORLD * (0, 0, 1)), (0, 0, float(h2w([0, 0, 1.612])[2])), FWD, 0.015)
    for side, sx in (("Left", 1), ("Right", -1)):
        S = side
        add(f"{S}Shoulder", "Spine2", (0.03 * sx, 0, 1.275), (SHOULDER_X * sx, 0, ARM_Z), UP, 0.03)
        add(f"{S}Arm", f"{S}Shoulder", (SHOULDER_X * sx, 0, ARM_Z), (ELBOW_X * sx, 0, ARM_Z), UP, 0.035)
        add(f"{S}ForeArm", f"{S}Arm", (ELBOW_X * sx, 0, ARM_Z), (WRIST_X * sx, 0, ARM_Z), UP, 0.02)
        add(f"{S}Hand", f"{S}ForeArm", (WRIST_X * sx, 0, ARM_Z), (KNUCKLE_X * sx, 0, ARM_Z), UP, 0.008, "hand")
        for fname in ("Thumb", "Index", "Middle", "Ring", "Pinky"):
            pts = thumb_points() if fname == "Thumb" else finger_points(fname)
            parent = f"{S}Hand"
            for i in range(3):
                h, t = pts[i], pts[i + 1]
                h = (h[0] * sx, h[1], h[2])
                t = (t[0] * sx, t[1], t[2])
                nm = f"{S}Hand{fname}{i + 1}"
                add(nm, parent, h, t, UP, 0.0035, "finger")
                parent = nm
        sg = f"{S}"
        add(f"{S}UpLeg", "Hips", (0.075 * sx, 0.0, 0.82), (0.072 * sx, 0, 0.44), FWD, 0.045)
        add(f"{S}Leg", f"{S}UpLeg", (0.072 * sx, 0, 0.44), (0.072 * sx, 0, 0.085), FWD, 0.04)
        add(f"{S}Foot", f"{S}Leg", (0.072 * sx, 0, 0.085), (0.072 * sx, -0.10, 0.035), UP, 0.02)
        add(f"{S}ToeBase", f"{S}Foot", (0.072 * sx, -0.10, 0.035), (0.072 * sx, -0.17, 0.025), UP, 0.015)
    lm = face_landmarks()
    for side, sx in (("L", 1), ("R", -1)):
        e, b = lm["eye" + side], lm["brow" + side]
        add(f"Eye{side}", "Head", e + np.array([0, 0.012, 0]), e + np.array([0, -0.004, 0]), UP, 0.004, "face")
        add(f"Brow{side}", "Head", b + np.array([-0.02 * sx, 0.006, 0]), b + np.array([0.02 * sx, 0.006, 0]), UP, 0.004, "face")
    pt = [h2w(p) for p in PONYTAIL_PTS]
    add("Ponytail1", "Head", pt[0], pt[2], FWD, 0.03, "hair")
    add("Ponytail2", "Ponytail1", pt[2], pt[4], FWD, 0.03, "hair")
    add("Ponytail3", "Ponytail2", pt[4], pt[5], FWD, 0.03, "hair")
    return bones


def bone_full_name(short):
    custom = short.startswith(("Eye", "Brow", "Ponytail"))
    return short if custom else PREFIX + short


if __name__ == "__main__":
    sk = build_skeleton()
    print(len(sk), "bones;", sum(1 for b in sk if b["kind"] == "finger"), "finger bones")
    for k, v in face_landmarks().items():
        print(k, np.round(v, 4))
