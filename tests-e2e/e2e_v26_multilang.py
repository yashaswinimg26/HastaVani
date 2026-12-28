"""v26: Speech to ISL accepts Kannada, English, Hindi, Tamil, Telugu (voice and typed). Needs mock_sarvam.py + backend + frontend running.
Checks, per language: the language reaches speech-to-text, the translation step gets the right source language, the heard text is shown with its own
language label, the sign chips and the avatar appear. Also: typed text picks its language from the script, ISL to Speech offers all five (v27),
the five-button picker does not overflow at 390 px, and the old Kannada/English path is untouched.  Usage: e2e_v26_multilang.py URL"""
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
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        for lang in ["hi-IN", "ta-IN", "te-IN", "kn-IN", "en-IN"]:
            ctx = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await ctx.new_page()
            errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
            reqs = []
            pg.on("request", lambda r: reqs.append((r.url, (r.post_data_buffer or b"").decode("latin1"))) if "/api/pipeline" in r.url or "/api/isl" in r.url else None)
            await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1500)
            check(f"{lang}: picker shows all 5 languages", await pg.locator("[data-testid^=vl-]").count() == 5)
            await pg.click(f"[data-testid=vl-{lang}]"); await pg.wait_for_timeout(200)
            check(f"{lang}: chosen button is pressed", await pg.locator(f"[data-testid=vl-{lang}][aria-pressed=true]").count() == 1)
            await pg.click("[data-testid=mic]"); await pg.wait_for_timeout(2500); await pg.click("[data-testid=mic]")
            await pg.wait_for_timeout(7000)
            check(f"{lang}: speech-to-text got language_code={lang}", last().get("stt_language") == lang, last())
            box = await pg.input_value("[data-testid=text-input]")
            if lang in RANGE:
                lo, hi = RANGE[lang]; check(f"{lang}: recognised text is in that script", any(lo <= ch <= hi for ch in box), box)
                check(f"{lang}: translation source language is {lang}", last().get("tr_source") == lang, last())
                check(f"{lang}: heard row labelled {NAME[lang]}", (await pg.locator("[data-testid=heard-text]").count()) == 1 and
                      (await pg.locator("[data-testid=heard-text]").get_attribute("lang")) == lang[:2])
            else:
                check(f"{lang}: English text shown", "Where" in box, box)
            pl = [r for r in reqs if "pipeline" in r[0]]
            check(f"{lang}: pipeline request carries the language", bool(pl) and lang in pl[0][1], pl[:1])
            chips = await pg.locator(".chips .chip").count()
            check(f"{lang}: ISL sign chips shown (same meaning gives signs)", chips >= 2, chips)
            check(f"{lang}: avatar canvas present", await pg.locator("canvas").count() >= 1)
            check(f"{lang}: no page errors", not errs, errs[:2])
            await ctx.close()
        # same sentence in all languages -> same sign sequence
        seqs = {}
        for lang in ["kn-IN", "en-IN", "hi-IN", "ta-IN", "te-IN"]:
            ctx = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await ctx.new_page()
            await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1200)
            await pg.click(f"[data-testid=vl-{lang}]")
            await pg.click("[data-testid=mic]"); await pg.wait_for_timeout(2500); await pg.click("[data-testid=mic]"); await pg.wait_for_timeout(7000)
            seqs[lang] = await pg.locator(".chips .chip").all_inner_texts(); await ctx.close()
        check("all five languages give the same sign sequence", all(v == seqs["en-IN"] and v for v in seqs.values()), seqs)
        # typed text: language from script; Latin text goes the English way
        ctx = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await ctx.new_page(); reqs = []
        pg.on("request", lambda r: reqs.append((r.url, (r.post_data_buffer or b"").decode("utf8", "ignore"))) if "/api/pipeline" in r.url or "/api/isl" in r.url else None)
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1200)
        for txt, want in [("आपका घर कहाँ है?", "hi-IN"), ("உங்கள் வீடு எங்கே?", "ta-IN"), ("మీ ఇల్లు ఎక్కడ?", "te-IN"), ("ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?", "kn-IN")]:
            reqs.clear(); await pg.fill("[data-testid=text-input]", txt); await pg.click("[data-testid=convert]"); await pg.wait_for_timeout(3000)
            check(f"typed {want}: pipeline gets {want}", any("/api/pipeline" in u and want in d for u, d in reqs), reqs[:1])
        reqs.clear(); await pg.fill("[data-testid=text-input]", "Where is your home?"); await pg.click("[data-testid=convert]"); await pg.wait_for_timeout(3000)
        check("typed English: /api/isl (no translation call)", any("/api/isl" in u for u, d in reqs) and not any("/api/pipeline" in u for u, d in reqs), reqs[:2])
        await ctx.close()
        # ISL to Speech still Kannada/English only
        ctx = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await ctx.new_page()
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_timeout(2000)
        check("ISL to Speech offers all five languages (v27)", await pg.locator("[data-testid^=vl-]").count() == 5)
        await ctx.close()
        # choice saved and restored after reload; Hindi choice does not change the ISL to Speech page
        ctx = await b.new_context(viewport={"width": 1366, "height": 900}); pg = await ctx.new_page()
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1200); await pg.click("[data-testid=vl-ta-IN]")
        await pg.reload(); await pg.wait_for_timeout(1200)
        check("Tamil choice survives reload", await pg.locator("[data-testid=vl-ta-IN][aria-pressed=true]").count() == 1)
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_timeout(1500)
        check("ISL to Speech shares the Tamil choice (v27)", await pg.locator("[data-testid=vl-ta-IN][aria-pressed=true]").count() == 1)
        await ctx.close()
        # mobile: no overflow
        ctx = await b.new_context(viewport={"width": 390, "height": 800}); pg = await ctx.new_page()
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1500)
        w = await pg.evaluate("[document.documentElement.scrollWidth, window.innerWidth]")
        check("390px: no horizontal overflow with 5-language picker", w[0] <= w[1], w)
        await ctx.close(); await b.close()
    print("FAILED" if FAIL else "ALL PASSED"); sys.exit(1 if FAIL else 0)
asyncio.run(main())
