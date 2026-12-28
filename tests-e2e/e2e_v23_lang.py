"""v23: language choice is passed through the stages. English voice -> /api/transcribe(language=en-IN) -> /api/pipeline(language=en-IN, no translation).
Kannada default unchanged. usage: e2e_v23_lang.py URL"""
import asyncio, sys
from playwright.async_api import async_playwright
URL = sys.argv[1]; FAIL = []
def check(n, ok, d=""):
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"  [{d}]")); (not ok) and FAIL.append(n)
async def run(pg, lang):
    reqs = []
    pg.on("request", lambda r: reqs.append((r.url, (r.post_data_buffer or b"").decode("latin1"))) if "/api/transcribe" in r.url or "/api/pipeline" in r.url else None)
    await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1500)
    await pg.click(f"[data-testid=vl-{lang}]"); await pg.wait_for_timeout(200)
    await pg.click("[data-testid=mic]"); await pg.wait_for_timeout(2500); await pg.click("[data-testid=mic]")
    await pg.wait_for_timeout(5000)
    return reqs
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        for lang in ["en-IN", "kn-IN"]:
            pg = await (await b.new_context(viewport={"width": 1366, "height": 768})).new_page()
            reqs = await run(pg, lang)
            import urllib.request, json
            seen = json.load(urllib.request.urlopen("http://127.0.0.1:9100/last")).get("stt_language")
            pl = [r for r in reqs if "pipeline" in r[0]]
            check(f"{lang}: speech-to-text received language_code={lang}", seen == lang, seen)
            check(f"{lang}: pipeline request carries the language", bool(pl) and lang in pl[0][1], pl[:1])
            box = await pg.input_value("[data-testid=text-input]")
            check(f"{lang}: recognised text shown in that language", ("Where" in box) if lang == "en-IN" else any("\u0c80" <= ch <= "\u0cff" for ch in box), box)
            # switching language without reload keeps the page working
            other = "kn-IN" if lang == "en-IN" else "en-IN"
            await pg.click(f"[data-testid=vl-{other}]"); await pg.wait_for_timeout(300)
            check(f"{lang}->{other}: switch without restart", await pg.locator(f"[data-testid=vl-{other}][aria-pressed=true]").count() == 1)
            # same choice is shown on the ISL -> Speech page
            await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_timeout(1500)
            check(f"{lang}: choice shared with ISL->Speech page", await pg.locator(f"[data-testid=vl-{other}][aria-pressed=true]").count() == 1)
        await b.close()
    print("FAILED" if FAIL else "ALL PASSED"); sys.exit(1 if FAIL else 0)
asyncio.run(main())
