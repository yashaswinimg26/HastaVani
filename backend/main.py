"""
ISL Bridge - Stage 1 backend
Kannada speech -> text.

Providers (set STT_PROVIDER in .env):
  sarvam   Sarvam AI Saaras (hosted API, same engine as sarvam.ai's Kannada STT).
           Needs SARVAM_API_KEY. This is the default when a key is present.
  whisper  Local faster-whisper (offline fallback, lower Kannada accuracy).
           Needs: pip install -r requirements-whisper.txt

Run:  uvicorn main:app --reload --port 8000
"""
import os
import tempfile
import threading
from pathlib import Path

import asyncio
import httpx
from retry import post_with_retry, split_text
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).parent / ".env")

# ---- Config -----------------------------------------------------------------
SARVAM_API_KEY = os.getenv("SARVAM_API_KEY", "").strip()
SARVAM_URL = os.getenv("SARVAM_URL", "https://api.sarvam.ai/speech-to-text")
SARVAM_MODEL = os.getenv("SARVAM_MODEL", "saaras:v4")  # or saaras:v3
SARVAM_MODE = os.getenv("SARVAM_MODE", "").strip()  # transcribe|verbatim|codemix... (blank = API default)
LANGUAGE_CODE = os.getenv("SARVAM_LANGUAGE", "kn-IN")  # Kannada
SARVAM_MAX_SECONDS = 30  # REST endpoint limit per request

# Kannada -> English translation (Sarvam Translate API)
SARVAM_TRANSLATE_URL = os.getenv("SARVAM_TRANSLATE_URL", "https://api.sarvam.ai/translate")
SARVAM_TRANSLATE_MODEL = os.getenv("SARVAM_TRANSLATE_MODEL", "mayura:v1")  # or sarvam-translate:v1
SARVAM_TRANSLATE_MAX_CHARS = 2000 if SARVAM_TRANSLATE_MODEL.startswith("sarvam-translate") else 1000

PROVIDER = os.getenv("STT_PROVIDER", "sarvam" if SARVAM_API_KEY else "whisper").lower()

# Whisper fallback settings
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "small")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE = os.getenv("WHISPER_COMPUTE", "int8")
WHISPER_LANGUAGE = os.getenv("ASR_LANGUAGE", "kn")

MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "25"))

# ---- Languages accepted as speech / text INPUT on the Speech to ISL page (v26) ---------------------
# Sarvam language code -> (English name, Whisper code). Everything except English is translated to English first,
# then the one existing ISL pipeline (spaCy -> grammar rules -> signs -> avatar) runs on the English text.
INPUT_LANGUAGES = {
    "kn-IN": ("Kannada", "kn"),
    "en-IN": ("English", "en"),
    "hi-IN": ("Hindi", "hi"),
    "ta-IN": ("Tamil", "ta"),
    "te-IN": ("Telugu", "te"),
}
DEFAULT_INPUT_LANGUAGE = "kn-IN"   # what the app used before v26 when no language was sent


def resolve_language(code: str | None) -> str:
    """None/blank -> Kannada (old behaviour). Unknown code -> HTTP 400 that names the allowed ones."""
    c = (code or "").strip() or DEFAULT_INPUT_LANGUAGE
    if c not in INPUT_LANGUAGES:
        raise HTTPException(status_code=400, detail=f"Unsupported language '{c}'. Use one of: {', '.join(INPUT_LANGUAGES)}.")
    return c

import logging  # noqa: E402
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(name)s %(message)s")

import security  # noqa: E402  (headers, rate limit, admin token, production switches)
_prod = security.is_production()
app = FastAPI(
    title="HastaVani API", version="0.3.0",
    description="Kannada speech <-> Indian Sign Language.",
    docs_url=None if _prod else "/docs", redoc_url=None, openapi_url=None if _prod else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-Admin-Token"],
)


# ---- Sarvam provider --------------------------------------------------------
def _clean_mime(content_type: str | None, filename: str) -> str:
    """Sarvam wants a plain MIME type; MediaRecorder sends 'audio/webm;codecs=opus'."""
    base = (content_type or "").split(";")[0].strip().lower()
    if base.startswith("audio/") or base.startswith("video/webm"):
        return "audio/webm" if base == "video/webm" else base
    ext = Path(filename).suffix.lower()
    return {
        ".webm": "audio/webm",
        ".m4a": "audio/mp4",
        ".mp4": "audio/mp4",
        ".ogg": "audio/ogg",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
    }.get(ext, "audio/webm")


def _sarvam_error_message(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        err = body.get("error", body)
        if isinstance(err, dict):
            return err.get("message") or str(err)
        return str(err)
    except Exception:  # noqa: BLE001
        return resp.text[:300] or f"HTTP {resp.status_code}"


async def transcribe_sarvam(data: bytes, filename: str, content_type: str | None, language: str | None = None):
    if not SARVAM_API_KEY:
        raise HTTPException(
            status_code=500,
            detail="SARVAM_API_KEY is not set. Add it to backend/.env and restart.",
        )

    form = {"model": SARVAM_MODEL, "language_code": language or LANGUAGE_CODE}
    if SARVAM_MODE:
        form["mode"] = SARVAM_MODE

    files = {"file": (filename, data, _clean_mime(content_type, filename))}
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            resp = await post_with_retry(lambda: client.post(
                SARVAM_URL,
                headers={"api-subscription-key": SARVAM_API_KEY},
                data=form,
                files=files,
            ))
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502, detail=f"Could not reach Sarvam API: {exc}"
        ) from exc

    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=502,
            detail="Sarvam rejected the API key (check SARVAM_API_KEY in backend/.env).",
        )
    if resp.status_code == 429:
        raise HTTPException(
            status_code=429, detail="Sarvam rate limit / quota reached. Try again shortly."
        )
    if resp.status_code != 200:
        raise HTTPException(
            status_code=502,
            detail=f"Sarvam error ({resp.status_code}): {_sarvam_error_message(resp)}",
        )

    j = resp.json()
    return {
        "text": (j.get("transcript") or "").strip(),
        "language": j.get("language_code") or LANGUAGE_CODE,
        "provider": "sarvam",
        "model": SARVAM_MODEL,
    }


# ---- Whisper fallback provider ---------------------------------------------
_whisper = None
_whisper_lock = threading.Lock()
_whisper_error: str | None = None


def get_whisper():
    global _whisper, _whisper_error
    if _whisper is None:
        with _whisper_lock:
            if _whisper is None:
                try:
                    from faster_whisper import WhisperModel
                except ImportError as exc:
                    _whisper_error = (
                        "faster-whisper is not installed. "
                        "Run: pip install -r requirements-whisper.txt"
                    )
                    raise RuntimeError(_whisper_error) from exc
                _whisper = WhisperModel(
                    WHISPER_MODEL, device=WHISPER_DEVICE, compute_type=WHISPER_COMPUTE
                )
    return _whisper


def transcribe_whisper(data: bytes, filename: str, language: str | None = None):
    wlang = INPUT_LANGUAGES[language][1] if language in INPUT_LANGUAGES else WHISPER_LANGUAGE
    suffix = Path(filename).suffix or ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name
    try:
        model = get_whisper()
        segments, _info = model.transcribe(
            tmp_path,
            language=wlang,
            task="transcribe",
            beam_size=5,
            vad_filter=True,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Transcription failed: {exc}") from exc
    finally:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
    return {
        "text": text,
        "language": wlang,
        "provider": "whisper",
        "model": WHISPER_MODEL,
    }


@app.on_event("startup")
def warm_up():
    # load the ISL processor (spaCy) now, in the background, so the first sentence is not slow
    def _warm_isl():
        try:
            get_isl()
        except Exception:  # noqa: BLE001
            pass
    threading.Thread(target=_warm_isl, daemon=True).start()
    if PROVIDER == "whisper":
        # Load the model in the background so the first request isn't slow.
        def _load():
            try:
                get_whisper()
            except Exception:  # noqa: BLE001
                pass

        threading.Thread(target=_load, daemon=True).start()


# ---- Routes -----------------------------------------------------------------
@app.get("/api/health")
def health():
    h = _health()
    if _prod:  # do not describe the server's configuration to the public
        h["model"] = ""
        h["language"] = ""
        if h.get("error"):
            h["error"] = "The speech engine is not ready."
    return h


def _health():
    if PROVIDER == "sarvam":
        ready = bool(SARVAM_API_KEY)
        return {
            "status": "ok",
            "provider": "sarvam",
            "model": SARVAM_MODEL,
            "language": LANGUAGE_CODE,
            "model_loaded": ready,
            "error": None if ready else "SARVAM_API_KEY is not set in backend/.env",
            "max_seconds": SARVAM_MAX_SECONDS,
            "languages": list(INPUT_LANGUAGES),
        }
    return {
        "status": "ok",
        "provider": "whisper",
        "model": WHISPER_MODEL,
        "language": WHISPER_LANGUAGE,
        "model_loaded": _whisper is not None,
        "error": _whisper_error,
        "max_seconds": 120,
        "languages": list(INPUT_LANGUAGES),
    }


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), language: str | None = Form(None)):
    language = resolve_language(language) if language else None
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty audio upload.")
    if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio file too large.")

    filename = audio.filename or "speech.webm"
    if PROVIDER == "sarvam":
        return await transcribe_sarvam(data, filename, audio.content_type, language)
    return transcribe_whisper(data, filename, language)


# ============================================================================
# Stage 2: Kannada -> English translation (Sarvam) and ISL linguistic processing
# ============================================================================
class TextIn(BaseModel):
    text: str = Field(..., max_length=6000)
    language: str | None = None   # spoken/typed language: kn-IN (default), en-IN (no translation step), hi-IN, ta-IN or te-IN


async def _translate_one(client, text: str, source: str = DEFAULT_INPUT_LANGUAGE) -> str:
    payload = {
        "input": text,
        "source_language_code": source,   # kn-IN, hi-IN, ta-IN or te-IN
        "target_language_code": "en-IN",
        "model": SARVAM_TRANSLATE_MODEL,
    }
    resp = await post_with_retry(lambda: client.post(
        SARVAM_TRANSLATE_URL,
        headers={"api-subscription-key": SARVAM_API_KEY, "Content-Type": "application/json"},
        json=payload,
    ))
    if resp.status_code in (401, 403):
        raise HTTPException(status_code=502, detail="Sarvam rejected the API key (check SARVAM_API_KEY in backend/.env).")
    if resp.status_code == 429:
        raise HTTPException(status_code=429, detail="Sarvam rate limit / quota reached. Try again shortly.")
    if resp.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Sarvam translate error ({resp.status_code}): {_sarvam_error_message(resp)}")
    return (resp.json().get("translated_text") or "").strip()


async def translate_to_en(text: str, source: str = DEFAULT_INPUT_LANGUAGE) -> dict:
    """Kannada, Hindi, Tamil or Telugu (or code-mixed with English) -> English. Long text is split at sentence ends
    into chunks that fit the model limit and the pieces are joined back in order."""
    if not SARVAM_API_KEY:
        raise HTTPException(
            status_code=500,
            detail="SARVAM_API_KEY is not set. Add it to backend/.env and restart.",
        )
    text = text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to translate.")
    chunks = split_text(text, SARVAM_TRANSLATE_MAX_CHARS)
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            parts = await asyncio.gather(*[_translate_one(client, c, source) for c in chunks])   # v22: chunks in parallel (order kept), not one after another
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Could not reach Sarvam API: {exc}") from exc
    return {"english": " ".join(p for p in parts if p), "model": SARVAM_TRANSLATE_MODEL, "chunks": len(chunks)}


async def translate_kn_to_en(text: str) -> dict:
    """Kept so older code and tests keep working: Kannada -> English."""
    return await translate_to_en(text, "kn-IN")


# ---- ISL processor (spaCy) is loaded once, on first use ----------------------
_isl = None
_isl_lock = threading.Lock()


def get_isl():
    global _isl
    if _isl is None:
        with _isl_lock:
            if _isl is None:
                try:
                    from isl import ISLProcessor

                    _isl = ISLProcessor()
                except (ImportError, RuntimeError) as exc:
                    raise HTTPException(
                        status_code=503,
                        detail=f"ISL processing unavailable: {exc}. "
                        "Run: pip install -r requirements.txt && python -m spacy download en_core_web_sm",
                    ) from exc
    return _isl


def run_isl(english: str) -> dict:
    return get_isl().process(english)


from reverse import router as reverse_router  # noqa: E402  (sign -> speech)

app.include_router(reverse_router)
import api_extra  # noqa: E402  (vocabulary DB, model versions, corrections, request log, error format)
api_extra.install(app)
security.install(app)


@app.post("/api/translate")
async def translate(body: TextIn):
    """Kannada / Hindi / Tamil / Telugu text -> English text (Sarvam). English is returned unchanged."""
    lang = resolve_language(body.language)
    if lang == "en-IN":
        return {"english": body.text.strip(), "model": "none", "chunks": 0}
    return await translate_to_en(body.text, lang)


@app.post("/api/isl")
def isl_from_english(body: TextIn):
    """English text -> ISL gloss / sign sequence. Needs no API key."""
    return run_isl(body.text)


@app.post("/api/pipeline")
async def pipeline(body: TextIn):
    """Text in Kannada / English / Hindi / Tamil / Telugu -> English -> ISL sign sequence.
    Fields "kannada" (old name, Kannada input only) and "source_text" / "source_language" (any input language) are both returned."""
    lang = resolve_language(body.language)
    src = body.text.strip()
    if lang == "en-IN":   # English input: skip the translation API call entirely
        tr = {"english": src, "model": "none"}
        if not tr["english"]:
            raise HTTPException(status_code=400, detail="Nothing to translate.")
    else:
        tr = await translate_to_en(body.text, lang)
    isl_result = run_isl(tr["english"])
    return {"language": lang, "source_language": lang, "source_text": "" if lang == "en-IN" else src,
            "kannada": src if lang == "kn-IN" else "", "english": tr["english"], "translate_model": tr["model"], "isl": isl_result}
