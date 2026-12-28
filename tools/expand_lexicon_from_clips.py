"""
expand_lexicon_from_clips.py - give every recorded clip a lexicon entry so the word is SIGNED instead of fingerspelled.

  python tools/expand_lexicon_from_clips.py            (from the project folder; safe to re-run, only adds missing entries)

Reads frontend/public/signs/clips/index.json (the SilentTalk-derived motions) and adds entries to backend/isl/lexicon.json.
gloss = clip name in capitals ("good morning" -> GOOD-MORNING).  The frontend already plays a clip whenever the gloss matches
a clip name (src/sign/clips.js), so no other file changes.

Honest limits: the clip names come from SilentTalk and the motions were generated from HamNoSys notation. status stays
"unverified" - nobody has checked these against ISLRTC or a signer.  Skipped on purpose: single letters, numbers/clock times
(handled by the number logic), names that are not plain words, and a few labels that describe a hand shape, not a word.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEX = ROOT / "backend/isl/lexicon.json"
IDX = ROOT / "frontend/public/signs/clips/index.json"

SKIP_NAMES = {"la", "hun", "fingerspell", "closed hand", "open hand", "educational terms", "put on left", "change back",
              "minicom", "climbup", "climbdown", "atlast", "ballon", "bangali", "lakhnow"}
NUMBER_WORDS = {"one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
                "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty",
                "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "clock", "rupee", "past", "quarter", "half"}
MONTHS = {"january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"}

lex_doc = json.loads(LEX.read_text(encoding="utf-8"))
signs = lex_doc["signs"]
known = {w.lower() for e in signs.values() for w in e["words"]}
clips = json.loads(IDX.read_text(encoding="utf-8"))["clips"]

# plural / variant forms that must share the sign of the word they came from (no duplicate meaning)
MERGE = {"children": "child", "colours": "colour", "vegetables": "vegetable", "hers": "her"}
for variant, base in MERGE.items():
    target = next((g for g, e in signs.items() if base in e["words"]), None)
    auto = variant.upper().replace(" ", "-")
    if auto in signs and signs[auto].get("source") == "SilentTalk clip name (unverified)":
        del signs[auto]
    if target and variant not in signs[target]["words"]:
        signs[target]["words"].append(variant)
known = {w.lower() for e in signs.values() for w in e["words"]}

added = []
for name in sorted(clips):
    if not re.fullmatch(r"[a-z]+(?: [a-z]+){0,3}", name) or len(name) < 2 or name in SKIP_NAMES:
        continue
    if set(name.split()) & NUMBER_WORDS and name not in MONTHS:
        continue
    gloss = name.upper().replace(" ", "-")
    if name in known or gloss in signs:
        continue
    signs[gloss] = {"words": [name], "cat": "time" if name in MONTHS else "other", "status": "unverified",
                    "source": "SilentTalk clip name (unverified)"}
    added.append(gloss)

LEX.write_text(json.dumps(lex_doc, indent=1, ensure_ascii=False), encoding="utf-8")
print(f"added {len(added)} entries; lexicon now has {len(signs)} glosses")
