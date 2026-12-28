"""Extra API routes: vocabulary database, custom labels, model versions, corrections. Also request logging and one error format."""
import logging
import time
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import vocabdb
from security import require_admin

log = logging.getLogger("hastavani")
router = APIRouter(prefix="/api")
_con = None


def db():
    global _con
    if _con is None:
        _con = vocabdb.connect()
        vocabdb.seed_vocabulary(_con)
        vocabdb.scan_models(_con)
    return _con


def reset_db_for_tests():
    global _con
    _con = None


class CustomIn(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    english: str = Field(min_length=1, max_length=120)


class CorrectionIn(BaseModel):
    predicted: str = Field(min_length=1, max_length=60)
    corrected: str = Field(min_length=1, max_length=60)
    confidence: float | None = Field(default=None, ge=0, le=1)
    model_version: str | None = Field(default=None, max_length=80)
    consent: bool = False


@router.get("/vocab")
def vocab(q: str = "", tier: str | None = None, limit: int = Query(200), offset: int = 0):
    if tier not in (None, "verified", "unverified", "custom"):
        raise HTTPException(422, "tier must be verified, unverified or custom")
    return vocabdb.list_vocab(db(), q, tier, max(1, min(int(limit), 1000)), max(0, offset))


@router.post("/vocab/custom", status_code=201, dependencies=[Depends(require_admin)])
def vocab_custom(body: CustomIn):
    try:
        vocabdb.add_custom(db(), body.label, body.english)
    except vocabdb.DuplicateLabel:
        raise HTTPException(409, "That label already exists")
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"ok": True, "tier": "custom", "note": "User-taught sign: not an officially validated ISL sign."}


@router.get("/models", dependencies=[Depends(require_admin)])
def models():
    rows = db().execute("SELECT sha, name, bytes, kind, seen FROM model_versions ORDER BY name").fetchall()
    return {"models": [dict(r) for r in rows]}


@router.post("/corrections", status_code=201, dependencies=[Depends(require_admin)])
def corrections(body: CorrectionIn):
    try:
        cid = vocabdb.add_correction(db(), body.predicted, body.corrected, body.confidence, body.model_version, body.consent)
    except PermissionError as e:
        raise HTTPException(403, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"id": cid, "verified": False, "note": "Stored for human review only; never used to retrain automatically."}


@router.get("/corrections/count", dependencies=[Depends(require_admin)])
def corrections_count():
    return {"count": db().execute("SELECT COUNT(*) FROM corrections").fetchone()[0]}


def install(app):
    """request log line + the same JSON error shape ({detail, request_id}) for every failure"""
    @app.middleware("http")
    async def _log(request: Request, call_next):
        rid = uuid.uuid4().hex[:8]
        t0 = time.perf_counter()
        request.state.rid = rid
        try:
            resp = await call_next(request)
        except Exception:
            log.exception("unhandled error rid=%s %s %s", rid, request.method, request.url.path)
            return JSONResponse({"detail": "Internal server error", "request_id": rid}, status_code=500)
        resp.headers["X-Request-ID"] = rid
        log.info("%s %s -> %s %.0fms rid=%s", request.method, request.url.path, resp.status_code, (time.perf_counter() - t0) * 1000, rid)
        return resp

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        msgs = "; ".join(f"{'.'.join(str(x) for x in e['loc'][1:])}: {e['msg']}" for e in exc.errors())
        return JSONResponse({"detail": msgs or "Invalid request", "request_id": getattr(request.state, "rid", None)}, status_code=422)

    app.include_router(router)
