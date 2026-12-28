"""
glb_writer.py - a small, dependency-free glTF 2.0 (.glb) writer for skinned meshes.

Only what this avatar needs: nodes, skin (joints + inverse bind matrices), meshes with
POSITION/NORMAL/JOINTS_0/WEIGHTS_0 (and optional COLOR_0), PBR materials.
"""
import json
import struct

import numpy as np


def srgb_to_linear(hex_color):
    h = hex_color.lstrip("#")
    c = np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


class GLB:
    def __init__(self):
        self.nodes, self.meshes, self.materials, self.skins = [], [], [], []
        self.accessors, self.views = [], []
        self.bin = bytearray()
        self.mat_index = {}

    # -- binary plumbing -------------------------------------------------------
    def _view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin += data
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            v["target"] = target
        self.views.append(v)
        return len(self.views) - 1

    def _accessor(self, arr, gtype, ctype, target=None, minmax=False, normalized=False):
        arr = np.ascontiguousarray(arr)
        view = self._view(arr.tobytes(), target)
        count = arr.shape[0]
        a = {"bufferView": view, "componentType": ctype, "count": int(count), "type": gtype}
        if normalized:
            a["normalized"] = True
        if minmax:
            a["min"] = [float(x) for x in arr.min(axis=0)]
            a["max"] = [float(x) for x in arr.max(axis=0)]
        self.accessors.append(a)
        return len(self.accessors) - 1

    # -- scene content ---------------------------------------------------------
    def material(self, name, hex_color, roughness=0.6, metallic=0.0, double_sided=False, alpha=None, emissive=None):
        key = (name,)
        if key in self.mat_index:
            return self.mat_index[key]
        rgb = srgb_to_linear(hex_color)
        base = [float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0 if alpha is None else float(alpha)]
        m = {"name": name, "doubleSided": bool(double_sided),
             "pbrMetallicRoughness": {"baseColorFactor": base, "roughnessFactor": float(roughness), "metallicFactor": float(metallic)}}
        if alpha is not None and alpha < 1.0:
            m["alphaMode"] = "BLEND"
        if emissive:
            e = srgb_to_linear(emissive)
            m["emissiveFactor"] = [float(e[0]), float(e[1]), float(e[2])]
        self.materials.append(m)
        self.mat_index[key] = len(self.materials) - 1
        return self.mat_index[key]

    def mesh(self, name, pos, nrm, idx, mat, joints=None, weights=None):
        attrs = {
            "POSITION": self._accessor(pos.astype(np.float32), "VEC3", 5126, 34962, minmax=True),
            "NORMAL": self._accessor(nrm.astype(np.float32), "VEC3", 5126, 34962),
        }
        if joints is not None:
            attrs["JOINTS_0"] = self._accessor(joints.astype(np.uint16), "VEC4", 5123, 34962)
            attrs["WEIGHTS_0"] = self._accessor(weights.astype(np.float32), "VEC4", 5126, 34962)
        ind = self._accessor(idx.astype(np.uint32).reshape(-1), "SCALAR", 5125, 34963)
        self.meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": ind, "material": mat}]})
        return len(self.meshes) - 1

    def node(self, name, translation=None, children=None, mesh=None, skin=None):
        n = {"name": name}
        if translation is not None:
            n["translation"] = [float(x) for x in translation]
        if children:
            n["children"] = children
        if mesh is not None:
            n["mesh"] = mesh
        if skin is not None:
            n["skin"] = skin
        self.nodes.append(n)
        return len(self.nodes) - 1

    def skin(self, joint_nodes, inverse_bind, name="Armature"):
        ibm = self._accessor(np.asarray(inverse_bind, np.float32), "MAT4", 5126)
        self.skins.append({"name": name, "joints": joint_nodes, "inverseBindMatrices": ibm})
        return len(self.skins) - 1

    def save(self, path, scene_nodes, generator="isl-bridge avatar-tools"):
        doc = {
            "asset": {"version": "2.0", "generator": generator},
            "scene": 0, "scenes": [{"nodes": scene_nodes}],
            "nodes": self.nodes, "meshes": self.meshes, "materials": self.materials,
            "skins": self.skins, "accessors": self.accessors, "bufferViews": self.views,
            "buffers": [{"byteLength": len(self.bin)}],
        }
        js = json.dumps(doc, separators=(",", ":")).encode()
        js += b" " * ((4 - len(js) % 4) % 4)
        binb = bytes(self.bin) + b"\0" * ((4 - len(self.bin) % 4) % 4)
        total = 12 + 8 + len(js) + 8 + len(binb)
        with open(path, "wb") as f:
            f.write(struct.pack("<4sII", b"glTF", 2, total))
            f.write(struct.pack("<I4s", len(js), b"JSON") + js)
            f.write(struct.pack("<I4s", len(binb), b"BIN\0") + binb)
        return total
