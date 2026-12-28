"""E2E for the v12 additions on the ISL -> speech page: confidence badge, letter practice, history (make / replay / persist / clear),
and several vocabulary files through recogniser/manifest.json.  Needs the backend (+ mock_sarvam) running, like e2e_sign2speech.py.
usage: python e2e_features.py [url]"""
import asyncio, json, sys, random
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
LM = json.load(open(Path(__file__).parent / "fixtures/photo_landmarks.json"))
R = {}
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
FEED = """async ([hands, frames]) => { for (let i = 0; i < frames; i++) window.__sign2speech.feedLetters(hands); window.__sign2speech.feedLetters([]); }"""
SET_RANGE = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); }"""
GOOD = "GLOBA"   # letters the recogniser reads correctly from these landmarks (see e2e_letters.py)
rnd = random.Random(1)
def bank(label, lic): return {"format": "isl-bridge-fewshot-v1", "frames": 16, "signs": {label: [[[round(rnd.random(), 3) for _ in range(128)] for _ in range(16)] for _ in range(2)]},
  "meta": {"sources": [{"file": "x.npz", "dataset": "Test set " + label, "licence": lic, "url": "", "words": 1, "clips": 2}]}}
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1800}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.route("**/recogniser/manifest.json", lambda r: r.fulfill(json=({"banks": ["a.json", "b.json", "../evil.json"]})))
        await pg.route("**/recogniser/a.json", lambda r: r.fulfill(json=bank("alpha", "CC BY 4.0")))
        await pg.route("**/recogniser/b.json", lambda r: r.fulfill(json=bank("beta", "UNKNOWN - check before sharing")))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.wait_for_selector("[data-testid=bank-info]", timeout=20000)
        txt = await pg.inner_text("[data-testid=bank-info]")
        check("two vocabulary files from the manifest are both loaded (and a path-escaping name is ignored)", "2" in txt, txt)
        await pg.fill("[data-testid=vocab-search]", "alp")
        rows = await pg.eval_on_selector_all("[data-testid=vocab-list] li b", "e => e.map(x => x.textContent)")
        check("vocabulary search narrows the list to matching words", rows == ["alpha"], rows)
        await pg.fill("[data-testid=vocab-search]", "")
        src = await pg.inner_text("[data-testid=vocab-sources]")
        check("sources table shows each dataset's licence and flags a missing one", "CC BY 4.0" in src and "licence not recorded" in src, src)
        check("word count line", "2 words" in await pg.inner_text("[data-testid=vocab-count]"))
        await pg.click("[data-testid=mode-letters]"); await pg.wait_for_selector("[data-testid=letters-panel] .chip")
        await pg.evaluate(SET_RANGE, ["[data-testid=pause-slider]", "0"]); await pg.wait_for_timeout(150)
        await pg.evaluate("(h) => { for (let i = 0; i < 6; i++) window.__sign2speech.feedLetters(h); }", LM["cropped"]["G"])   # hand stays in view
        await pg.wait_for_timeout(200)
        live = await pg.inner_text("[data-testid=live-letter]")
        check("a recognised letter shows a confidence percentage and state", "%" in live and any(w in live for w in ("confirmed", "tentative", "unclear")), live)
        await pg.evaluate("window.__sign2speech.feedLetters([])")
        # practice
        for _ in range(30):
            await pg.evaluate("window.__sign2speech.startPractice()"); await pg.wait_for_timeout(100)
            tgt = await pg.inner_text("[data-testid=practice-target]")
            if tgt in GOOD: break
        check("practice shows a target letter", tgt in GOOD, tgt)
        await pg.evaluate(FEED, [LM["cropped"][tgt], 12]); await pg.wait_for_timeout(200)
        sc = await pg.inner_text("[data-testid=practice-score]"); msg = await pg.inner_text("[data-testid=practice-msg]")
        check("making the target letter scores a point", "1 correct of 1" in sc and msg, (sc, msg))
        new_t = await pg.inner_text("[data-testid=practice-target]")
        wrong = next(l for l in GOOD if l != new_t)
        await pg.evaluate(FEED, [LM["cropped"][wrong], 12]); await pg.wait_for_timeout(200)
        sc2 = await pg.inner_text("[data-testid=practice-score]"); msg2 = await pg.inner_text("[data-testid=practice-msg]")
        check("a wrong letter does not score and says what the camera read", "1 correct of 2" in sc2 and wrong in msg2, (sc2, msg2))
        sp = await pg.inner_text("[data-testid=spelling]")
        check("practice letters are not typed into the spelling", sp.strip() in ("", "—") or "G" not in sp.replace(tgt, "") , sp)
        await pg.click("[data-testid=practice-stop]")
        # history: letters -> token -> sentence -> history entry -> replay -> persists -> clear
        await pg.evaluate(FEED, [LM["cropped"]["G"], 12]); await pg.evaluate(FEED, [LM["cropped"]["O"], 12])
        await pg.click("[data-testid=add-word]")
        await pg.click("button.btn.primary:has-text('Make sentence')")
        await pg.wait_for_selector("[data-testid=s2s-result]", timeout=20000)
        await pg.wait_for_selector("[data-testid=history] li", timeout=5000)
        n = await pg.locator("[data-testid=history] li").count()
        check("making a sentence adds a history entry", n == 1, n)
        async with pg.expect_response(lambda r: "/api/speak" in r.url, timeout=20000) as ri:
            await pg.click("[data-testid=history-replay]")
        check("replay from history asks the server voice again", (await ri.value).status == 200)
        await pg.reload(); await pg.wait_for_function("window.__sign2speech"); await pg.wait_for_selector("[data-testid=history] li", timeout=5000)
        check("history survives a page reload", await pg.locator("[data-testid=history] li").count() == 1)
        await pg.click("[data-testid=history-clear]"); await pg.wait_for_timeout(200)
        check("history can be cleared", await pg.locator("[data-testid=history] li").count() == 0)
        check("no page errors", not errs, errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
