#!/usr/bin/env python3
"""Write a CSV for a signer / ISLRTC check of the glosses that currently have an animation clip.

  python tools/validation_sheet.py            ->  validation_sheet.csv

Fill 'reference_url' (an ISLRTC dictionary page or video), 'verified_by' and 'date', set 'result'
to ok / wrong / unsure, then run:  python tools/validation_sheet.py --apply validation_sheet.csv
--apply only sets status "verified" for rows with result=ok AND reference_url AND verified_by; it writes
backend/isl/lexicon.json.new (it never overwrites the original) so you can review the diff first.
"""
import argparse, csv, json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEX = ROOT / "backend/isl/lexicon.json"
CLIPS = ROOT / "frontend/public/signs/clips/index.json"
COLS = ["gloss", "example_words", "has_clip", "clip_file", "reference_url", "result", "verified_by", "date", "notes"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="validation_sheet.csv"); ap.add_argument("--apply")
    a = ap.parse_args()
    lex = json.loads(LEX.read_text(encoding="utf-8"))
    if a.apply:
        n = 0
        for r in csv.DictReader(open(a.apply, encoding="utf-8")):
            e = lex["signs"].get(r["gloss"])
            if e and r["result"].strip().lower() == "ok" and r["reference_url"].strip() and r["verified_by"].strip():
                e.update(status="verified", reference=r["reference_url"].strip(), verified_by=r["verified_by"].strip(), verified_on=r["date"].strip()); n += 1
        out = LEX.with_suffix(".json.new"); out.write_text(json.dumps(lex, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{n} glosses marked verified -> {out} (review, then replace lexicon.json yourself)"); return
    clips = json.loads(CLIPS.read_text(encoding="utf-8")).get("clips", {}) if CLIPS.exists() else {}
    keys = {k.lower(): k for k in (clips if isinstance(clips, dict) else [c.get("gloss", "") for c in clips])}
    with open(a.out, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(COLS)
        for g, v in lex["signs"].items():
            k = keys.get(g.lower())
            w.writerow([g, "|".join(v["words"][:4]), "yes" if k else "no", k or "", "", "", "", "", ""])
    print(f"wrote {a.out}: {len(lex['signs'])} glosses, {sum(1 for g in lex['signs'] if g.lower() in keys)} with a clip")


if __name__ == "__main__":
    main()
