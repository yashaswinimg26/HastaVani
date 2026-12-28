"""E2E: unknown signs are spelled (not ignored), spelled words join the sentence, guided letter teaching walks A -> B -> ...
usage: python e2e_spell.py fixtures/avatar_landmarks.json fixtures/photo_landmarks.json [url]"""
import asyncio, json, sys
from playwright.async_api import async_playwright
AV = json.load(open(sys.argv[1])); PH = json.load(open(sys.argv[2]))
URL = sys.argv[3] if len(sys.argv) > 3 else "http://127.0.0.1:5173"
R = {}
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
SET_RANGE = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); }"""
FEED = """async ([reps, label0]) => {
  let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) { window.__sign2speech.feed(fr, (t += 33)); }
    for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); }
  window.__t = t; }"""
FEEDL = """async ([hands, frames]) => { for (let i = 0; i < frames; i++) window.__sign2speech.feedLetters(hands); window.__sign2speech.feedLetters([]); }"""
async def pause(pg, v):
    await pg.evaluate(SET_RANGE, ["[data-testid=pause-slider]", str(v)]); await pg.wait_for_timeout(150)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1500}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.wait_for_selector("[data-testid=spell-unknown]", timeout=60000); await pg.check("[data-testid=spell-unknown]")   # v22: off by default
        await pause(pg, 0)
        for label, sign in [("your", "L:A"), ("name", "L:B")]:
            await pg.fill("[data-testid=teach-input]", label); await pg.evaluate(FEED, [AV[sign][:3], label])
        await pg.fill("[data-testid=teach-input]", "")
        # a sign that was never taught
        await pg.evaluate(FEED, [[AV["L:L"][4]], ""])
        mode = await pg.evaluate("window.__sign2speech.mode()")
        note = await pg.inner_text("[data-testid=spell-note]") if await pg.query_selector("[data-testid=spell-note]") else ""
        check("an unknown sign switches to spelling instead of being ignored", mode == "letters" and "Fingerspell" in note, (mode, note))
        await pg.wait_for_selector("[data-testid=letters-panel] .chip", timeout=20000)
        await pause(pg, 0)
        for L in "GO":
            await pg.evaluate(FEEDL, [PH["cropped"][L], 12])
        check("letters are typed", await pg.inner_text("[data-testid=spelling]") == "GO")
        await pg.wait_for_timeout(5200)   # signer stops: the word is finished
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        check("the spelled word is added to the sentence by itself", toks == ["go"], toks)
        check("it returns to word mode", await pg.evaluate("window.__sign2speech.mode()") == "words")
        # switch off: unknown signs are ignored again
        await pg.uncheck("[data-testid=spell-unknown]")
        await pg.evaluate(FEED, [[AV["L:L"][4]], ""])
        check("with the option off the sign stays in word mode", await pg.evaluate("window.__sign2speech.mode()") == "words")
        await pg.check("[data-testid=spell-unknown]")
        # guided letter teaching
        await pg.click("[data-testid=mode-letters]"); await pg.wait_for_selector("[data-testid=letters-panel] .chip")
        await pg.fill("[data-testid=guide-per]", "2")
        await pg.evaluate("window.__sign2speech.startGuide()")
        await pg.wait_for_selector("[data-testid=guide-card] img")
        g0 = await pg.evaluate("window.__sign2speech.guide()")
        check("guided teaching starts at A", g0["on"] and g0["teach"] == "A", g0)
        await pg.evaluate(FEEDL, [PH["cropped"]["A"], 12]); await pg.evaluate(FEEDL, [PH["cropped"]["A"], 12])
        await pg.wait_for_timeout(400)  # React applies the new letter after the next render
        g1 = await pg.evaluate("window.__sign2speech.guide()")
        check("after 2 examples it moves on to B", g1["teach"] == "B" and g1["i"] == 1, g1)
        src = await pg.get_attribute("[data-testid=guide-card] img", "src")
        check("the chart picture for B is shown", src.endswith("/B.png"), src)
        r = await pg.evaluate("fetch('/letters/chart/B.png').then(r => r.status)")
        check("chart pictures are served", r == 200, r)
        await pg.click("[data-testid=guide-skip]")
        g2 = await pg.evaluate("window.__sign2speech.guide()")
        check("Skip goes to C", g2["teach"] == "C", g2)
        check("no page errors", not errs, errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
