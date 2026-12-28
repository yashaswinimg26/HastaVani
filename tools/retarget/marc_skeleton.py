"""marc_skeleton.py - the JASigning "marc" skeleton used by SilentTalk's hamnosysData files (74 bones, each bone's child offset runs along the
parent's local +X axis).  Provides forward kinematics so a pose (bone local rotations) can be turned into world positions."""
import numpy as np

PARENT = {"ROOT": None, "SPI1": "ROOT", "SPI2": "SPI1", "SPI3": "SPI2", "NEC1": "SPI3", "HEAD": "NEC1",
          "LEYE": "HEAD", "EN14": "LEYE", "REYE": "HEAD", "EN15": "REYE",
          "LTHG": "ROOT", "LCLF": "LTHG", "LFOT": "LCLF", "EN12": "LFOT", "RTHG": "ROOT", "RCLF": "RTHG", "RFOT": "RCLF", "EN13": "RFOT"}
for S, side in (("L", "L"), ("R", "R")):
    PARENT[S + "CLR"] = "SPI3"; PARENT[S + "UPA"] = S + "CLR"; PARENT[S + "LRA"] = S + "UPA"; PARENT[S + "WRI"] = S + "LRA"
    PARENT[S + "TH1"] = S + "WRI"; PARENT[S + "TH2"] = S + "TH1"; PARENT[S + "TH3"] = S + "TH2"
    tip = {"L": {"TH": "EN06", "IF": "EN05", "MF": "EN04", "RF": "EN03", "PF": "EN02"}, "R": {"TH": "EN07", "IF": "EN08", "MF": "EN09", "RF": "EN10", "PF": "EN11"}}[S]
    PARENT[tip["TH"]] = S + "TH3"
    for mc, f in ((2, "IF"), (3, "MF"), (4, "RF"), (5, "PF")):
        PARENT[f"{S}MC{mc}"] = S + "WRI"; PARENT[f"{S}{f}1"] = f"{S}MC{mc}"; PARENT[f"{S}{f}2"] = f"{S}{f}1"; PARENT[f"{S}{f}3"] = f"{S}{f}2"; PARENT[tip[f]] = f"{S}{f}3"


def qmul(a, b):  # (x,y,z,w) Hamilton product a*b
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return np.array([aw*bx + ax*bw + ay*bz - az*by, aw*by - ax*bz + ay*bw + az*bx, aw*bz + ax*by - ay*bx + az*bw, aw*bw - ax*bx - ay*by - az*bz])

def qrot(q, v):  # rotate vector v by quaternion q
    x, y, z, w = q; u = np.array([x, y, z]); v = np.asarray(v, float)
    return v + 2*np.cross(u, np.cross(u, v) + w*v)

def qconj(q): return np.array([-q[0], -q[1], -q[2], q[3]])

def fk(bones):
    """bones: list of {id4cc, trans, rot} (one frame) -> dict id -> (world_pos, world_rot_quat)."""
    out = {}
    for b in bones:
        i = b["id4cc"]; p = PARENT.get(i)
        rot = np.array(b["rot"], float); rot = rot / np.linalg.norm(rot)
        if p is None: out[i] = (np.array(b["trans"], float), rot)
        else:
            pp, pr = out[p]
            out[i] = (pp + qrot(pr, b["trans"]), qmul(pr, rot))
    return out
