"""v27: ISL to Speech gives its sentence and voice in Kannada, English, Hindi, Tamil or Telugu. Needs mock_sarvam.py + backend + frontend.
Words are added with the page's test hook (no camera), the sentence is made, translated and spoken. Usage: e2e_v27_speech_out.py URL"""
import asyncio, json, sys, urllib.request
from playwright.async_api import async_playwright
URL = sys.argv[1]; FAIL = []
def check(n, ok, d=""):
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"  [{d}]")); (not ok) and FAIL.append(n)
last = lambda: json.load(urllib.request.urlopen("http://127.0.0.1:9100/last"))
RANGE = {"kn-IN": ("\u0c80", "\u0cff"), "hi-IN": ("\u0900", "\u097f"), "ta-IN": ("\u0b80", "\u0bff"), "te-IN": ("\u0c00", "\u0c7f")}
NAME = {"kn-IN": "Kannada", "en-IN": "English", "hi-IN": "Hindi", "ta-IN": "Tamil", "te-IN": "Telugu"}
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--autoplay-policy=no-user-gesture-required"])
        for lang in ["hi-IN", "ta-IN", "te-IN", "kn-IN", "en-IN"]:
            ctx = await b.new_context(viewport={"width": 1100, "height": 1500}); pg = await ctx.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
            check(f"{lang}: picker has 5 languages", await pg.locator("[data-testid^=vl-]").count() == 5)
            await pg.click(f"[data-testid=vl-{lang}]")
            for w in ["your", "name", "what"]: await pg.evaluate("w => window.__sign2speech.addToken(w)", w)
            await pg.click("text=Make sentence"); await pg.wait_for_selector("[data-testid=s2s-result]", timeout=20000)
            out = await pg.inner_text("[data-testid=kannada-out]"); eng = await pg.inner_text("[data-testid=s2s-result]")
            if lang in RANGE:
                lo, hi = RANGE[lang]; check(f"{lang}: sentence shown in that script", any(lo <= ch <= hi for ch in out), out)
                check(f"{lang}: translation asked for target {lang}", last().get("tr_target") == lang, last())
            else:
                check(f"{lang}: English sentence shown without translation", "name" in out.lower(), out)
            check(f"{lang}: result row is labelled {NAME[lang]}", NAME[lang].lower() in eng.lower(), eng[:120])
            check(f"{lang}: speak button names the language", NAME[lang] in await pg.inner_text("[data-testid=speak]"))
            await pg.click("[data-testid=speak]"); await pg.wait_for_timeout(2500)
            check(f"{lang}: text-to-speech asked for {lang}", last().get("tts_language") == lang, last())
            msg = await pg.inner_text("[data-testid=speak-msg]") if await pg.locator("[data-testid=speak-msg]").count() else ""
            check(f"{lang}: audio playing message", "Playing" in msg, msg)
            check(f"{lang}: history keeps the language", (await pg.evaluate("window.__sign2speech.history()"))[0]["language"] == lang)
            check(f"{lang}: no page errors", not errs, errs[:2]); await ctx.close()
        # shared choice and reload
        ctx = await b.new_context(viewport={"width": 1100, "height": 1500}); pg = await ctx.new_page()
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech"); await pg.click("[data-testid=vl-te-IN]")
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1200)
        check("language chosen on ISL to Speech is also selected on Speech to ISL", await pg.locator("[data-testid=vl-te-IN][aria-pressed=true]").count() == 1)
        await ctx.close()
        ctx = await b.new_context(viewport={"width": 390, "height": 900}); pg = await ctx.new_page()
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_timeout(2500)
        w = await pg.evaluate("[document.documentElement.scrollWidth, window.innerWidth]")
        check("390px: no horizontal overflow on ISL to Speech with 5 languages", w[0] <= w[1], w)
        await ctx.close(); await b.close()
    print("FAILED" if FAIL else "ALL PASSED"); sys.exit(1 if FAIL else 0)
asyncio.run(main())
