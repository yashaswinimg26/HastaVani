"""
build_sign_map.py - writes/updates frontend/public/signs/sign_map.json: which sign token plays which animation.

  python build_sign_map.py            (from the signs/ folder)

For every sign in backend/isl/lexicon.json it makes sure there is an entry.  An entry only gets an "asset" when the
animation really exists in frontend/public/signs/library.json - nothing is guessed.  Fields you edit by hand
(verified, source, note) are kept on re-run.  "verified" must stay false until an ISL signer / ISLRTC material has
confirmed that sign; the page shows the difference.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEX = ROOT / "backend/isl/lexicon.json"
LIB = ROOT / "frontend/public/signs/library.json"
OUT = ROOT / "frontend/public/signs/sign_map.json"

lex = json.load(open(LEX, encoding="utf-8"))["signs"]
lib = json.load(open(LIB, encoding="utf-8"))
old = json.load(open(OUT, encoding="utf-8"))["tokens"] if OUT.exists() else {}

tokens = {}
for gloss in sorted(set(lex) | set(lib["words"])):
    prev = old.get(gloss, {})
    has = gloss in lib["words"]
    tokens[gloss] = {
        "asset": {"type": "word", "key": gloss} if has else None,
        "verified": bool(prev.get("verified", False)) if has else False,
        "source": prev.get("source") or ("Sign-Kit pose data (igennova/Avatar-based-ISL-Toolkit)" if has else None),
        "note": prev.get("note") or ("" if has else "no animation asset yet: fingerspelled as a fallback"),
    }
doc = {
    "_readme": "Maps sign tokens (glosses) to animation assets in library.json. asset=null means no animation exists. "
               "verified=true only after an ISL signer/ISLRTC reference confirmed the sign. Regenerate: python signs/build_sign_map.py",
    "tokens": tokens,
}
OUT.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
n = sum(1 for t in tokens.values() if t["asset"])
print(f"{OUT}: {len(tokens)} tokens, {n} with an animation, {len(tokens)-n} without")
