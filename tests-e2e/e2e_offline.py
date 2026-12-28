"""E2E: offline mode. Needs a PRODUCTION build served (npm run build && npm run preview) - the service worker is off in dev.
usage: python e2e_offline.py http://127.0.0.1:4173"""
import asyncio, sys
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173"
bad = []
def check(n, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
    if not ok: bad.append(n)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        ctx = await b.new_context(viewport={"width": 1100, "height": 900}); pg = await ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/settings"); await pg.wait_for_timeout(1500)
        try:
            await pg.wait_for_function("navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(()=>true)", timeout=60000)
            await pg.wait_for_function("""async()=>{const m=await (await fetch('/precache.json')).json(); const c=await caches.open('hastavani-pre-'+m.version);
              const k=(await c.keys()).length; return k>=m.core.length+m.extra.length}""", timeout=120000)
            check("service worker installed and all offline files cached", True)
        except Exception as e:
            check("service worker installed and all offline files cached", False, str(e)[:200]); await b.close(); sys.exit(1)
        await pg.reload(); await pg.wait_for_timeout(1500)       # now controlled by the worker
        await ctx.set_offline(True)
        for path, marker in [("/settings", "Backend address"), ("/isl-to-speech", "Camera"), ("/speech-to-isl", "Speech")]:
            await pg.goto(URL + path); await pg.wait_for_timeout(2500)
            body = await pg.inner_text("body")
            check(f"{path} opens while offline (page never visited before reload included)", marker in body, body[:120])
        check("offline banner is shown", await pg.locator("[data-testid=offline-banner]").count() == 1)
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(8000)
        check("the 3D avatar still renders offline", await pg.locator("canvas").count() > 0)
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_selector("[data-testid=text-input]", timeout=20000)
        await pg.fill("[data-testid=text-input]", "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?"); await pg.click("[data-testid=convert]"); await pg.wait_for_timeout(2500)
        err = await pg.inner_text("main")  # Kannada needs the online translation service, so offline it must show a clear error
        check("translation offline gives a clear error instead of a fake result", ("[role=alert]" and await pg.locator(".error[role=alert]").count() == 1) , err[:200])
        await ctx.set_offline(False); await pg.wait_for_timeout(500)
        check("banner disappears when the connection returns", await pg.locator("[data-testid=offline-banner]").count() == 0)
        check("no uncaught page errors", not errs, errs[:3])
        await b.close()
    print("\nFAILED:", bad if bad else "none"); sys.exit(1 if bad else 0)
asyncio.run(main())
