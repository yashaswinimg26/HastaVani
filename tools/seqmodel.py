"""
seqmodel.py - temporal sign recognition models (BiLSTM, small Transformer) and the features they read.

Input per clip: the app's 16 x 128 landmark features (see features.js / npz_to_bank.py), extended to 16 x 162 here with
  * hand PATH made position-independent (sequence-mean removed, 25% of the absolute position kept, like the DTW matcher),
  * wrist VELOCITY (motion direction) for both hands,
  * finger BEND angles (15 per hand) computed from the hand shape,
  * hand-present flags already inside the 128 (missing hands are zeros, never invented).
frontend/src/sign2speech/seqfeatures.js computes exactly the same numbers (tools/test_seqmodel.py checks it).
"""
import math

import numpy as np

FRAMES, BASE, EXTRA = 16, 128, 4 + 30
DIM = BASE + EXTRA
LOC, FLAG, SHAPE = 120, 126, 60
CHAINS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]]
ABS_KEEP = 0.25


def _bends(shape60):
    """20 wrist-less points x3 -> 15 joint angles (radians / pi)"""
    pts = np.vstack([np.zeros((1, 3)), np.asarray(shape60, np.float64).reshape(20, 3)])
    out = []
    for ch in CHAINS:
        for j in range(1, len(ch) - 1):
            u = pts[ch[j]] - pts[ch[j - 1]]; v = pts[ch[j + 1]] - pts[ch[j]]
            nu = np.linalg.norm(u) or 1.0; nv = np.linalg.norm(v) or 1.0
            out.append(math.acos(max(-1.0, min(1.0, float(u @ v) / (nu * nv)))) / math.pi)
    return out


def seq_features(f):
    """f: (16,128) -> (16,162) float32"""
    f = np.asarray(f, np.float64)
    n = len(f)
    out = np.zeros((n, DIM))
    out[:, :BASE] = f
    for s in range(2):
        pres = f[:, FLAG + s] > 0.5
        c = LOC + 2 * s
        if pres.any():
            mean = f[pres, c:c + 2].mean(0)
            out[:, c:c + 2] = np.where(pres[:, None], (f[:, c:c + 2] - mean) + ABS_KEEP * mean, 0.0)
        else:
            out[:, c:c + 2] = 0.0
    for i in range(1, n):
        for s in range(2):
            c = LOC + 2 * s
            if f[i, FLAG + s] > 0.5 and f[i - 1, FLAG + s] > 0.5:
                out[i, BASE + 2 * s:BASE + 2 * s + 2] = (out[i, c:c + 2] - out[i - 1, c:c + 2]) * 4
    for i in range(n):
        for s in range(2):
            if f[i, FLAG + s] > 0.5:
                out[i, BASE + 4 + 15 * s:BASE + 4 + 15 * (s + 1)] = _bends(f[i, s * SHAPE:(s + 1) * SHAPE])
    return out.astype(np.float32)


def mirror_raw(raw):
    """left-handed signer: swap the two hand slots and flip x.  raw (T,126)"""
    r = raw.reshape(-1, 2, 21, 3).copy()
    r = r[:, ::-1].copy()
    nz = np.abs(r).sum(-1) > 0
    r[..., 0] = np.where(nz, 1 - r[..., 0], 0)
    return r.reshape(-1, 126)


def augment_raw(raw, rng):
    """position, size, tilt, speed, noise, missing-hand frames: the differences between signers and cameras"""
    n = len(raw)
    speed = rng.uniform(0.8, 1.25)
    idx = np.clip(np.arange(n) * speed, 0, n - 1)
    lo, hi = np.floor(idx).astype(int), np.minimum(np.ceil(idx).astype(int), n - 1)
    w = (idx - lo)[:, None]
    seq = (raw[lo] * (1 - w) + raw[hi] * w).reshape(n, 2, 21, 3)
    present = np.abs(seq).sum((2, 3)) > 0
    scale, th = rng.uniform(0.85, 1.18), math.radians(rng.uniform(-10, 10))
    shift = rng.normal(0, 0.04, 2)
    c, s = math.cos(th), math.sin(th)
    xy = seq[..., :2] - 0.5
    rot = np.stack([xy[..., 0] * c - xy[..., 1] * s, xy[..., 0] * s + xy[..., 1] * c], -1) * scale + 0.5 + shift
    out = np.concatenate([rot, seq[..., 2:3] * scale], -1) + rng.normal(0, 0.003, seq.shape)
    out[~present] = 0
    drop = rng.random((n, 2)) < 0.06                       # the tracker sometimes loses a hand for a frame
    out[drop] = 0
    return out.reshape(n, 126).astype(np.float32)


def build_models(torch, n_classes, kind="bilstm", hidden=64, layers=2, dropout=0.3, dim=DIM):
    nn = torch.nn

    class BiLSTM(nn.Module):
        def __init__(self):
            super().__init__()
            self.kind = "bilstm"; self.hidden, self.layers = hidden, layers
            self.lstm = nn.LSTM(dim, hidden, num_layers=layers, batch_first=True, bidirectional=True, dropout=dropout if layers > 1 else 0)
            self.drop = nn.Dropout(dropout)
            self.fc = nn.Linear(4 * hidden, n_classes)

        def forward(self, x):
            o, _ = self.lstm(x)
            return self.fc(self.drop(torch.cat([o.mean(1), o.max(1).values], 1)))

    class Transformer(nn.Module):
        def __init__(self, d=64, heads=4, depth=2):
            super().__init__()
            self.kind = "transformer"
            self.inp = nn.Linear(dim, d)
            self.pos = nn.Parameter(torch.zeros(1, FRAMES, d))
            layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout, batch_first=True, norm_first=True)
            self.enc = nn.TransformerEncoder(layer, depth)
            self.drop = nn.Dropout(dropout)
            self.fc = nn.Linear(2 * d, n_classes)

        def forward(self, x):
            h = self.enc(self.inp(x) + self.pos)
            return self.fc(self.drop(torch.cat([h.mean(1), h.max(1).values], 1)))

    class MOPGRUCell(nn.Module):
        """GRU variant written from the DESCRIPTION in Scientific Reports 2022 (MOPGRU), not from anyone's code:
             r = sigmoid(W_r x + U_r h + b_r)                  reset gate
             z = sigmoid(W_z x + U_z (r*h) + b_z)              update gate GUIDED by the reset gate (plain GRU: U_z h)
             n = ELU(W_n x + U_n (r*h) + b_n)                  candidate memory with ELU instead of tanh
             h' = (1-z)*n + z*h"""
        def __init__(self, n_in, n_hid):
            super().__init__()
            self.H = n_hid
            self.W = nn.Linear(n_in, 3 * n_hid, bias=True)
            self.U = nn.Linear(n_hid, 3 * n_hid, bias=False)

        def forward(self, x, h):
            H = self.H
            gx, gh = self.W(x), self.U.weight
            r = torch.sigmoid(gx[:, :H] + h @ gh[:H].T)
            rh = r * h
            z = torch.sigmoid(gx[:, H:2 * H] + rh @ gh[H:2 * H].T)
            n = torch.nn.functional.elu(gx[:, 2 * H:] + rh @ gh[2 * H:].T)
            return (1 - z) * n + z * h

    class MOPGRU(nn.Module):
        """stacked MOPGRU layers (128 -> 64 -> 32 like the paper), batch-norm + dropout after the first two, mean+max pooling over time,
        a dense layer with SOFTSIGN, then the class layer (softmax applied outside, as for the other models)."""
        def __init__(self, units=(128, 64, 32)):
            super().__init__()
            self.kind = "mopgru"; self.units = tuple(units)
            ins = [dim] + list(units[:-1])
            self.cells = nn.ModuleList([MOPGRUCell(i, h) for i, h in zip(ins, units)])
            self.bns = nn.ModuleList([nn.BatchNorm1d(h) for h in units[:-1]])
            self.drop = nn.Dropout(min(dropout, 0.2) if dropout else 0.0)
            self.dense = nn.Linear(2 * units[-1], 64)
            self.fc = nn.Linear(64, n_classes)

        def forward(self, x):
            B, T, _ = x.shape
            seq = x
            for li, cell in enumerate(self.cells):
                h = torch.zeros(B, cell.H, device=x.device)
                outs = []
                for t in range(T):
                    h = cell(seq[:, t], h)
                    outs.append(h)
                seq = torch.stack(outs, 1)
                if li < len(self.bns):
                    seq = self.drop(self.bns[li](seq.transpose(1, 2)).transpose(1, 2))
            pooled = torch.cat([seq.mean(1), seq.max(1).values], 1)
            d = self.dense(pooled)
            return self.fc(d / (1 + d.abs()))

    if kind == "mopgru":
        return MOPGRU()
    return BiLSTM() if kind == "bilstm" else Transformer()


def export_bilstm(model, labels, mean, std, threshold, meta):
    """PyTorch weights -> plain JSON read by frontend/src/sign2speech/seqmodel.js (gate order i,f,g,o as in PyTorch)"""
    r = lambda t: np.round(t.detach().cpu().numpy(), 5).tolist()
    layers = []
    for k in range(model.layers):
        layers.append({d: {"W_ih": r(getattr(model.lstm, f"weight_ih_l{k}{sfx}")), "W_hh": r(getattr(model.lstm, f"weight_hh_l{k}{sfx}")),
                           "b": r(getattr(model.lstm, f"bias_ih_l{k}{sfx}") + getattr(model.lstm, f"bias_hh_l{k}{sfx}"))}
                       for d, sfx in (("fwd", ""), ("bwd", "_reverse"))})
    return {"format": "isl-bridge-seqmodel-v1", "type": "bilstm", "frames": FRAMES, "input_dim": DIM, "hidden": model.hidden, "labels": labels,
            "mean": np.round(mean, 5).tolist(), "std": np.round(std, 5).tolist(), "threshold": float(threshold),
            "lstm": layers, "fc": {"W": r(model.fc.weight), "b": r(model.fc.bias)}, "meta": meta}


def export_mopgru(model, labels, mean, std, threshold, meta):
    """PyTorch weights -> JSON (type "mopgru") read by frontend/src/sign2speech/seqmodel.js. Batch-norm is exported in its evaluation form."""
    r = lambda t: np.round(t.detach().cpu().numpy(), 5).tolist()
    layers = [{"W": r(c.W.weight), "b": r(c.W.bias), "U": r(c.U.weight), "H": c.H} for c in model.cells]
    bns = [{"mean": r(b.running_mean), "var": r(b.running_var), "gamma": r(b.weight), "beta": r(b.bias), "eps": float(b.eps)} for b in model.bns]
    return {"format": "isl-bridge-seqmodel-v1", "type": "mopgru", "frames": FRAMES, "input_dim": DIM, "units": list(model.units), "labels": labels,
            "mean": np.round(mean, 5).tolist(), "std": np.round(std, 5).tolist(), "threshold": float(threshold),
            "layers": layers, "bn": bns, "dense": {"W": r(model.dense.weight), "b": r(model.dense.bias)},
            "fc": {"W": r(model.fc.weight), "b": r(model.fc.bias)}, "meta": meta}
