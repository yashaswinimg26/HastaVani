"""
Security layer (v25): headers, rate limiting, body-size limit, admin token, production switches.

Everything is configured with environment variables (see .env.example) and is safe by default:
  HASTAVANI_ENV=production   turns off /docs, /openapi.json and hides upstream error text from clients.
  ADMIN_TOKEN=...            required (header X-Admin-Token) for the write/list endpoints. Unset = those endpoints are disabled (403).
  RATE_LIMIT_PER_MIN         general limit per client per minute (default 120).
  RATE_LIMIT_HEAVY_PER_MIN   limit for the paid-upstream endpoints: transcribe/translate/speak/pipeline (default 20).
  TRUSTED_PROXY=1            only then is X-Forwarded-For used to find the client address.
  MAX_BODY_MB                maximum request body (default 26, a little above MAX_UPLOAD_MB).
The limiter is in memory (one process). For several workers put a limiter in front (nginx, Cloudflare).
"""
import hmac
import logging
import os
import time
from collections import defaultdict, deque

from fastapi import Header, HTTPException, Request
from fastapi.responses import JSONResponse

log = logging.getLogger("security")

HEAVY_PATHS = ("/api/transcribe", "/api/translate", "/api/pipeline", "/api/speak", "/api/sign2speech",
               "/api/to-kannada", "/api/signs-to-sentence", "/api/isl")


def is_production() -> bool:
    return os.getenv("HASTAVANI_ENV", "").strip().lower() in ("prod", "production")


def _int(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name, str(default))))
    except ValueError:
        return default


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()",
    "Cache-Control": "no-store",
}


def require_admin(x_admin_token: str | None = Header(default=None)):
    """Dependency for endpoints that change or list stored data."""
    expected = os.getenv("ADMIN_TOKEN", "")
    if not expected:
        raise HTTPException(status_code=403, detail="This endpoint is disabled (no ADMIN_TOKEN is configured).")
    if not x_admin_token or not hmac.compare_digest(x_admin_token.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="Admin token missing or wrong.")


class _Limiter:
    def __init__(self):
        self.hits: dict[str, deque] = defaultdict(deque)
        self.last_sweep = time.monotonic()

    def check(self, key: str, limit: int, window: float = 60.0):
        """Return 0 if allowed, else seconds to wait."""
        now = time.monotonic()
        q = self.hits[key]
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return max(1, int(window - (now - q[0])) + 1)
        q.append(now)
        if now - self.last_sweep > 300:  # drop idle clients so memory cannot grow forever
            self.last_sweep = now
            for k in [k for k, v in self.hits.items() if not v or now - v[-1] > window]:
                self.hits.pop(k, None)
        return 0


def _client_ip(request: Request) -> str:
    if os.getenv("TRUSTED_PROXY", "") in ("1", "true", "yes"):
        fwd = request.headers.get("x-forwarded-for", "")
        if fwd:
            return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def install(app):
    limiter = _Limiter()
    max_body = _int("MAX_BODY_MB", 26) * 1024 * 1024

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path = request.url.path
        if path.startswith("/api/") and request.method != "OPTIONS":
            # 1) body size, decided from the header before anything is read
            cl = request.headers.get("content-length")
            if cl and cl.isdigit() and int(cl) > max_body:
                return JSONResponse({"detail": "Request too large."}, status_code=413)
            # 2) rate limit (health is exempt so uptime checks never lock anyone out)
            if path != "/api/health":
                ip = _client_ip(request)
                heavy = path in HEAVY_PATHS
                limit = _int("RATE_LIMIT_HEAVY_PER_MIN", 20) if heavy else _int("RATE_LIMIT_PER_MIN", 120)
                wait = limiter.check(f"{'h' if heavy else 'g'}:{ip}", limit)
                if wait:
                    return JSONResponse({"detail": "Too many requests. Please wait a moment and try again."},
                                        status_code=429, headers={"Retry-After": str(wait), **SECURITY_HEADERS})
        resp = await call_next(request)
        for k, v in SECURITY_HEADERS.items():
            if path.startswith("/api/"):
                resp.headers.setdefault(k, v)
            elif k != "Cache-Control":
                resp.headers.setdefault(k, v)
        return resp

    @app.exception_handler(HTTPException)
    async def http_exc(request: Request, exc: HTTPException):
        detail = exc.detail
        if is_production() and exc.status_code >= 500:
            log.warning("hidden from client (%s %s): %s", request.method, request.url.path, detail)
            detail = "The server could not complete this request. Please try again later."
        return JSONResponse({"detail": detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))
