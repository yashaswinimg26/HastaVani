"""Fake Sarvam server for offline end-to-end tests:  python mock_sarvam.py  (port 9100)."""
from fastapi import FastAPI, Request
import uvicorn
app = FastAPI()

import re

SAMPLES = {   # what the real service would hear for "Where is your home?" (v26: Hindi, Tamil, Telugu added; Kannada/English as before)
    "kn-IN": "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?", "en-IN": "Where is your home?",
    "hi-IN": "आपका घर कहाँ है?", "ta-IN": "உங்கள் வீடு எங்கே?", "te-IN": "మీ ఇల్లు ఎక్కడ?",
}


@app.post("/stt")
async def stt(request: Request):
    body = await request.body()
    m = re.search(rb'name="language_code"\r\n\r\n([a-z]{2}-IN)', body)
    lang = m.group(1).decode() if m and m.group(1).decode() in SAMPLES else "kn-IN"
    LAST["stt_language"] = lang
    return {"transcript": SAMPLES[lang], "language_code": lang}


LAST = {}


@app.get("/last")
def last():
    return LAST

@app.post("/translate")
async def tr(request: Request):
    j = await request.json()
    assert j.get("source_language_code") and j.get("input")
    LAST["tr_source"] = j["source_language_code"]
    LAST["tr_target"] = j.get("target_language_code")
    if j.get("target_language_code") == "kn-IN":
        return {"translated_text": "ನಿಮ್ಮ ಹೆಸರೇನು?"}          # what the real service would return for the name question
    if j.get("source_language_code") == "en-IN" and j.get("target_language_code") in SAMPLES:   # v27: English -> Hindi/Tamil/Telugu
        return {"translated_text": SAMPLES[j["target_language_code"]]}
    return {"translated_text": "Where is your home?"}

@app.post("/tts")
async def tts(request: Request):
    import base64, io, math, struct, wave
    j = await request.json()
    assert j.get("language_code") in SAMPLES and j.get("text")
    LAST["tts_language"] = j["language_code"]
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:                              # 0.4 s beep so the browser really plays something
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(8800)))
    return {"request_id": "mock", "audios": [base64.b64encode(buf.getvalue()).decode()]}

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=9100, log_level="warning")
