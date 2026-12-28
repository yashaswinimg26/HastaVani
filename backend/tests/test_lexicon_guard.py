"""Guards the verified/unverified honesty rule: nothing may claim 'verified' without a reference and a verifier."""
import json
from pathlib import Path

LEX = Path(__file__).resolve().parents[1] / "isl" / "lexicon.json"
ALLOWED = {"unverified", "verified", "animated"}


def signs():
    return json.loads(LEX.read_text(encoding="utf-8"))["signs"]


def test_status_values_known():
    bad = {g: v.get("status") for g, v in signs().items() if v.get("status") not in ALLOWED}
    assert not bad, bad


def test_no_verified_without_evidence():
    # 'verified' / 'animated' need a reference URL/note AND a verified_by name.
    missing = [g for g, v in signs().items()
               if v.get("status") in ("verified", "animated") and not (v.get("reference") and v.get("verified_by"))]
    assert not missing, f"marked verified without reference+verified_by: {missing[:10]}"


def test_every_entry_has_words():
    assert all(v.get("words") for v in signs().values())
