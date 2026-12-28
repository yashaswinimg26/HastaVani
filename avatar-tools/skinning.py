"""
skinning.py - skin weights from the skeleton, no Blender needed.

Idea: a limb is a *chain* of bones. Every vertex is projected onto the chain's polyline; where along the
chain it lands decides which bone owns it, and near a joint the weight is blended smoothly between the two
bones (smoothstep over +-blend).  Fingers are separate chains, so bending one finger never drags its neighbour
(plain nearest-bone weighting would, because the fingers are only a few millimetres apart).
"""
import numpy as np

MAX_INFLUENCES = 4


def smoothstep(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def project_on_polyline(P, J):
    """P (N,3), J (M+1,3) joints. Returns s (N,) arc-length coordinate of the closest point, d (N,) distance."""
    J = np.asarray(J, float)
    seg = J[1:] - J[:-1]
    L = np.linalg.norm(seg, axis=1)
    S0 = np.concatenate([[0.0], np.cumsum(L)])
    best_d = np.full(len(P), np.inf)
    best_s = np.zeros(len(P))
    for k in range(len(seg)):
        a, ab = J[k], seg[k]
        t = np.clip(((P - a) @ ab) / max(ab @ ab, 1e-12), 0.0, 1.0)
        c = a + t[:, None] * ab
        d = np.linalg.norm(P - c, axis=1)
        better = d < best_d
        best_d[better] = d[better]
        best_s[better] = S0[k] + t[better] * L[k]
    return best_s, best_d


def project_unclamped_start(P, J):
    """Like project_on_polyline but the first segment is extended backwards: s may be negative.
    Used for 'parent' ramps (Hand -> finger) so points behind the first joint belong to the parent."""
    J = np.asarray(J, float)
    d0 = J[1] - J[0]
    L0 = np.linalg.norm(d0)
    u0 = d0 / L0
    s, d = project_on_polyline(P, J)
    t0 = (P - J[0]) @ u0
    behind = t0 < 0
    s = s.copy()
    s[behind] = t0[behind]
    d = d.copy()
    d[behind] = np.linalg.norm(P[behind] - J[0], axis=1)
    return s, d


def chain_weights(P, J, bones, blend=0.5, parent_ramp=None, extend_start=False):
    """
    P: (N,3) points; J: (M+1,3) joint positions; bones: M names (bone k spans J[k] -> J[k+1]).
    blend: ramp half-width at interior joints = blend * min(adjacent segment lengths).
    If parent_ramp is a float and extend_start is True, the first joint J[0] is also a ramp between an
    (external) parent bone, returned under the key None, and bones[0], with half-width parent_ramp.
    Returns (dict bone -> (N,) weight array, s (N,), d (N,)).
    """
    J = np.asarray(J, float)
    seg_len = np.linalg.norm(J[1:] - J[:-1], axis=1)
    S0 = np.concatenate([[0.0], np.cumsum(seg_len)])
    if extend_start:
        s, d = project_unclamped_start(P, J)
    else:
        s, d = project_on_polyline(P, J)
    M = len(bones)
    # c[k] = fraction of "beyond joint k" for k = 0..M (c[0] only used with a parent; c[M] = 0)
    c = np.zeros((M + 1, len(P)))
    for k in range(1, M):
        h = blend * min(seg_len[k - 1], seg_len[k])
        c[k] = smoothstep(S0[k] - h, S0[k] + h, s)
    if extend_start:
        c[0] = smoothstep(S0[0] - parent_ramp, S0[0] + parent_ramp, s)
    else:
        c[0] = 1.0
    out = {}
    for k in range(M):
        out[bones[k]] = c[k] - c[k + 1]
    if extend_start:
        out[None] = 1.0 - c[0]
    return out, s, d


def combine(*parts):
    """parts: iterable of (weight_dict, factor (N,) or float). Sum of factor * weights per bone."""
    acc = {}
    for wd, f in parts:
        for b, w in wd.items():
            acc[b] = acc.get(b, 0.0) + w * f
    return acc


def to_arrays(weight_dicts_by_bone, bone_index, n):
    """-> joints (n,4) uint16, weights (n,4) float32; keeps the 4 largest influences, renormalised."""
    names = [b for b in weight_dicts_by_bone]
    W = np.zeros((n, len(names)))
    for i, b in enumerate(names):
        W[:, i] = np.asarray(weight_dicts_by_bone[b], float) * np.ones(n)
    order = np.argsort(-W, axis=1)[:, :MAX_INFLUENCES]
    top = np.take_along_axis(W, order, axis=1)
    tot = top.sum(axis=1, keepdims=True)
    bad = tot[:, 0] < 1e-9
    top[bad] = 0
    tot[bad] = 1
    top = top / tot
    idx = np.zeros((n, 4), dtype=np.uint16)
    ids = np.array([bone_index[b] for b in names])
    for k in range(min(MAX_INFLUENCES, len(names))):
        idx[:, k] = ids[order[:, k]]
    wts = np.zeros((n, 4), dtype=np.float32)
    wts[:, :top.shape[1]] = top
    # vertices with no weight at all would be pinned to joint 0: make that explicit instead
    wts[bad, 0] = 1.0
    return idx, wts
