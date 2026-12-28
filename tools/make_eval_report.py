#!/usr/bin/env python3
"""
make_eval_report.py - turns the REAL outputs of the evaluation tools into one report. It never makes up a number:
anything that was not measured is listed as NOT MEASURED together with the command that measures it.

  python tools/make_eval_report.py --bank eval_out/results.json --seq seq_out/results.json --speech speech_out/summary.json \
        [--baseline old_eval_out/results.json] --out EVALUATION_REPORT.md

Inputs come from:  tools/eval_bank.py (few-shot / DTW), tools/train_sequence.py (BiLSTM, GRU, Transformer), tools/eval_speech.py (WER etc.).
"""
import argparse
import json
from pathlib import Path

CHECKLIST = [  # (requirement, where it comes from, command that measures it)
    ("Accuracy (top-1 / top-3)", "bank/seq", "python tools/eval_bank.py INCLUDE_features.npz --signers signers.csv"),
    ("Precision / Recall / F1 (macro)", "bank/seq", "same as above"),
    ("Confusion matrix", "csv", "same as above (confusion_*.csv)"),
    ("Unknown-sign rejection", "unknown", "python tools/train_sequence.py INCLUDE_features.npz --unknown-classes 5"),
    ("Inference latency (median / p95 ms)", "latency", "same as above (median_ms, p95_ms)"),
    ("Signer-independent split", "signer", "give --signers or --signer-regex; otherwise the split is by video and numbers may be optimistic"),
    ("Word Error Rate (speech)", "wer", "python tools/eval_speech.py --manifest manifest.csv"),
]


def load(p):
    if not p:
        return None
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


def scalars(d, prefix=""):
    """flatten nested dicts to {path: number}"""
    out = {}
    if isinstance(d, dict):
        for k, v in d.items():
            if str(k).startswith("_"):
                continue
            out.update(scalars(v, f"{prefix}{k}."))
    elif isinstance(d, (int, float)) and not isinstance(d, bool):
        out[prefix[:-1]] = d
    return out


def fmt(v):
    return f"{v:.3f}" if isinstance(v, float) else str(v)


def table(title, res, base=None):
    if res is None:
        return [f"## {title}", "", "**NOT MEASURED** (file not provided or not found).", ""]
    flat = scalars(res)
    bflat = scalars(base) if base else {}
    head = "| metric | value |" + (" before | change |" if base else "")
    lines = [f"## {title}", "", head, "|---|---|" + ("---|---|" if base else "")]
    for k in sorted(flat):
        row = f"| {k} | {fmt(flat[k])} |"
        if base:
            b = bflat.get(k)
            row += f" {fmt(b) if b is not None else 'n/a'} | {fmt(round(flat[k] - b, 4)) if b is not None else 'n/a'} |"
        lines.append(row)
    return lines + [""]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank"); ap.add_argument("--seq"); ap.add_argument("--speech")
    ap.add_argument("--baseline", help="results.json of an EARLIER run of the same tool, to show before/after")
    ap.add_argument("--out", default="EVALUATION_REPORT.md")
    a = ap.parse_args(argv)
    bank, seq, speech, base = load(a.bank), load(a.seq), load(a.speech), load(a.baseline)
    keys = set()
    for r in (bank, seq, speech):
        keys |= set(scalars(r)) if r else set()
    low = " ".join(keys).lower()
    status = {
        "bank/seq": any(x in low for x in ("top1", "accuracy")),
        "csv": any(p and list(Path(p).parent.glob("confusion_*.csv")) for p in (a.bank, a.seq)),
        "unknown": any(x in low for x in ("unknown", "reject")),
        "latency": "median_ms" in low or "p95_ms" in low,
        "signer": any(p and (Path(p).parent / "report.md").is_file() and "split: **signer**" in (Path(p).parent / "report.md").read_text(encoding="utf-8") for p in (a.bank, a.seq)),
        "wer": "wer" in low,
    }
    L = ["# HastaVani evaluation report", "",
         "Every number below was copied from a results file written by an evaluation tool. Nothing is estimated or typed in by hand.",
         "Training accuracy is never reported here. If the split was by video rather than by signer, numbers can be optimistic.", "",
         "## Requirement checklist", "", "| requirement | status | how to measure |", "|---|---|---|"]
    for name, key, cmd in CHECKLIST:
        ok = status.get(key) or (key == "bank/seq" and status["bank/seq"])
        L.append(f"| {name} | {'measured' if ok else '**NOT MEASURED**'} | {'see sections below' if ok else '`' + cmd + '`'} |")
    L.append("")
    L += table("Few-shot / DTW recogniser (tools/eval_bank.py)", bank, base if bank is not None and base is not None else None)
    L += table("Sequence models (tools/train_sequence.py)", seq)
    L += table("Speech to text and translation (tools/eval_speech.py)", speech)
    L += ["## Not covered by these tools", "",
          "- Avatar animation correctness: needs an ISL signer's review (tools/validation_sheet.py makes the sheet).",
          "- Sentence-level translation quality for continuous signing: needs a continuous-sign dataset and references.",
          "- Different lighting, camera angles and unseen real signers: needs recordings made on purpose.", ""]
    Path(a.out).write_text("\n".join(L), encoding="utf-8")
    return a.out, status


if __name__ == "__main__":
    out, st = main()
    print("wrote", out, {k: v for k, v in st.items()})
