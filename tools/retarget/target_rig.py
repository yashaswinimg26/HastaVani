"""target_rig.py - rest pose (world positions / rotations) of the project's avatar (frontend/public/models/avatar.glb), read from the GLB JSON."""
import json, struct, numpy as np
from marc_skeleton import qmul, qrot

def load(path):
    b = open(path, "rb").read(); n = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + n])
    N = j["nodes"]; par = {}
    for i, nd in enumerate(N):
        for c in nd.get("children", []): par[c] = i
    names = [nd.get("name", "").replace(":", "") for nd in N]
    world = {}
    def go(i):
        if i in world: return world[i]
        nd = N[i]; t = np.array(nd.get("translation", [0, 0, 0]), float); r = np.array(nd.get("rotation", [0, 0, 0, 1]), float); s = np.array(nd.get("scale", [1, 1, 1]), float)
        if i in par:
            pp, pr, ps = go(par[i]); w = (pp + qrot(pr, t * ps), qmul(pr, r), ps * s)
        else: w = (t, r, s)
        world[i] = w; return w
    for i in range(len(N)): go(i)
    rest = {names[i]: (world[i][0], world[i][1]) for i in range(len(N))}
    parent = {names[i]: (names[par[i]] if i in par else None) for i in range(len(N))}
    local_t = {names[i]: np.array(N[i].get("translation", [0, 0, 0]), float) for i in range(len(N))}
    return rest, parent, local_t
