"""Retry + chunking tests. The Sarvam HTTP calls are replaced by a scripted fake (no network)."""
import asyncio
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main  # noqa: E402
import retry  # noqa: E402


def run(c):
    return asyncio.run(c)


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(retry, "BACKOFF", 0.0)
    monkeypatch.setattr(main, "SARVAM_API_KEY", "k")


def resp(status, body=None, headers=None):
    return httpx.Response(status, json=body or {}, headers=headers or {},
                          request=httpx.Request("POST", "http://x"))


def test_retry_then_success():
    seq = [resp(503), httpx.ConnectError("boom"), resp(200, {"ok": 1})]
    calls = []
    async def send():
        calls.append(1)
        r = seq.pop(0)
        if isinstance(r, Exception):
            raise r
        return r
    assert run(retry.post_with_retry(send, attempts=3)).status_code == 200
    assert len(calls) == 3


def test_no_retry_on_client_error():
    calls = []
    async def send():
        calls.append(1)
        return resp(401)
    assert run(retry.post_with_retry(send, attempts=3)).status_code == 401
    assert len(calls) == 1


def test_gives_up_with_last_response_and_exception():
    async def s429():
        return resp(429)
    assert run(retry.post_with_retry(s429, attempts=2)).status_code == 429
    async def bad():
        raise httpx.ReadTimeout("t")
    with pytest.raises(httpx.ReadTimeout):
        run(retry.post_with_retry(bad, attempts=2))


def test_split_text():
    assert retry.split_text("", 10) == []
    assert retry.split_text("ನಮಸ್ಕಾರ. ಹೇಗಿದ್ದೀರಿ?", 100) == ["ನಮಸ್ಕಾರ. ಹೇಗಿದ್ದೀರಿ?"]
    parts = retry.split_text("aaa. bbb. ccc. ddd.", 9)
    assert parts == ["aaa. bbb.", "ccc. ddd."] and all(len(p) <= 9 for p in parts)
    long = retry.split_text("word " * 50, 40)
    assert all(len(p) <= 40 for p in long) and " ".join(long).split() == ("word " * 50).split()
    assert retry.split_text("ಒಂದು। ಎರಡು", 6) == ["ಒಂದು।", "ಎರಡು"]


def test_translate_chunks_in_order(monkeypatch):
    monkeypatch.setattr(main, "SARVAM_TRANSLATE_MAX_CHARS", 12)
    seen = []
    class Fake:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, headers=None, json=None, **k):
            seen.append(json["input"])
            return resp(200, {"translated_text": "E:" + json["input"]})
    monkeypatch.setattr(main.httpx, "AsyncClient", Fake)
    out = run(main.translate_kn_to_en("aaaa bbbb. cccc dddd. eeee ffff."))
    assert seen == ["aaaa bbbb.", "cccc dddd.", "eeee ffff."]
    assert out["english"] == "E:aaaa bbbb. E:cccc dddd. E:eeee ffff." and out["chunks"] == 3


def test_translate_retries_then_reports_error(monkeypatch):
    n = []
    class Fake:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k):
            n.append(1); return resp(503, {"error": {"message": "down"}})
    monkeypatch.setattr(main.httpx, "AsyncClient", Fake)
    with pytest.raises(main.HTTPException) as e:
        run(main.translate_kn_to_en("ಹಲೋ"))
    assert e.value.status_code == 502 and len(n) == retry.ATTEMPTS
