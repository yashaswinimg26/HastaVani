"""
gen_meshes.py - turn the avatar's signed-distance shapes into triangle meshes.

Needs:  pip install numpy scipy scikit-image        (plain Python, NOT inside Blender)
Run:    python gen_meshes.py [group ...]            -> cache/parts.npz

Why this exists: generating the organic body from maths (instead of hand-sculpting) lets the whole
avatar be rebuilt from scripts. Edit avatar_spec.py (sizes, colours, shapes) and re-run.
"""
import sys
import time
from pathlib import Path

import numpy as np
from scipy import sparse
from skimage import measure

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import avatar_spec as S  # noqa: E402

OUT = HERE / "cache" / "parts.npz"


def taubin(verts, faces, iters=2, lam=0.5, mu=-0.53):
    if iters <= 0:
        return verts
    n = len(verts)
    e = np.vstack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    A = sparse.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n))
    A = ((A + A.T) > 0).astype(float).tocsr()
    deg = np.asarray(A.sum(axis=1)).ravel()
    deg[deg == 0] = 1
    Dinv = sparse.diags(1.0 / deg)
    L = Dinv @ A
    v = verts.copy()
    for _ in range(iters):
        v = v + lam * (L @ v - v)
        v = v + mu * (L @ v - v)
    return v


def signed_volume(v, f):
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)


def mesh_from_sdf(sdf, bmin, bmax, h, smooth=2, chunk=400_000):
    bmin, bmax = np.asarray(bmin, float), np.asarray(bmax, float)
    axes = [np.arange(bmin[i], bmax[i] + h * 0.5, h) for i in range(3)]
    nx, ny, nz = map(len, axes)
    X, Y, Z = np.meshgrid(*axes, indexing="ij")
    P = np.c_[X.ravel(), Y.ravel(), Z.ravel()]
    vol = np.empty(len(P))
    for i in range(0, len(P), chunk):
        vol[i:i + chunk] = sdf(P[i:i + chunk])
    vol = vol.reshape(nx, ny, nz)
    if vol.min() > 0 or vol.max() < 0:
        raise RuntimeError("empty surface; check bounding box")
    verts, faces, _n, _v = measure.marching_cubes(vol, level=0.0, spacing=(h, h, h))
    verts = verts + bmin
    faces = faces.astype(np.int32)
    if signed_volume(verts, faces) < 0:
        faces = faces[:, ::-1].copy()
    verts = taubin(verts, faces, smooth)
    return verts.astype(np.float32), faces


def mirror_mesh(v, f):
    v2 = v.copy()
    v2[:, 0] *= -1
    return v2, f[:, ::-1].copy()


def main():
    """python gen_meshes.py            -> rebuild everything
       python gen_meshes.py arm hair   -> rebuild only these groups, keep the rest from the cache"""
    wanted = set(sys.argv[1:])
    parts = {}
    if OUT.exists():
        with np.load(OUT) as old:
            parts = {k: old[k] for k in old.files}

    def add(name, sdf, bmin, bmax, h, smooth=2):
        t = time.time()
        v, f = mesh_from_sdf(sdf, bmin, bmax, h, smooth)
        parts[name + "_v"], parts[name + "_f"] = v, f
        print(f"{name:12s} {len(v):7d} verts {len(f):7d} tris   h={h*1000:.1f}mm  {time.time()-t:.1f}s", flush=True)
        return v, f

    def on(group):
        return not wanted or group in wanted

    if on("head"):
        add("head", S.sdf_head_skin, (-0.16, -0.20, 1.17), (0.16, 0.16, 1.73), 0.0030)
    if on("chest"):
        add("chest", S.sdf_chest_skin, (-0.18, -0.14, 1.06), (0.18, 0.14, 1.34), 0.0050)
    if on("arm"):
        v, f = add("arm_L", S.sdf_arm_skin, (0.28, -0.11, 1.17), (0.86, 0.09, 1.32), 0.0024, smooth=1)
        parts["arm_R_v"], parts["arm_R_f"] = mirror_mesh(v, f)
    if on("shirt"):
        add("shirt", S.sdf_shirt, (-0.50, -0.16, 0.84), (0.50, 0.16, 1.36), 0.0050)
    if on("jeans"):
        add("jeans", S.sdf_jeans, (-0.22, -0.15, 0.04), (0.22, 0.15, 1.06), 0.0060)
    if on("shoe"):
        v, f = add("shoe_L", S.sdf_shoe_upper, (0.02, -0.22, 0.0), (0.13, 0.11, 0.14), 0.0030)
        parts["shoe_R_v"], parts["shoe_R_f"] = mirror_mesh(v, f)
    if on("sole"):
        v, f = add("sole_L", S.sdf_sole, (0.02, -0.22, -0.01), (0.13, 0.11, 0.03), 0.0025)
        parts["sole_R_v"], parts["sole_R_f"] = mirror_mesh(v, f)
    if on("hair"):
        add("hair", S.sdf_hair, (-0.17, -0.19, 0.98), (0.17, 0.30, 1.74), 0.0040)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT, **parts)
    tris = sum(len(parts[k]) for k in parts if k.endswith("_f"))
    print(f"saved {OUT}  ({tris} triangles total)")


if __name__ == "__main__":
    main()
