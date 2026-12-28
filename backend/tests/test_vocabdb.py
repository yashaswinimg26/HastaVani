import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import pytest  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import api_extra  # noqa: E402
import vocabdb  # noqa: E402


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_TOKEN", "t0ken")
    con = vocabdb.connect(tmp_path / "t.db")
    vocabdb.seed_vocabulary(con)
    api_extra._con = con
    app = FastAPI()

    @app.get("/boom")
    def boom():
        raise RuntimeError("secret internals")

    api_extra.install(app)
    yield TestClient(app, raise_server_exceptions=False, headers={"X-Admin-Token": "t0ken"})
    api_extra.reset_db_for_tests()


def test_vocabulary_is_seeded_from_the_real_lexicon(client):
    r = client.get("/api/vocab?limit=1000").json()
    assert r["total"] >= 700
    assert all(i["tier"] in ("verified", "unverified") for i in r["items"])
    assert any(i["gloss"] == "WHAT" for i in r["items"])


def test_vocab_search_and_tier_filter(client):
    assert client.get("/api/vocab?q=what").json()["total"] >= 1
    assert client.get("/api/vocab?tier=custom").json()["total"] == 0
    assert client.get("/api/vocab?tier=bogus").status_code == 422


def test_custom_label_is_always_custom_tier_and_duplicates_rejected(client):
    r = client.post("/api/vocab/custom", json={"label": "Bus Stand", "english": "bus stand"})
    assert r.status_code == 201 and r.json()["tier"] == "custom" and "not an officially validated" in r.json()["note"]
    assert client.post("/api/vocab/custom", json={"label": "bus stand", "english": "x"}).status_code == 409
    assert client.post("/api/vocab/custom", json={"label": "what", "english": "x"}).status_code == 409   # clashes with the lexicon
    assert client.post("/api/vocab/custom", json={"label": "bad/label!", "english": "x"}).status_code == 422
    items = client.get("/api/vocab?tier=custom").json()["items"]
    assert items[0]["status"] == "user-taught"


def test_corrections_need_consent_and_are_unverified(client):
    body = {"predicted": "water", "corrected": "help", "confidence": 0.6, "model_version": "gru-1"}
    assert client.post("/api/corrections", json=body).status_code == 403          # consent defaults to false
    assert client.get("/api/corrections/count").json()["count"] == 0
    r = client.post("/api/corrections", json={**body, "consent": True})
    assert r.status_code == 201 and r.json()["verified"] is False
    assert client.get("/api/corrections/count").json()["count"] == 1
    assert client.post("/api/corrections", json={**body, "corrected": "water", "consent": True}).status_code == 422
    assert client.post("/api/corrections", json={**body, "confidence": 7, "consent": True}).status_code == 422


def test_model_versions_use_content_hash(tmp_path):
    d = tmp_path / "m"; d.mkdir(); (d / "a.json").write_text("{}"); (d / "b.txt").write_text("x")
    con = vocabdb.connect(tmp_path / "t.db")
    assert vocabdb.scan_models(con, [d]) == 1 and vocabdb.scan_models(con, [d]) == 1
    rows = con.execute("SELECT sha FROM model_versions").fetchall()
    assert len(rows) == 1 and len(rows[0]["sha"]) == 16                               # re-scan does not duplicate


def test_errors_share_one_json_shape_and_hide_internals(client):
    r = client.get("/boom")
    assert r.status_code == 500 and r.json()["detail"] == "Internal server error" and "secret" not in r.text and r.json()["request_id"]
    v = client.post("/api/corrections", json={"predicted": ""})
    assert v.status_code == 422 and "request_id" in v.json() and v.headers["x-request-id"]
