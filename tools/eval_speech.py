#!/usr/bin/env python3
"""Measure speech-side quality against YOUR reference files (nothing is invented here).

  python tools/eval_speech.py --manifest speech_eval.csv --server http://127.0.0.1:8000

CSV columns (UTF-8, header row):  audio,reference_kn,reference_en
  audio         path of a recording (webm/wav/mp3...). Leave blank to skip ASR for that row.
  reference_kn  the correct Kannada transcript (you type it). Used for ASR WER / CER.
  reference_en  a correct English translation (optional). Used for translation chrF / BLEU.

Reports: ASR WER and CER (code-mixed Kannada/English is fine: words are split on spaces),
translation chrF and BLEU (sentence-level, own implementation, no extra packages) and latency.
Writes speech_eval_report.md next to the CSV. Needs the backend running with a real key to get
meaningful numbers; with the mock Sarvam used in tests the numbers only prove the script works.
"""
import argparse, csv, json, math, statistics, time, unicodedata, urllib.request, uuid
from collections import Counter
from pathlib import Path


def norm(s):
    s = unicodedata.normalize("NFC", s or "").lower()
    return "".join(ch for ch in s if ch.isalnum() or ch.isspace() or unicodedata.category(ch).startswith("M")).split()


def edit_distance(a, b):
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    return edit_distance(r, h) / max(1, len(r))


def cer(ref, hyp):
    r, h = list(" ".join(norm(ref))), list(" ".join(norm(hyp)))
    return edit_distance(r, h) / max(1, len(r))


def _ngrams(seq, n):
    return Counter(tuple(seq[i:i + n]) for i in range(len(seq) - n + 1))


def chrf(ref, hyp, n=6, beta=2.0):
    r, h = " ".join(norm(ref)).replace(" ", ""), " ".join(norm(hyp)).replace(" ", "")
    ps, rs = [], []
    for k in range(1, n + 1):
        rg, hg = _ngrams(r, k), _ngrams(h, k)
        if not rg or not hg:
            continue
        ov = sum((rg & hg).values())
        ps.append(ov / sum(hg.values())); rs.append(ov / sum(rg.values()))
    if not ps:
        return 0.0
    p, rc = sum(ps) / len(ps), sum(rs) / len(rs)
    return 0.0 if p + rc == 0 else 100 * (1 + beta ** 2) * p * rc / (beta ** 2 * p + rc)


def bleu(ref, hyp, n=4):
    r, h = norm(ref), norm(hyp)
    if not h:
        return 0.0
    logs = []
    for k in range(1, n + 1):  # add-one smoothing for k>1 so short sentences are not all zero
        hg, rg = _ngrams(h, k), _ngrams(r, k)
        tot = max(1, sum(hg.values()))
        ov = sum((hg & rg).values())
        logs.append(math.log((ov + (k > 1)) / (tot + (k > 1))) if ov + (k > 1) else -1e9)
    bp = 1.0 if len(h) > len(r) else math.exp(1 - len(r) / len(h))
    return 100 * bp * math.exp(sum(logs) / n)


def post_audio(server, path):
    b = uuid.uuid4().hex
    data = Path(path).read_bytes()
    body = (f'--{b}\r\nContent-Disposition: form-data; name="audio"; filename="{Path(path).name}"\r\n'
            f'Content-Type: application/octet-stream\r\n\r\n').encode() + data + f"\r\n--{b}--\r\n".encode()
    req = urllib.request.Request(server + "/api/transcribe", body, {"Content-Type": f"multipart/form-data; boundary={b}"})
    return json.load(urllib.request.urlopen(req, timeout=120))["text"]


def post_translate(server, kn):
    req = urllib.request.Request(server + "/api/translate", json.dumps({"text": kn}).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=120))["english"]


def evaluate(rows, asr, translate):
    """rows: dicts with audio/reference_kn/reference_en. asr(path)->text, translate(kn)->en."""
    out, lat_asr, lat_tr = [], [], []
    for r in rows:
        rec = {"audio": r.get("audio", ""), "ref_kn": r.get("reference_kn", ""), "ref_en": r.get("reference_en", "")}
        kn = rec["ref_kn"]
        if rec["audio"]:
            t0 = time.perf_counter(); hyp = asr(rec["audio"]); lat_asr.append(time.perf_counter() - t0)
            rec.update(hyp_kn=hyp, wer=wer(rec["ref_kn"], hyp), cer=cer(rec["ref_kn"], hyp)); kn = hyp
        if rec["ref_en"] and kn:
            t0 = time.perf_counter(); en = translate(kn); lat_tr.append(time.perf_counter() - t0)
            rec.update(hyp_en=en, chrf=chrf(rec["ref_en"], en), bleu=bleu(rec["ref_en"], en))
        out.append(rec)
    def avg(k): v = [o[k] for o in out if k in o]; return (statistics.mean(v), len(v)) if v else (None, 0)
    def pct(v, q): return sorted(v)[min(len(v) - 1, int(q * len(v)))] if v else None
    summary = {"WER": avg("wer"), "CER": avg("cer"), "chrF": avg("chrf"), "BLEU": avg("bleu"),
               "asr_latency_p50_s": pct(lat_asr, .5), "asr_latency_p95_s": pct(lat_asr, .95),
               "translate_latency_p50_s": pct(lat_tr, .5), "translate_latency_p95_s": pct(lat_tr, .95)}
    return out, summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True); ap.add_argument("--server", default="http://127.0.0.1:8000")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    base = Path(a.manifest).parent
    rows = list(csv.DictReader(open(a.manifest, encoding="utf-8")))
    for r in rows:
        if r.get("audio") and not Path(r["audio"]).is_absolute():
            r["audio"] = str(base / r["audio"])
    out, s = evaluate(rows, lambda p: post_audio(a.server, p), lambda k: post_translate(a.server, k))
    f = lambda v: "n/a" if v is None else (f"{v[0]:.3f} over {v[1]} clips" if isinstance(v, tuple) else f"{v:.2f}")
    lines = ["# Speech evaluation", "", f"Server: {a.server}  |  rows: {len(rows)}", "",
             "Lower is better for WER/CER; higher for chrF/BLEU. Only as good as YOUR references.", "",
             "| metric | value |", "|---|---|"] + [f"| {k} | {f(v)} |" for k, v in s.items()]
    lines += ["", "## Per row", "", "| audio | ref | heard | WER | CER |", "|---|---|---|---|---|"]
    for o in out:
        lines.append(f"| {Path(o['audio']).name} | {o['ref_kn']} | {o.get('hyp_kn','')} | {o.get('wer',float('nan')):.2f} | {o.get('cer',float('nan')):.2f} |")
    rp = Path(a.out) if a.out else base / "speech_eval_report.md"
    rp.write_text("\n".join(lines), encoding="utf-8"); print("\n".join(lines[:14])); print("written", rp)


if __name__ == "__main__":
    main()
