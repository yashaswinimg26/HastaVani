"""E2E for Letters mode: reference letters load, a held pose types a letter, 'Add word' makes a token, user can teach a missing letter.
Hands come from MediaPipe landmarks of the repo's cropped photos (fixtures/photo_landmarks.json) fed through the page's own letter code.
usage: python e2e_letters.py [url]"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
LM = json.load(open(Path(__file__).parent / "fixtures/photo_landmarks.json"))
R = {}
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
SET_RANGE = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); }"""
async def set_pause(pg, v):
    await pg.evaluate(SET_RANGE, ["[data-testid=pause-slider]", str(v)]); await pg.wait_for_timeout(150)
FEED = """async ([hands, frames]) => { for (let i = 0; i < frames; i++) window.__sign2speech.feedLetters(hands); window.__sign2speech.feedLetters([]); }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1500}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.click("[data-testid=mode-letters]")
        await pg.wait_for_selector("[data-testid=letters-panel] .chip", timeout=20000)
        chips = await pg.eval_on_selector_all("[data-testid=letters-panel] .chip", "e => e.map(x => x.textContent[0])")
        check("24 reference letters loaded (T and Z have none)", len(chips) == 24 and "T" not in chips and "Z" not in chips, chips)
        await set_pause(pg, 0)
        for L in "GLOBAL":
            await pg.evaluate(FEED, [LM["cropped"][L], 12])
        sp = await pg.inner_text("[data-testid=spelling]")
        check("held poses type the letters in order", sp == "GLOBAL", sp)
        await pg.click("[data-testid=add-word]")
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        check("'Add word' turns the spelling into a sentence token", toks == ["global"], toks)
        # teach the missing letter T with one hand pose, hold it
        await pg.fill("[data-testid=letter-teach]", "T")
        await pg.evaluate(FEED, [LM["original"]["A"], 12])
        await pg.fill("[data-testid=letter-teach]", ""); await pg.wait_for_timeout(400)
        chips = await pg.eval_on_selector_all("[data-testid=letters-panel] .chip", "e => e.map(x => x.textContent)")
        check("a user-taught letter T appears with 1 example", any(c.startswith("T") and "1×" in c for c in chips), chips)
        # pause after each letter: a second letter made during the pause is ignored, then accepted after it
        await set_pause(pg, 1.5)
        before = await pg.evaluate("window.__sign2speech.spelling()")
        await pg.evaluate(FEED, [LM["cropped"]["G"], 12]); await pg.evaluate(FEED, [LM["cropped"]["L"], 12])
        s1 = await pg.evaluate("window.__sign2speech.spelling()")
        check("a letter made during the pause is ignored", s1 == before + "G", (before, s1))
        await pg.wait_for_timeout(1700)
        await pg.evaluate(FEED, [LM["cropped"]["L"], 12])
        s2 = await pg.evaluate("window.__sign2speech.spelling()")
        check("the next letter is accepted after the pause", s2 == before + "GL", s2)
        await set_pause(pg, 0)
        await pg.reload(); await pg.wait_for_function("window.__sign2speech"); await pg.click("[data-testid=mode-letters]")
        await pg.wait_for_selector("[data-testid=letters-panel] .chip")
        chips = await pg.eval_on_selector_all("[data-testid=letters-panel] .chip", "e => e.map(x => x.textContent[0])")
        check("taught letter survives a page reload", "T" in chips, chips)
        check("no page errors", not errs, errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
