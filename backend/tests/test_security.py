"""v25: security layer. Uses FastAPI's TestClient; no network, no Sarvam."""
import importlib
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
from fastapi.testclient import TestClient  # noqa: E402


def load(monkeypatch, **env):
    for k in ("HASTAVANI_ENV", "ADMIN_TOKEN", "RATE_LIMIT_HEAVY_PER_MIN", "RATE_LIMIT_PER_MIN", "MAX_BODY_MB", "TRUSTED_PROXY"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    for m in ("main", "security", "api_extra", "reverse"):
        sys.modules.pop(m, None)
    import main
    return TestClient(main.app)


def test_headers_present(monkeypatch):
    c = load(monkeypatch)
    r = c.get("/api/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert "camera=(self)" in r.headers["permissions-policy"]


def test_docs_open_in_dev_closed_in_production(monkeypatch):
    assert load(monkeypatch).get("/docs").status_code == 200
    c = load(monkeypatch, HASTAVANI_ENV="production")
    assert c.get("/docs").status_code == 404
    assert c.get("/openapi.json").status_code == 404


def test_admin_endpoints_disabled_without_token(monkeypatch):
    c = load(monkeypatch)
    assert c.get("/api/models").status_code == 403
    assert c.post("/api/corrections", json={"predicted": "A", "corrected": "B", "consent": True}).status_code == 403


def test_admin_token_required_and_checked(monkeypatch):
    c = load(monkeypatch, ADMIN_TOKEN="s3cret-token")
    assert c.get("/api/models").status_code == 401
    assert c.get("/api/models", headers={"X-Admin-Token": "wrong"}).status_code == 401
    assert c.get("/api/models", headers={"X-Admin-Token": "s3cret-token"}).status_code == 200


def test_rate_limit_heavy(monkeypatch):
    c = load(monkeypatch, RATE_LIMIT_HEAVY_PER_MIN="3")
    codes = [c.post("/api/translate", json={"text": ""}).status_code for _ in range(5)]
    assert codes[:3] != [429] * 3 and 429 in codes[3:]
    r = c.post("/api/translate", json={"text": ""})
    assert r.status_code == 429 and int(r.headers["retry-after"]) >= 1
    assert c.get("/api/health").status_code == 200  # health is exempt


def test_body_too_large(monkeypatch):
    c = load(monkeypatch, MAX_BODY_MB="1")
    r = c.post("/api/transcribe", files={"audio": ("a.webm", b"x" * (2 * 1024 * 1024), "audio/webm")})
    assert r.status_code == 413


def test_cors_not_wildcard(monkeypatch):
    c = load(monkeypatch)
    r = c.options("/api/translate", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"})
    assert r.headers.get("access-control-allow-origin") != "*"
    assert "evil.example" not in r.headers.get("access-control-allow-origin", "")


def test_production_hides_server_errors(monkeypatch):
    c = load(monkeypatch, HASTAVANI_ENV="production", SARVAM_API_KEY="")
    r = c.post("/api/speak", json={"text": "hello", "language": "kn-IN"})
    assert r.status_code >= 400
    assert "SARVAM_API_KEY" not in r.text and "backend/.env" not in r.text
