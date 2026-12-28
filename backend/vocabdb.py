"""
vocabdb.py - SQLite storage (stdlib only) for
  * vocabulary    : every gloss the avatar knows, seeded from isl/lexicon.json, with its verification status
  * custom_signs  : labels the user added, ALWAYS tier "custom" (never presented as official ISL)
  * model_versions: recogniser files found on disk, identified by content hash
  * corrections   : "wrong sign" feedback, stored only when the request says the person consented; always verified=0
No correction is ever used to retrain anything automatically.
"""
import hashlib
import json
import os
import re
import sqlite3
import time
from pathlib import Path

HERE = Path(__file__).parent
DB_PATH = Path(os.getenv("HASTAVANI_DB", HERE / "data" / "hastavani.db"))
LEXICON = HERE / "isl" / "lexicon.json"
MODEL_DIRS = [HERE.parent / "frontend" / "public" / "recogniser", HERE.parent / "frontend" / "public" / "models"]
LABEL_RE = re.compile(r"^[a-z0-9][a-z0-9 _-]{0,39}$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS vocabulary (gloss TEXT PRIMARY KEY, words TEXT NOT NULL, category TEXT, status TEXT NOT NULL, tier TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS custom_signs (label TEXT PRIMARY KEY, english TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS model_versions (sha TEXT PRIMARY KEY, name TEXT NOT NULL, bytes INTEGER NOT NULL, seen REAL NOT NULL, kind TEXT);
CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, predicted TEXT NOT NULL, corrected TEXT NOT NULL,
  confidence REAL, model_version TEXT, verified INTEGER NOT NULL DEFAULT 0);
"""


def connect(path=None):
    p = Path(path or DB_PATH)
    p.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(p, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    return con


def seed_vocabulary(con, lexicon_path=LEXICON):
    """(re)load the avatar lexicon; custom signs and corrections are untouched"""
    signs = json.loads(Path(lexicon_path).read_text(encoding="utf-8"))["signs"]
    rows = [(g, json.dumps(e.get("words", [])), e.get("cat"), e.get("status", "unverified"),
             "verified" if e.get("status") == "verified" else "unverified") for g, e in signs.items()]
    con.executemany("INSERT OR REPLACE INTO vocabulary VALUES (?,?,?,?,?)", rows)
    con.commit()
    return len(rows)


def scan_models(con, dirs=MODEL_DIRS):
    n = 0
    for d in dirs:
        if not Path(d).is_dir():
            continue
        for f in sorted(Path(d).iterdir()):
            if f.suffix.lower() in (".json", ".glb", ".onnx", ".bin") and f.is_file():
                sha = hashlib.sha256(f.read_bytes()).hexdigest()[:16]
                con.execute("INSERT OR IGNORE INTO model_versions VALUES (?,?,?,?,?)", (sha, f.name, f.stat().st_size, time.time(), f.suffix.lstrip(".")))
                n += 1
    con.commit()
    return n


def list_vocab(con, q="", tier=None, limit=200, offset=0):
    q = (q or "").strip().lower()
    out = []
    for r in con.execute("SELECT gloss, words, category, status, tier FROM vocabulary ORDER BY gloss"):
        if tier and r["tier"] != tier:
            continue
        words = json.loads(r["words"])
        if q and q not in r["gloss"].lower() and not any(q in w.lower() for w in words):
            continue
        out.append({"gloss": r["gloss"], "words": words, "category": r["category"], "status": r["status"], "tier": r["tier"]})
    if tier in (None, "custom"):
        for r in con.execute("SELECT label, english FROM custom_signs ORDER BY label"):
            if not q or q in r["label"] or q in r["english"].lower():
                out.append({"gloss": r["label"].upper(), "words": [r["english"]], "category": "custom", "status": "user-taught", "tier": "custom"})
    return {"total": len(out), "items": out[offset:offset + limit]}


class DuplicateLabel(Exception):
    pass


def add_custom(con, label, english):
    label = (label or "").strip().lower()
    english = (english or "").strip()
    if not LABEL_RE.match(label):
        raise ValueError("Label must be 1-40 letters, digits, spaces, - or _")
    if not english:
        raise ValueError("English meaning is required")
    if con.execute("SELECT 1 FROM custom_signs WHERE label=?", (label,)).fetchone() or \
       con.execute("SELECT 1 FROM vocabulary WHERE lower(gloss)=?", (label,)).fetchone():
        raise DuplicateLabel(label)
    con.execute("INSERT INTO custom_signs VALUES (?,?,?)", (label, english, time.time()))
    con.commit()


def add_correction(con, predicted, corrected, confidence, model_version, consent):
    if consent is not True:
        raise PermissionError("Consent is required to store a correction")
    predicted, corrected = (predicted or "").strip(), (corrected or "").strip()
    if not predicted or not corrected or predicted == corrected:
        raise ValueError("Need two different, non-empty labels")
    cur = con.execute("INSERT INTO corrections (at, predicted, corrected, confidence, model_version, verified) VALUES (?,?,?,?,?,0)",
                      (time.time(), predicted, corrected, confidence, model_version or "unknown"))
    con.commit()
    return cur.lastrowid
