"""Small retry + text-chunking helpers for the Sarvam calls (no extra dependencies).

post_with_retry: retries transport errors / timeouts and HTTP 429, 502, 503, 504 with
exponential backoff (honours Retry-After). The LAST response (or the last exception) is
returned/raised unchanged, so the callers' existing error messages stay the same.
"""
import asyncio
import os
import re

import httpx

RETRY_STATUS = (429, 502, 503, 504)
ATTEMPTS = max(1, int(os.getenv("SARVAM_RETRIES", "3")))
BACKOFF = float(os.getenv("SARVAM_RETRY_BACKOFF", "0.8"))  # seconds, doubles each attempt
MAX_WAIT = 8.0


def _wait_for(resp, attempt: int) -> float:
    wait = BACKOFF * (2 ** attempt)
    if resp is not None:
        ra = resp.headers.get("retry-after")
        if ra:
            try:
                wait = max(wait, float(ra))
            except ValueError:
                pass
    return min(wait, MAX_WAIT)


async def post_with_retry(send, attempts: int | None = None):
    """`send` is an async callable that performs ONE request and returns an httpx.Response."""
    n = attempts or ATTEMPTS
    last_exc = None
    resp = None
    for i in range(n):
        try:
            resp = await send()
            last_exc = None
        except httpx.HTTPError as exc:  # timeouts, connection errors...
            last_exc, resp = exc, None
        else:
            if resp.status_code not in RETRY_STATUS:
                return resp
        if i < n - 1:
            await asyncio.sleep(_wait_for(resp, i))
    if last_exc is not None:
        raise last_exc
    return resp


_SENT = re.compile(r"(?<=[.?!।])\s+")


def split_text(text: str, limit: int) -> list[str]:
    """Split on sentence ends (. ? ! ।) and pack sentences into chunks <= limit characters.
    A single sentence longer than the limit is cut at the last space before the limit."""
    text = (text or "").strip()
    if not text:
        return []
    chunks, cur = [], ""
    for s in _SENT.split(text):
        while len(s) > limit:
            cut = s.rfind(" ", 0, limit)
            cut = cut if cut > 0 else limit
            if cur:
                chunks.append(cur); cur = ""
            chunks.append(s[:cut].strip()); s = s[cut:].strip()
        if not s:
            continue
        if cur and len(cur) + 1 + len(s) > limit:
            chunks.append(cur); cur = s
        else:
            cur = f"{cur} {s}".strip()
    if cur:
        chunks.append(cur)
    return chunks
