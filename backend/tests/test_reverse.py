import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import pytest  # noqa: E402
from reverse import tokens_to_english  # noqa: E402


def test_name_question_uses_phrase_table():
    r = tokens_to_english(["YOUR", "NAME", "WHAT"])
    assert r["english"] == "What is your name?" and r["method"] == "phrase" and r["question"]


def test_single_sign_phrase():
    assert tokens_to_english(["thankyou"])["english"] == "Thank you."


def test_unknown_sequence_is_literal_and_flagged():
    r = tokens_to_english(["father", "hospital"])
    assert r["method"] == "literal" and r["english"] == "Father hospital."


def test_wh_word_moves_first_in_literal_mode():
    r = tokens_to_english(["train", "when"])
    assert r["english"] == "When train?" and r["method"] == "literal"


def test_empty_is_an_error():
    with pytest.raises(ValueError):
        tokens_to_english(["  ", "123"])


def test_endpoint_validation_and_missing_key(monkeypatch):
    from fastapi.testclient import TestClient
    import main

    c = TestClient(main.app)
    assert c.post("/api/signs-to-sentence", json={"tokens": []}).status_code == 422
    assert c.post("/api/signs-to-sentence", json={"tokens": ["hello"]}).json()["english"] == "Hello."
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)
    r = c.post("/api/speak", json={"text": "ನಮಸ್ಕಾರ"})
    assert r.status_code == 500 and "SARVAM_API_KEY" in r.json()["detail"]


def test_kannada_and_english_accepted_others_rejected(monkeypatch):
    from fastapi.testclient import TestClient
    import main, reverse

    async def fake_translate(text, code="kn-IN"):
        assert code == "kn-IN"
        return "ಕನ್ನಡ"

    monkeypatch.setattr(reverse, "english_to_language", fake_translate)
    c = TestClient(main.app)
    assert list(c.get("/api/languages").json()["languages"]) == ["kn-IN", "en-IN", "hi-IN", "ta-IN", "te-IN"]
    r = c.post("/api/sign2speech", json={"tokens": ["hello"]}).json()
    assert r["language"] == "kn-IN" and r["kannada"] == "ಕನ್ನಡ"
    assert c.post("/api/sign2speech", json={"tokens": ["hello"], "language": "mr-IN"}).status_code == 400


def test_english_pipeline_skips_translation():
    from fastapi.testclient import TestClient
    import main
    c = TestClient(main.app)
    r = c.post("/api/pipeline", json={"text": "Thank you.", "language": "en-IN"}).json()
    assert r["english"] == "Thank you." and r["translate_model"] == "none" and r["isl"]["gloss"] == ["THANK-YOU"]
    assert c.post("/api/pipeline", json={"text": "  ", "language": "en-IN"}).status_code == 400
    assert c.post("/api/transcribe", files={"audio": ("a.webm", b"x", "audio/webm")}, data={"language": "xx"}).status_code == 400


def test_service_phrases_both_signing_orders():
    # entries are UNVERIFIED by an ISL signer; both common orders map to the same English so a different order is not misread
    for toks, eng in [(["need", "doctor"], "I need a doctor."), (["doctor", "need"], "I need a doctor."),
                      (["where", "toilet"], "Where is the toilet?"), (["toilet", "where"], "Where is the toilet?"),
                      (["want", "water"], "I want water."), (["help", "me"], "Help me.")]:
        r = tokens_to_english(toks)
        assert r["english"] == eng and r["method"] == "phrase", (toks, r)
    assert tokens_to_english(["need", "doctor"])["question"] is False
    assert tokens_to_english(["toilet", "where"])["question"] is True
