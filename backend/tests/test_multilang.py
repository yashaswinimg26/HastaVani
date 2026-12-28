"""v26: Speech to ISL accepts Kannada, English, Hindi, Tamil and Telugu. Sarvam is replaced by a fake (no network, no key)."""
import os
import sys

import httpx
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from fastapi.testclient import TestClient  # noqa: E402

LANGS = ["kn-IN", "en-IN", "hi-IN", "ta-IN", "te-IN"]
SAMPLE = {"kn-IN": "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?", "hi-IN": "आपका घर कहाँ है?", "ta-IN": "உங்கள் வீடு எங்கே?", "te-IN": "మీ ఇల్లు ఎక్కడ?"}
ENGLISH = "Where is your home?"


@pytest.fixture()
def env(monkeypatch):
    for k in ("HASTAVANI_ENV", "ADMIN_TOKEN", "TRUSTED_PROXY", "MAX_BODY_MB"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("RATE_LIMIT_HEAVY_PER_MIN", "1000")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "1000")
    monkeypatch.setenv("SARVAM_API_KEY", "k")
    for m in ("main", "security", "api_extra", "reverse"):
        sys.modules.pop(m, None)
    import main
    calls = []

    async def fake_post(self, url, **kw):
        calls.append((url, kw))
        req = httpx.Request("POST", url)
        if url.endswith("/translate"):
            target = (kw.get("json") or {}).get("target_language_code")
            return httpx.Response(200, json={"translated_text": ENGLISH if target == "en-IN" else f"T[{target}]"}, request=req)
        if url.endswith("/text-to-speech"):
            import base64
            return httpx.Response(200, json={"audios": [base64.b64encode(b"RIFFfakewav").decode()]}, request=req)
        form = kw.get("data") or {}
        return httpx.Response(200, json={"transcript": SAMPLE.get(form.get("language_code"), ENGLISH), "language_code": form.get("language_code")}, request=req)

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    return TestClient(main.app), main, calls


@pytest.mark.parametrize("lang", LANGS)
def test_transcribe_sends_chosen_language_to_sarvam(env, lang):
    c, main, calls = env
    r = c.post("/api/transcribe", files={"audio": ("a.webm", b"x", "audio/webm")}, data={"language": lang})
    assert r.status_code == 200, r.text
    assert calls[-1][1]["data"]["language_code"] == lang
    assert r.json()["text"] == SAMPLE.get(lang, ENGLISH)


@pytest.mark.parametrize("lang", ["kn-IN", "hi-IN", "ta-IN", "te-IN"])
def test_pipeline_translates_from_that_language(env, lang):
    c, main, calls = env
    r = c.post("/api/pipeline", json={"text": SAMPLE[lang], "language": lang})
    assert r.status_code == 200, r.text
    j = r.json()
    assert calls[-1][1]["json"]["source_language_code"] == lang and calls[-1][1]["json"]["target_language_code"] == "en-IN"
    assert j["english"] == ENGLISH and j["source_text"] == SAMPLE[lang] and j["source_language"] == lang and j["language"] == lang
    assert j["kannada"] == (SAMPLE[lang] if lang == "kn-IN" else "")      # old field: Kannada input only
    assert j["isl"]["signs"], "the ISL pipeline must still produce signs"


def test_same_meaning_gives_same_avatar_signs_in_every_language(env):
    c, main, calls = env
    seqs = {}
    for lang in LANGS:
        text = SAMPLE.get(lang, ENGLISH)
        seqs[lang] = c.post("/api/pipeline", json={"text": text, "language": lang}).json()["isl"]["gloss"]
    assert all(s == seqs["en-IN"] for s in seqs.values()), seqs
    assert seqs["en-IN"][-1] == "HOME" or "HOME" in seqs["en-IN"]


def test_english_makes_no_network_call(env):
    c, main, calls = env
    r = c.post("/api/pipeline", json={"text": "Thank you.", "language": "en-IN"}).json()
    assert r["isl"]["gloss"] == ["THANK-YOU"] and r["source_text"] == "" and r["translate_model"] == "none"
    assert calls == []


def test_default_language_is_still_kannada(env):
    c, main, calls = env
    r = c.post("/api/pipeline", json={"text": SAMPLE["kn-IN"]}).json()
    assert calls[-1][1]["json"]["source_language_code"] == "kn-IN" and r["language"] == "kn-IN" and r["kannada"] == SAMPLE["kn-IN"]


@pytest.mark.parametrize("path,body", [("/api/pipeline", {"text": "x", "language": "mr-IN"}), ("/api/translate", {"text": "x", "language": "xx"})])
def test_unsupported_language_is_400_and_names_the_allowed_ones(env, path, body):
    c, main, calls = env
    r = c.post(path, json=body)
    assert r.status_code == 400 and "hi-IN" in r.json()["detail"] and "te-IN" in r.json()["detail"]
    r = c.post("/api/transcribe", files={"audio": ("a.webm", b"x", "audio/webm")}, data={"language": "mr-IN"})
    assert r.status_code == 400
    assert calls == []


def test_translate_endpoint_per_language_and_english_passthrough(env):
    c, main, calls = env
    assert c.post("/api/translate", json={"text": SAMPLE["ta-IN"], "language": "ta-IN"}).json()["english"] == ENGLISH
    assert calls[-1][1]["json"]["source_language_code"] == "ta-IN"
    n = len(calls)
    assert c.post("/api/translate", json={"text": " Hello ", "language": "en-IN"}).json() == {"english": "Hello", "model": "none", "chunks": 0}
    assert len(calls) == n
    c.post("/api/translate", json={"text": SAMPLE["kn-IN"]})            # no language = Kannada, as before v26
    assert calls[-1][1]["json"]["source_language_code"] == "kn-IN"


def test_long_text_chunks_all_use_the_same_source_language(env):
    c, main, calls = env
    long = " ".join(["यह एक वाक्य है।"] * 200)
    c.post("/api/pipeline", json={"text": long, "language": "hi-IN"})
    tr = [kw["json"] for u, kw in calls if u.endswith("/translate")]
    assert len(tr) > 1 and {t["source_language_code"] for t in tr} == {"hi-IN"}


def test_health_lists_the_five_languages(env):
    c, main, calls = env
    assert c.get("/api/health").json()["languages"] == LANGS


def test_whisper_fallback_uses_the_chosen_language(env, monkeypatch):
    c, main, calls = env
    seen = {}

    class FakeModel:
        def transcribe(self, path, language=None, **kw):
            seen["lang"] = language
            return [], None
    monkeypatch.setattr(main, "get_whisper", lambda: FakeModel())
    for code, w in (("hi-IN", "hi"), ("ta-IN", "ta"), ("te-IN", "te"), ("kn-IN", "kn"), ("en-IN", "en")):
        assert main.transcribe_whisper(b"x", "a.webm", code)["language"] == w and seen["lang"] == w
    assert main.transcribe_whisper(b"x", "a.webm")["language"] == main.WHISPER_LANGUAGE     # no language sent = old behaviour


# ---------------- v27: ISL to Speech output in the same five languages ----------------
@pytest.mark.parametrize("lang", ["kn-IN", "hi-IN", "ta-IN", "te-IN"])
def test_sign2speech_translates_the_sentence_to_the_chosen_language(env, lang):
    c, main, calls = env
    r = c.post("/api/sign2speech", json={"tokens": ["hello"], "language": lang})
    assert r.status_code == 200, r.text
    j = r.json()
    tr = [kw["json"] for u, kw in calls if u.endswith("/translate")][-1]
    assert tr["source_language_code"] == "en-IN" and tr["target_language_code"] == lang
    assert j["language"] == lang and j["translation"] == f"T[{lang}]" and j["english"]
    assert j["kannada"] == (j["translation"] if lang == "kn-IN" else "")      # old field only for Kannada


def test_sign2speech_english_output_makes_no_translation_call(env):
    c, main, calls = env
    j = c.post("/api/sign2speech", json={"tokens": ["hello"], "language": "en-IN"}).json()
    assert j["translation"] == j["english"] and j["kannada"] == "" and calls == []


def test_sign2speech_default_output_is_still_kannada(env):
    c, main, calls = env
    j = c.post("/api/sign2speech", json={"tokens": ["hello"]}).json()
    assert j["language"] == "kn-IN" and calls[-1][1]["json"]["target_language_code"] == "kn-IN"


@pytest.mark.parametrize("lang", LANGS)
def test_speak_uses_the_chosen_language_for_text_to_speech(env, lang):
    c, main, calls = env
    r = c.post("/api/speak", json={"text": "hello", "language": lang})
    assert r.status_code == 200 and r.headers["content-type"].startswith("audio/wav") and r.content == b"RIFFfakewav"
    assert calls[-1][0].endswith("/text-to-speech") and calls[-1][1]["json"]["language_code"] == lang


def test_speak_without_language_still_uses_the_default_voice_language(env):
    c, main, calls = env
    assert c.post("/api/speak", json={"text": "hello"}).status_code == 200
    assert calls[-1][1]["json"]["language_code"] == "kn-IN"


def test_output_language_list_and_rejections(env):
    c, main, calls = env
    assert list(c.get("/api/languages").json()["languages"]) == LANGS
    assert c.post("/api/sign2speech", json={"tokens": ["hello"], "language": "mr-IN"}).status_code == 400
    assert c.post("/api/speak", json={"text": "x", "language": "mr-IN"}).status_code == 400
    assert calls == []


def test_whole_loop_sign_to_spoken_hindi(env):
    c, main, calls = env
    j = c.post("/api/sign2speech", json={"tokens": ["hello"], "language": "hi-IN"}).json()
    r = c.post("/api/speak", json={"text": j["translation"], "language": j["language"]})
    assert r.status_code == 200 and calls[-1][1]["json"] == {"text": "T[hi-IN]", "language_code": "hi-IN", "model": "bulbul:v3", "output_audio_codec": "wav"}
