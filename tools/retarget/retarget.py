#!/usr/bin/env python3
"""retarget.py - converts SilentTalk's per-word JASigning animation data (hamnosysData/*.txt, 74-bone "marc" skeleton, 25 fps)
into compact clips for this project's avatar (Mixamo-named skeleton, T-pose rest with identity rotations).

Method (no signs are invented; only the pose data is re-expressed on another skeleton):
  * spine / neck / head : world rotation relative to the upright neutral pose (all-identity in the source)
  * clavicle, upper arm, forearm : the world DIRECTION of each segment is copied (swing only), the wrist twist is shared between wrist and forearm
  * hand : full orientation from the knuckle frame (wrist -> middle knuckle, index knuckle -> pinky knuckle)
  * fingers / thumb : the world direction of every finger segment is copied
Limbs have different lengths on the two skeletons, so hand POSITIONS (e.g. touching the face) can be off by a few cm even when every direction matches.
Usage:  python retarget.py <hamnosysData folder> <output folder> [--glb path/to/avatar.glb] [--step 2] [--only word1,word2]
"""
import argparse, json, os, sys
import numpy as np
from marc_skeleton import fk, qmul, qrot, qconj
from target_rig import load as load_rig

DEFAULT_GLB = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "public", "models", "avatar.glb")
S2 = 2 ** 0.5 / 2
RZ90 = np.array([0, 0, S2, S2])  # source ROOT rotation: local +X (bone axis) -> world +Y (up)

def unit(v):
    n = np.linalg.norm(v); return v / n if n > 1e-9 else v

def q_from_to(a, b):
    """minimal rotation taking unit vector a to unit vector b"""
    a, b = unit(a), unit(b); d = float(np.dot(a, b))
    if d > 0.999999: return np.array([0, 0, 0, 1.0])
    if d < -0.999999:
        ax = unit(np.cross(a, [1, 0, 0]) if abs(a[0]) < 0.9 else np.cross(a, [0, 1, 0])); return np.array([ax[0], ax[1], ax[2], 0.0])
    c = np.cross(a, b); q = np.array([c[0], c[1], c[2], 1 + d]); return q / np.linalg.norm(q)

def frame_quat(f, s):
    """rotation matrix -> quaternion for an orthonormal basis built from forward f and side s"""
    f = unit(f); n = unit(np.cross(f, s)); s2 = np.cross(n, f)
    M = np.stack([f, s2, n], axis=1)  # columns
    return mat_to_q(M)

def mat_to_q(M):
    t = np.trace(M)
    if t > 0:
        s = np.sqrt(t + 1) * 2; q = [(M[2, 1] - M[1, 2]) / s, (M[0, 2] - M[2, 0]) / s, (M[1, 0] - M[0, 1]) / s, 0.25 * s]
    elif M[0, 0] > M[1, 1] and M[0, 0] > M[2, 2]:
        s = np.sqrt(1 + M[0, 0] - M[1, 1] - M[2, 2]) * 2; q = [0.25 * s, (M[0, 1] + M[1, 0]) / s, (M[0, 2] + M[2, 0]) / s, (M[2, 1] - M[1, 2]) / s]
    elif M[1, 1] > M[2, 2]:
        s = np.sqrt(1 + M[1, 1] - M[0, 0] - M[2, 2]) * 2; q = [(M[0, 1] + M[1, 0]) / s, 0.25 * s, (M[1, 2] + M[2, 1]) / s, (M[0, 2] - M[2, 0]) / s]
    else:
        s = np.sqrt(1 + M[2, 2] - M[0, 0] - M[1, 1]) * 2; q = [(M[0, 2] + M[2, 0]) / s, (M[1, 2] + M[2, 1]) / s, 0.25 * s, (M[1, 0] - M[0, 1]) / s]
    q = np.array(q); return q / np.linalg.norm(q)

FINGERS = {"Index": "IF", "Middle": "MF", "Ring": "RF", "Pinky": "PF"}
def build_spec():
    """target bone -> (kind, source ids) """
    spec = []  # ordered parent-first
    for t, s in (("Spine", "SPI1"), ("Spine1", "SPI2"), ("Spine2", "SPI3"), ("Neck", "NEC1"), ("Head", "HEAD")):
        spec.append(("mixamorig" + t, "delta", s))
    for side, S in (("Left", "L"), ("Right", "R")):
        spec.append((f"mixamorig{side}Shoulder", "dir", (S + "CLR", S + "UPA")))
        spec.append((f"mixamorig{side}Arm", "ik", S))
        spec.append((f"mixamorig{side}ForeArm", "ik2", S))
        spec.append((f"mixamorig{side}Hand", "hand", S))
        for fn, c in FINGERS.items():
            spec.append((f"mixamorig{side}Hand{fn}1", "dir", (f"{S}{c}1", f"{S}{c}2")))
            spec.append((f"mixamorig{side}Hand{fn}2", "dir", (f"{S}{c}2", f"{S}{c}3")))
            tip = {"L": {"IF": "EN05", "MF": "EN04", "RF": "EN03", "PF": "EN02"}, "R": {"IF": "EN08", "MF": "EN09", "RF": "EN10", "PF": "EN11"}}[S][c]
            spec.append((f"mixamorig{side}Hand{fn}3", "dir", (f"{S}{c}3", tip)))
        tipt = "EN06" if S == "L" else "EN07"
        spec.append((f"mixamorig{side}HandThumb1", "dir", (S + "TH1", S + "TH2")))
        spec.append((f"mixamorig{side}HandThumb2", "dir", (S + "TH2", S + "TH3")))
        spec.append((f"mixamorig{side}HandThumb3", "dir", (S + "TH3", tipt)))
    return spec

class Retargeter:
    def __init__(self, glb=DEFAULT_GLB):
        self.rest, self.parent, _ = load_rig(glb)
        self.spec = build_spec()
        for name, kind, _ in self.spec:
            if name not in self.rest: raise SystemExit(f"target bone missing in the avatar: {name}")
        self.bones = [n for n, _, _ in self.spec]
        self.rest_dir = {}
        for name, kind, src in self.spec:
            if kind not in ("dir", "ik", "ik2"): continue
            p = self.rest[name][0]; kids = [k for k, v in self.parent.items() if v == name and k in self.rest]
            kid = next((k for k in kids if any(x in k for x in ("Arm", "Hand", "ForeArm", "1", "2", "3", "4"))), None)
            if "Shoulder" in name: kid = name.replace("Shoulder", "Arm")
            elif name.endswith("ForeArm"): kid = name.replace("ForeArm", "Hand")
            elif name.endswith("Arm"): kid = name.replace("Arm", "ForeArm")
            elif name[-1] in "123" and "Hand" in name and name[-1] != "": kid = name[:-1] + str(int(name[-1]) + 1)
            self.rest_dir[name] = unit(self.rest[kid][0] - p)
        self.arm_len = {}
        for side in ("Left", "Right"):
            sh = self.rest[f"mixamorig{side}Arm"][0]; el = self.rest[f"mixamorig{side}ForeArm"][0]; wr = self.rest[f"mixamorig{side}Hand"][0]
            self.arm_len[side] = (float(np.linalg.norm(el - sh)), float(np.linalg.norm(wr - el)))
        self.eye_t = (self.rest["mixamorigLeftEye"][0] + self.rest["mixamorigRightEye"][0]) / 2 if "mixamorigLeftEye" in self.rest else self.rest["mixamorigHead"][0]
        self.hand_frame = {}
        for side in ("Left", "Right"):
            w = self.rest[f"mixamorig{side}Hand"][0]; mid = self.rest[f"mixamorig{side}HandMiddle1"][0]
            idx = self.rest[f"mixamorig{side}HandIndex1"][0]; pk = self.rest[f"mixamorig{side}HandPinky1"][0]
            self.hand_frame[side] = frame_quat(mid - w, pk - idx)

    def frame(self, bones):
        """one source frame (list of {id4cc, trans, rot}) -> {target bone: local quaternion}"""
        P = fk(bones); W = {}; out = {}
        for name, kind, src in self.spec:
            if kind == "delta":
                Wb = qmul(P[src][1], qconj(RZ90))
            elif kind == "dir":
                a, b = src; d = P[b][0] - P[a][0]
                Wb = q_from_to(self.rest_dir[name], d)
            elif kind == "ik":
                side = "Left" if src == "L" else "Right"; ik = self._ik(P, src, side); self._ik_cache = ik
                Wb = q_from_to(self.rest_dir[name], ik[0])
            elif kind == "ik2":
                Wb = q_from_to(self.rest_dir[name], self._ik_cache[1])
            else:  # hand: knuckle frame
                S = src; side = "Left" if S == "L" else "Right"
                w = P[S + "WRI"][0]; mid = P[S + "MF1"][0]; idx = P[S + "IF1"][0]; pk = P[S + "PF1"][0]
                Fs = frame_quat(mid - w, pk - idx)
                Wb = qmul(Fs, qconj(self.hand_frame[side]))
                # share the twist about the forearm axis between forearm and wrist
                fa = f"mixamorig{side}ForeArm"; rel = qmul(qconj(W[fa]), Wb); tw = np.array([rel[0], 0, 0, rel[3]]); n = np.linalg.norm(tw)
                if n > 1e-9:
                    tw /= n; half = np.array([0, 0, 0, 1.0]) if tw[3] <= 0 else None
                    ang = 2 * np.arctan2(tw[0], tw[3]); h = ang / 2 * 0.5
                    qh = np.array([np.sin(h), 0, 0, np.cos(h)])
                    W[fa] = qmul(W[fa], qh)
                    out[fa] = self._local(W, fa)  # forearm now carries half the twist
            W[name] = Wb
            out[name] = self._local(W, name)
        return out

    def _ik(self, P, S, side):
        """Two-bone arm solve: the source wrist position is re-expressed in the avatar's proportions (hands near the face are anchored to the
        eyes, hands near the body to the shoulder) and the avatar's upper arm / forearm directions are chosen to reach it, bending the elbow
        the same way as the source. Returns (upper arm dir, forearm dir)."""
        L1, L2 = self.arm_len[side]
        s_sh, s_el, s_wr = P[S + "UPA"][0], P[S + "LRA"][0], P[S + "WRI"][0]
        s_len = np.linalg.norm(s_el - s_sh) + np.linalg.norm(s_wr - s_el)
        r = (L1 + L2) / s_len
        t_sh = self.rest[f"mixamorig{side}Arm"][0]
        body = t_sh + (s_wr - s_sh) * r
        s_eye = (P["LEYE"][0] + P["REYE"][0]) / 2
        near = np.linalg.norm(s_wr - s_eye)
        w = float(np.clip((0.30 - near) / 0.15, 0, 1))      # 1 when the hand is within ~15 cm (source units) of the face, 0 beyond ~30 cm
        face = self.eye_t + (s_wr - s_eye) * r
        wrist = (1 - w) * body + w * face
        v = wrist - t_sh; d = np.linalg.norm(v); d = min(max(d, 1e-4), (L1 + L2) * 0.999); vh = unit(v)
        a = (L1 * L1 - L2 * L2 + d * d) / (2 * d); h = np.sqrt(max(L1 * L1 - a * a, 0))
        pole = (s_el - s_sh); pole = pole - np.dot(pole, vh) * vh
        if np.linalg.norm(pole) < 1e-6: pole = np.array([0, -1.0, 0]) - np.dot([0, -1.0, 0], vh) * vh
        elbow = t_sh + a * vh + h * unit(pole)
        return unit(elbow - t_sh), unit(t_sh + vh * d - elbow)

    def _local(self, W, name):
        p = self.parent[name]
        pw = W.get(p, np.array([0, 0, 0, 1.0]))
        q = qmul(qconj(pw), W[name]); return q / np.linalg.norm(q)

FACE_IDS = ["lbru", "rbru", "lbrd", "rbrd", "aaa", "ooo", "eee", "pout", "mbp", "fv", "th", "jsch", "cgng"]  # brows up/down (left, right) + mouth shapes

def convert_word(rt, signs, step=2):
    """signs: parsed JSON of one hamnosysData file -> clip dict for the whole word (all its signs concatenated)"""
    frames = []; times = []; t0 = 0
    for s in signs:
        fr = s["frames"]
        for f in fr: frames.append(f); times.append(t0 + f["time"] / 1000.0)
        t0 = times[-1] + (fr[-1]["duration"] / 1000.0 if fr else 0)
    keep = list(range(0, len(frames), step))
    if keep and keep[-1] != len(frames) - 1: keep.append(len(frames) - 1)
    q = []; prev = None; t = []; face = []
    for i in keep:
        m = {x["id4cc"]: x["amount"] for x in frames[i].get("morphs", [])}
        face.append([round(float(max(0.0, min(1.0, m.get(k, 0.0)))), 2) for k in FACE_IDS])
        out = rt.frame(frames[i]["bones"]); row = []
        for k, b in enumerate(rt.bones):
            v = out[b]
            if prev is not None and np.dot(v, prev[k]) < 0: v = -v  # keep the shortest path between frames
            row.append(v)
        prev = row; q.append([round(float(x), 4) for v in row for x in v]); t.append(round(times[i], 3))
    out = {"format": "isl-bridge-clip-v1", "bones": rt.bones, "t": t, "q": q}
    if any(any(v > 0.01 for v in row) for row in face):   # facial expression / mouth shapes recorded with the sign
        out["face"] = {"names": FACE_IDS, "w": face}
    return out

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("src"); ap.add_argument("out"); ap.add_argument("--glb", default=DEFAULT_GLB)
    ap.add_argument("--step", type=int, default=2); ap.add_argument("--only", default="")
    a = ap.parse_args(); rt = Retargeter(a.glb); os.makedirs(a.out, exist_ok=True)
    only = {x.strip().lower() for x in a.only.split(",") if x.strip()}
    index = {}; bad = []
    for fn in sorted(os.listdir(a.src)):
        if not fn.endswith(".txt") or fn.startswith("."): continue
        gloss = fn[:-4]
        if only and gloss.lower() not in only: continue
        try:
            signs = json.loads(open(os.path.join(a.src, fn), encoding="utf-8").read())
            if not isinstance(signs, list) or not signs or not signs[0].get("frames"): raise ValueError("not an animation file")
            clip = convert_word(rt, signs, a.step); clip["gloss"] = gloss
            clip["source"] = "SilentTalk / AudioToSignLanguageConverter hamnosysData (HamNoSys-generated); retargeted"; clip["verified_by_isl_signer"] = False
            json.dump(clip, open(os.path.join(a.out, gloss + ".json"), "w"), separators=(",", ":"))
            index[gloss] = {"file": gloss + ".json", "seconds": clip["t"][-1] if clip["t"] else 0, "frames": len(clip["t"])}
        except Exception as e:
            bad.append((gloss, str(e)))
    json.dump({"format": "isl-bridge-clip-index-v1", "count": len(index), "clips": index}, open(os.path.join(a.out, "index.json"), "w"), separators=(",", ":"))
    print(f"{len(index)} words written to {a.out}; {len(bad)} skipped" + ("".join(f"\n  skip {g}: {m}" for g, m in bad[:10])))

if __name__ == "__main__":
    main()
