"""
train_sequence.py - train and EVALUATE BiLSTM and Transformer sign recognisers on your landmark files, and compare them with the
app's KNN/DTW matcher on the SAME test clips.  Runs on your computer (needs: pip install torch numpy; and Node for the DTW baseline).

  python tools/train_sequence.py include_landmarks.npz --out seq_out --models bilstm,transformer
        [--signers signers.csv | --signer-regex "^(P\\d+)_"] [--label-map map.json] [--unknown-classes 5] [--epochs 60] [--seed 0]
        [--drop-duplicates] [--per-class 12]

What you get in seq_out/: report.md (comparison table), results.json, confusion_<engine>.csv, seqmodel.json (the BiLSTM) and seqmodel_mopgru.json (the GRU variant); the app loads
frontend/public/recogniser/seqmodel.json - copy whichever model scored better on YOUR test set there, transformer.pt, training_log.json.

Honest-evaluation rules built in
  * train / validation / test never share a clip, and never share a SIGNER when signers are given (otherwise the report says "split by video").
  * --unknown-classes N withholds N whole words from training: half of their clips calibrate the rejection threshold (validation), half measure
    how often an unknown sign is correctly rejected (test).  Without it the threshold is a fixed 0.70 and unknown rejection is NOT measured.
  * The DTW baseline gets the same training clips (at most --per-class per word) and the same test clips.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import dataprep as dp  # noqa: E402
import seqmodel as sm  # noqa: E402
from eval_bank import metrics, confusion, run_node  # noqa: E402
from npz_to_bank import sequence_features  # noqa: E402


def feats_for(items, rng, copies, mirror):
    X, y = [], []
    for it in items:
        variants = [it["raw"]]
        if mirror:
            variants.append(sm.mirror_raw(it["raw"]))
        variants += [sm.augment_raw(it["raw"], rng) for _ in range(copies)]
        for v in variants:
            f = sequence_features(v)
            if f is not None:
                X.append(sm.seq_features(f)); y.append(it["label"])
    return np.stack(X), y


def plain(items):
    return np.stack([sm.seq_features(it["feats"]) for it in items]), [it["label"] for it in items]


def softmax(z):
    z = z - z.max(1, keepdims=True); e = np.exp(z); return e / e.sum(1, keepdims=True)


def predict(torch, model, X, mean, std):
    model.eval()
    xs = torch.tensor((X - mean) / std, dtype=torch.float32)
    t0 = time.perf_counter()
    with torch.no_grad():
        p = softmax(model(xs).numpy())
    return p, (time.perf_counter() - t0) * 1000 / max(len(X), 1)


def train_one(torch, kind, Xtr, ytr, Xva, yva, n_classes, a, mean, std):
    torch.manual_seed(a.seed)
    model = sm.build_models(torch, n_classes, kind, hidden=a.hidden)
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-3)
    lossf = torch.nn.CrossEntropyLoss(label_smoothing=0.05)
    xt = torch.tensor((Xtr - mean) / std, dtype=torch.float32); yt = torch.tensor(ytr)
    best, best_loss, best_state, bad, log = -1, 1e9, None, 0, []
    steps_per_epoch = max(1, -(-len(xt) // 64))
    epochs = max(a.epochs, -(-a.min_steps // steps_per_epoch))       # small datasets need more passes to get the same number of updates
    patience = max(a.patience, epochs // 4)
    for ep in range(epochs):
        model.train()
        perm = torch.randperm(len(xt))
        tot = 0.0
        for i in range(0, len(xt), 64):
            b = perm[i:i + 64]
            opt.zero_grad(); loss = lossf(model(xt[b]), yt[b]); loss.backward(); opt.step(); tot += float(loss) * len(b)
        tr_acc = float((predict(torch, model, Xtr[:2000], mean, std)[0].argmax(1) == np.array(ytr[:2000])).mean())
        if len(Xva):
            pv, _ = predict(torch, model, Xva, mean, std)
            va_acc = float((pv.argmax(1) == np.array(yva)).mean())
            va_loss = float(-np.log(np.maximum(pv[np.arange(len(yva)), yva], 1e-9)).mean())
        else:
            va_acc, va_loss = tr_acc, tot / len(xt)
        log.append({"epoch": ep + 1, "loss": tot / len(xt), "train_acc": tr_acc, "val_acc": va_acc, "val_loss": va_loss})
        # best epoch = higher validation accuracy; on a tie the LOWER validation loss (otherwise an untrained epoch 1 that happens to
        # score 100% on a tiny validation set would be kept forever)
        if va_acc > best + 1e-4 or (va_acc >= best - 1e-4 and va_loss < best_loss - 1e-4):
            best, best_loss, bad = max(best, va_acc), va_loss, 0
            best_state = {k: v.clone() for k, v in model.state_dict().items()}
        else:
            bad += 1
            if bad >= patience:
                break
    model.load_state_dict(best_state)
    return model, log, best


def calibrate(p_unknown, default=0.70, target_fa=0.05):
    """smallest threshold with at most target_fa of the UNKNOWN validation clips accepted"""
    if p_unknown is None or len(p_unknown) == 0:
        return default, False
    conf = p_unknown.max(1)
    for t in np.round(np.arange(0.30, 0.995, 0.01), 2):
        if (conf >= t).mean() <= target_fa:
            return float(t), True
    return 0.99, True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("npz", nargs="+"); ap.add_argument("--out", default="seq_out")
    ap.add_argument("--models", default="bilstm,mopgru,transformer", help="any of bilstm, mopgru, transformer"); ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--patience", type=int, default=12); ap.add_argument("--min-steps", type=int, default=800, help="at least this many optimiser steps"); ap.add_argument("--hidden", type=int, default=64)
    ap.add_argument("--aug-copies", type=int, default=6); ap.add_argument("--per-class", type=int, default=0, help="cap on training clips per word (0 = all)")
    ap.add_argument("--signers"); ap.add_argument("--signer-regex"); ap.add_argument("--label-map")
    ap.add_argument("--unknown-classes", type=int, default=0); ap.add_argument("--drop-duplicates", action="store_true")
    ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()
    import torch
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(a.seed)

    items, skipped = dp.load_items(a.npz, dp.load_label_map(a.label_map))
    dup = dp.find_duplicates(items)
    if a.drop_duplicates:
        items, _ = dp.drop_duplicates(items)
    # unknown words: withheld from training completely
    words = sorted({it["label"] for it in items})
    counts = {w: sum(1 for it in items if it["label"] == w) for w in words}
    eligible = [w for w in words if counts[w] >= 4]
    unk_words = sorted(rng.permutation(eligible)[:a.unknown_classes].tolist()) if a.unknown_classes else []
    unk_items = [it for it in items if it["label"] in unk_words]
    known = [it for it in items if it["label"] not in unk_words]
    tr, va, te, info = dp.split_items(known, a.seed, dp.make_signer_of(a.signers, a.signer_regex), a.per_class or None)
    unk_idx = rng.permutation(len(unk_items)); h = len(unk_items) // 2
    unk_val = [unk_items[i] for i in unk_idx[:h]]; unk_test = [unk_items[i] for i in unk_idx[h:]]
    labels = sorted({it["label"] for it in tr}); lid = {l: i for i, l in enumerate(labels)}
    te = [it for it in te if it["label"] in lid]; va = [it for it in va if it["label"] in lid]
    print(f"words {len(labels)} | train/val/test clips {len(tr)}/{len(va)}/{len(te)} | unknown words {len(unk_words)} | split: {info['mode']}")
    if info["warning"]:
        print("WARNING:", info["warning"])

    Xtr, ytr_l = feats_for(tr, rng, a.aug_copies, mirror=True)
    ytr = [lid[l] for l in ytr_l]
    Xva, yva_l = plain(va) if va else (np.zeros((0, sm.FRAMES, sm.DIM), np.float32), [])
    yva = [lid[l] for l in yva_l]
    Xte, yte_l = plain(te)
    mean = Xtr.reshape(-1, sm.DIM).mean(0); std = np.maximum(Xtr.reshape(-1, sm.DIM).std(0), 0.05)
    Xuv = plain(unk_val)[0] if unk_val else None; Xut = plain(unk_test)[0] if unk_test else None

    results, logs, engines = {}, {}, {}
    for kind in [m.strip() for m in a.models.split(",") if m.strip()]:
        model, log, best = train_one(torch, kind, Xtr, ytr, Xva, yva, len(labels), a, mean, std)
        logs[kind] = log
        pu = predict(torch, model, Xuv, mean, std)[0] if Xuv is not None else None
        thr, calibrated = calibrate(pu)
        p, ms = predict(torch, model, Xte, mean, std)
        preds = []
        for i, truth in enumerate(yte_l):
            order = np.argsort(-p[i])
            preds.append({"truth": truth, "best": labels[order[0]], "accepted": bool(p[i][order[0]] >= thr), "top3": [labels[j] for j in order[:3]], "ms": ms})
        unk_rej = None
        if Xut is not None:
            pun, _ = predict(torch, model, Xut, mean, std); unk_rej = float((pun.max(1) < thr).mean())
        engines[kind] = {"preds": preds, "unknown_rejection": unk_rej, "threshold": thr, "calibrated": calibrated, "model": model, "val_acc": best}

    # DTW baseline: same training clips (<= 8 per word like the app's bank), same test clips (+ unknown test clips)
    base = out / "dtw"; base.mkdir(exist_ok=True)
    signs = {}
    for it in tr:
        signs.setdefault(it["label"], [])
        if len(signs[it["label"]]) < 8:
            signs[it["label"]].append(np.round(it["feats"], 4).tolist())
    (base / "train.json").write_text(json.dumps({"format": "isl-bridge-fewshot-v1", "frames": 16, "signs": signs}))
    (base / "val.json").write_text("[]")
    (base / "test.json").write_text(json.dumps([{"label": it["label"], "seq": it["feats"].tolist()} for it in te] +
                                               [{"label": "__unknown__", "seq": it["feats"].tolist()} for it in unk_test]))
    res = run_node(base, "current")["predictions"]
    known_p = [p for p in res if p["truth"] != "__unknown__"]
    unk_p = [p for p in res if p["truth"] == "__unknown__"]
    engines["dtw_knn"] = {"preds": known_p, "unknown_rejection": (float(np.mean([not p["accepted"] for p in unk_p])) if unk_p else None),
                          "threshold": None, "calibrated": False}

    lines = ["# Sequence recognisers vs KNN/DTW", "",
             f"- words in training: {len(labels)}; clips train/val/test: {len(tr)}/{len(va)}/{len(te)} (training clips are augmented x{a.aug_copies} + mirror for the neural models)",
             f"- split: **{info['mode']}**" + (f" (test signers {info.get('test_signers')}, val signers {info.get('val_signers')})" if info["mode"] == "signer" else ""),
             f"- unknown words withheld from training: {unk_words or 'none (unknown rejection NOT measured)'}",
             f"- duplicate clips found: exact {len(dup['exact_duplicates'])}, near {len(dup['near_duplicates'])}, same-clip-different-label {len(dup['label_conflicts'])}"
             + (" (removed)" if a.drop_duplicates else " (kept)"), f"- clips with no usable hand skipped: {skipped}"]
    if info["warning"]:
        lines.append(f"- **WARNING**: {info['warning']}")
    keys = ["clips", "top1", "top3", "accepted_share", "correct_and_accepted", "accuracy_when_accepted", "confidently_wrong", "macro_precision", "macro_recall", "macro_f1", "median_ms"]
    table, summary = {}, {}
    for name, e in engines.items():
        m = metrics(e["preds"], labels)
        table[name] = m
        summary[name] = {k: m.get(k) for k in keys} | {"unknown_rejection": e["unknown_rejection"], "threshold": e["threshold"], "threshold_calibrated_on_unknown_words": e["calibrated"]}
        top = confusion(e["preds"], labels, out / f"confusion_{name}.csv")
        summary[name]["top_confusions"] = [(int(n), t, pp) for n, t, pp in top]
    names = list(engines)
    fmt = lambda v: "-" if v is None else (f"{100 * v:.1f}%" if isinstance(v, float) and v <= 1 else f"{v:.2f}")
    lines += ["", "## Test set (same clips for every engine)", "", "| metric | " + " | ".join(names) + " |", "|---|" + "---|" * len(names)]
    for k in keys + ["unknown_rejection", "threshold"]:
        lines.append(f"| {k} | " + " | ".join(fmt(summary[n].get(k)) for n in names) + " |")
    lines += ["", "unknown_rejection = share of withheld-word test clips the engine refused to name (higher is better). confidently_wrong = share of known test clips named wrongly.",
              "Training accuracy is in training_log.json; it is not a measure of quality."]
    for n in names:
        lines.append(f"- {n}: most common confusions (count, true, predicted): {summary[n]['top_confusions'][:5]}")
    (out / "report.md").write_text("\n".join(lines), encoding="utf-8")
    (out / "results.json").write_text(json.dumps({"split": info, "engines": summary}, indent=1, default=str))
    (out / "training_log.json").write_text(json.dumps(logs))
    if "bilstm" in engines:
        e = engines["bilstm"]
        meta = {"trained_on": [Path(p).name for p in a.npz], "words": len(labels), "split": info["mode"], "seed": a.seed, "val_acc": e["val_acc"],
                "threshold_calibrated_on_unknown_words": e["calibrated"], "verified_by_isl_signer": False}
        (out / "seqmodel.json").write_text(json.dumps(sm.export_bilstm(e["model"], labels, mean, std, e["threshold"], meta), separators=(",", ":")))
    if "mopgru" in engines:
        e = engines["mopgru"]
        meta = {"trained_on": [Path(p).name for p in a.npz], "words": len(labels), "split": info["mode"], "seed": a.seed, "val_acc": e["val_acc"],
                "threshold_calibrated_on_unknown_words": e["calibrated"], "verified_by_isl_signer": False}
        (out / "seqmodel_mopgru.json").write_text(json.dumps(sm.export_mopgru(e["model"], labels, mean, std, e["threshold"], meta), separators=(",", ":")))
    if "transformer" in engines:
        torch.save({"state": engines["transformer"]["model"].state_dict(), "labels": labels, "mean": mean, "std": std}, out / "transformer.pt")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
