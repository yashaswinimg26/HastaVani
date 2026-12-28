"""
reverse.py - the REVERSE pipeline: recognised signs -> English sentence -> Kannada text -> Kannada speech.

  POST /api/signs-to-sentence  {"tokens": ["your","name","what"]}  -> {"english","method","question"}
  POST /api/to-kannada         {"text": "What is your name?"}       -> {"kannada"}          (Sarvam translate)
  POST /api/speak              {"text": "<text>", "language": "kn-IN|en-IN|hi-IN|ta-IN|te-IN"} -> audio/wav   (Sarvam text-to-speech)
  POST /api/sign2speech        {"tokens": [...], "language": "..."} -> english + translation (+ kannada when Kannada) (the two steps in one call)

Nothing here recognises signs - that happens in the browser (frontend/src/sign2speech). This file only turns the
labels into language.  Phrase table: backend/reverse_phrases.json (unverified, editable).
"""
import base64
import json
import os
import re
from pathlib import Path

import httpx
from retry import post_with_retry
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

router = APIRouter()
_PHRASES = Path(__file__).parent / "reverse_phrases.json"


def _cfg():
    return {
        "key": os.getenv("SARVAM_API_KEY", "").strip(),
        "translate_url": os.getenv("SARVAM_TRANSLATE_URL", "https://api.sarvam.ai/translate"),
        "translate_model": os.getenv("SARVAM_TRANSLATE_MODEL", "mayura:v1"),
        "tts_url": os.getenv("SARVAM_TTS_URL", "https://api.sarvam.ai/text-to-speech"),
        "tts_model": os.getenv("SARVAM_TTS_MODEL", "bulbul:v3"),
        "tts_speaker": os.getenv("SARVAM_TTS_SPEAKER", "").strip(),  # blank = Sarvam's default voice for the model
        "tts_lang": os.getenv("SARVAM_TTS_LANGUAGE", "kn-IN"),
    }


def load_table():
    return json.loads(_PHRASES.read_text(encoding="utf-8"))


def _norm(tok: str) -> str:
    return re.sub(r"[^a-z]", "", tok.lower())


def tokens_to_english(tokens: list[str], table: dict | None = None) -> dict:
    """Deterministic, rule based.  method = 'phrase' (exact entry in the table) or 'literal' (words joined)."""
    table = table or load_table()
    toks = [_norm(t) for t in tokens if _norm(t)]
    if not toks:
        raise ValueError("no sign tokens")
    key = " ".join(toks)
    wh = set(table["wh_words"])
    question = any(t in wh for t in toks)
    if key in table["phrases"]:
        return {"english": table["phrases"][key], "method": "phrase", "question": question, "tokens": toks}
    # literal: show each word, wh word first (spoken English puts it first), clear marker that it is not grammar-checked
    labels = table.get("labels", {})
    ordered = [t for t in toks if t in wh] + [t for t in toks if t not in wh]
    words = [labels.get(t, t) for t in ordered]
    text = " ".join(words)
    text = text[0].upper() + text[1:] + ("?" if question else ".")
    return {"english": text, "method": "literal", "question": question, "tokens": toks}


# Output languages (v27): Kannada (default), English, Hindi, Tamil, Telugu. Any other code is rejected.
# English is translated into the chosen language with Sarvam Translate, then spoken with Sarvam text-to-speech in the same language.
LANGUAGES = {"kn-IN": "Kannada", "en-IN": "English", "hi-IN": "Hindi", "ta-IN": "Tamil", "te-IN": "Telugu"}


def _lang(code: str | None) -> str:
    code = (code or "kn-IN").strip()
    if code not in LANGUAGES:
        raise HTTPException(status_code=400, detail=f"Unsupported language '{code}'. Choose one of: {', '.join(LANGUAGES)}.")
    return code


class TokensIn(BaseModel):
    tokens: list[str] = Field(..., min_length=1, max_length=40)
    language: str | None = None  # output language code, default Kannada (kn-IN)


class TextIn2(BaseModel):
    text: str = Field(..., min_length=1, max_length=1500)
    language: str | None = None  # text-to-speech language code, default Kannada (kn-IN)


def _need_key(c):
    if not c["key"]:
        raise HTTPException(status_code=500, detail="SARVAM_API_KEY is not set. Add it to backend/.env and restart.")


def _err(resp):
    try:
        j = resp.json()
        e = j.get("error", j)
        return (e.get("message") if isinstance(e, dict) else str(e)) or resp.text[:200]
    except Exception:
        return resp.text[:200]


async def english_to_language(text: str, code: str = "kn-IN") -> str:
    c = _cfg()
    _need_key(c)
    if code == "en-IN":
        return text
    payload = {"input": text, "source_language_code": "en-IN", "target_language_code": code, "model": c["translate_model"]}
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            r = await post_with_retry(lambda: client.post(c["translate_url"], headers={"api-subscription-key": c["key"]}, json=payload))
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Could not reach Sarvam API: {exc}") from exc
    if r.status_code in (401, 403):
        raise HTTPException(status_code=502, detail="Sarvam rejected the API key (check SARVAM_API_KEY in backend/.env).")
    if r.status_code == 429:
        raise HTTPException(status_code=429, detail="Sarvam rate limit / quota reached. Try again shortly.")
    if r.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Sarvam translate error ({r.status_code}): {_err(r)}")
    return (r.json().get("translated_text") or "").strip()


@router.post("/api/signs-to-sentence")
def signs_to_sentence(body: TokensIn):
    try:
        return tokens_to_english(body.tokens)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def english_to_kannada(text: str) -> str:  # kept for the older callers / tests
    return await english_to_language(text, "kn-IN")


@router.get("/api/languages")
def languages():
    return {"default": "kn-IN", "languages": LANGUAGES}


@router.post("/api/to-kannada")
async def to_kannada(body: TextIn2):
    return {"kannada": await english_to_kannada(body.text)}


@router.post("/api/sign2speech")
async def sign2speech(body: TokensIn):
    try:
        out = tokens_to_english(body.tokens)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    code = _lang(body.language)
    out["language"] = code
    out["translation"] = await english_to_language(out["english"], code)
    out["kannada"] = out["translation"] if code == "kn-IN" else ""  # "kannada" is only filled when Kannada was chosen
    return out


@router.post("/api/speak")
async def speak(body: TextIn2):
    lang = _lang(body.language) if body.language else None  # reject unsupported codes before anything else
    c = _cfg()
    _need_key(c)
    payload = {"text": body.text, "language_code": lang or c["tts_lang"], "model": c["tts_model"], "output_audio_codec": "wav"}
    if c["tts_speaker"]:
        payload["speaker"] = c["tts_speaker"]
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            r = await post_with_retry(lambda: client.post(c["tts_url"], headers={"api-subscription-key": c["key"]}, json=payload))
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Could not reach Sarvam API: {exc}") from exc
    if r.status_code in (401, 403):
        raise HTTPException(status_code=502, detail="Sarvam rejected the API key (check SARVAM_API_KEY in backend/.env).")
    if r.status_code == 429:
        raise HTTPException(status_code=429, detail="Sarvam rate limit / quota reached. Try again shortly.")
    if r.status_code != 200:
        raise HTTPException(status_code=502, detail=f"Sarvam text-to-speech error ({r.status_code}): {_err(r)}")
    audios = r.json().get("audios") or []
    if not audios:
        raise HTTPException(status_code=502, detail="Sarvam returned no audio.")
    return Response(content=base64.b64decode(audios[0]), media_type="audio/wav")
