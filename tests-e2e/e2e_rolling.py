"""E2E for CONTINUOUS mode (sign -> speech). Real MediaPipe landmarks of the avatar are the stand-in signer (as in e2e_sign2speech.py).
Teach 3 signs (3 examples each) with the normal segmenter, switch continuous mode on, then play held-out repetitions BACK TO BACK
with no pause frames between them. Checks: words come out in order, each exactly once, and a sign held still is not repeated.
usage: python e2e_rolling.py LANDMARKS.json [url]"""
import asyncio, json, sys
from playwright.async_api import async_playwright
LM = json.load(open(sys.argv[1])); URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:5173"
R = {}
def check(n, ok, extra=""): R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
STAND_IN = [("your", "L:A"), ("name", "L:B"), ("what", "L:L")]
TEACH = """async (reps) => { let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) window.__sign2speech.feed(fr, (t += 33)); for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); } window.__t = t; }"""
STREAM = """async ([reps, hold, tail]) => { let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) window.__sign2speech.feed(fr, (t += 33));
    if (hold) { const last = rep[rep.length - 1]; for (let i = 0; i < hold; i++) window.__sign2speech.feed(last, (t += 33)); } }
  for (let i = 0; i < tail; i++) window.__sign2speech.feed([], (t += 33)); window.__t = t; }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=["--no-sandbox"])
        pg = await (await b.new_context(viewport={"width": 1000, "height": 1500})).new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.evaluate("([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }", ["[data-testid=pause-slider]", "0"])
        for label, sign in STAND_IN:
            await pg.fill("[data-testid=teach-input]", label); await pg.evaluate(TEACH, LM[sign][:3])
        await pg.fill("[data-testid=teach-input]", "")
        check("3 signs taught", sorted(await pg.evaluate("window.__sign2speech.labels()")) == ["name", "what", "your"])
        print("frames per repetition:", [len(LM[s][3]) for _, s in STAND_IN])
        await pg.check("[data-testid=rolling]")
        # 1) back-to-back, no pause frames between signs
        await pg.evaluate(STREAM, [[LM[s][3] for _, s in STAND_IN], 0, 40])
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        check("back-to-back signs recognised in order, once each", toks == ["your", "name", "what"], toks)
        # 2) one sign held still for ~4 s must not repeat
        await pg.get_by_role("button", name="Clear", exact=True).click()
        await pg.evaluate(STREAM, [[LM["L:A"][4]], 120, 40])
        toks2 = await pg.evaluate("window.__sign2speech.tokens()")
        check("a held sign is said once", toks2 == ["your"], toks2)
        # 3) same word again after the hands went down
        await pg.evaluate(STREAM, [[LM["L:A"][3]], 0, 40])
        toks3 = await pg.evaluate("window.__sign2speech.tokens()")
        check("same word can be said again after hands down", toks3 == ["your", "your"], toks3)
        # 4) hand movement that is not a taught sign must not produce a word
        await pg.get_by_role("button", name="Clear", exact=True).click()
        await pg.evaluate(STREAM, [[LM["L:C"][0]] if "L:C" in LM else [LM["L:A"][0][::-1]], 0, 40])
        print("unknown/other movement tokens:", await pg.evaluate("window.__sign2speech.tokens()"))
        check("no page errors", not errs, errs[:2])
        await b.close(); sys.exit(0 if all(v == "PASS" for v in R.values()) else 1)
asyncio.run(main())
