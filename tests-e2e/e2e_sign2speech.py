"""E2E for the sign -> speech page.
Part 1 (real camera path): fake camera device -> real MediaPipe Hands loads from /mediapipe/hands -> status shows frames processed.
Part 2 (full chain): REAL MediaPipe landmarks of the avatar signing (stand-in for a person; see README) are fed through the page's
   segmenter + recogniser: teach 3 examples each of 3 signs, recognise a 4th, make sentence, Kannada, play audio (mock Sarvam).
usage: python e2e_sign2speech.py LANDMARKS.json [url] [out_dir]   (LANDMARKS.json from work/extract_landmarks.py)"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright
LM = json.load(open(sys.argv[1]))
URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:5173"
OUT = Path(sys.argv[3] if len(sys.argv) > 3 else "e2e_out"); OUT.mkdir(exist_ok=True, parents=True)
R = {}
def check(name, ok, extra=""):
    R[name] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + name, "" if ok else extra)
STAND_IN = [("your", "L:A"), ("name", "L:B"), ("what", "L:L")]   # taught label <- avatar sign used as the "person"
FEED = """async ([reps, label0]) => {
  let t = Math.max(window.__t || 0, performance.now()) + 1000; // synthetic clock must never run backwards
  for (const rep of reps) { for (const fr of rep) { window.__sign2speech.feed(fr, (t += 33)); }
    for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); }
  window.__t = t;
}"""
SET_RANGE = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); }"""
async def set_pause(pg, v):
    await pg.evaluate(SET_RANGE, ["[data-testid=pause-slider]", str(v)]); await pg.wait_for_timeout(150)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist",
                  "--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--autoplay-policy=no-user-gesture-required"])
        ctx = await b.new_context(viewport={"width": 1000, "height": 1500}, permissions=["camera"])
        pg = await ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        # ---- part 1: camera + tracker start
        await pg.click("text=Turn camera on")
        try:
            await pg.wait_for_function("document.querySelector('[data-testid=cam-status]').textContent.includes('hand(s) seen')", timeout=120000)
            check("camera starts and the local MediaPipe tracker processes frames", True)
        except Exception as e:
            check("camera starts and the local MediaPipe tracker processes frames", False, errs[:2])
        await pg.click("text=Turn camera off")
        # ---- part 2: teach (pause disabled here so the quick-fire test feeds are not ignored; pause is tested in part 3)
        await set_pause(pg, 0)
        for label, sign in STAND_IN:
            await pg.fill("[data-testid=teach-input]", label)
            await pg.evaluate(FEED, [LM[sign][:3], label])
        await pg.fill("[data-testid=teach-input]", "")
        labels = await pg.evaluate("window.__sign2speech.labels()")
        check("3 signs taught (3 examples each)", sorted(labels) == ["name", "what", "your"], labels)
        await pg.click("[data-testid=alike-btn]"); await pg.wait_for_timeout(1500)
        check("'Which of my signs look alike?' answers (list or 'none')", await pg.is_visible("[data-testid=alike-list]") or "No two taught signs" in (await pg.inner_text("[data-testid=alike-box]")), await pg.inner_text("[data-testid=alike-box]"))
        # ---- recognise held-out repetition 4 of each, in order your -> name -> what
        for label, sign in STAND_IN:
            await pg.evaluate(FEED, [[LM[sign][3]], ""])
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        lm0 = await pg.inner_text("[data-testid=last]")
        check("held-out repetitions recognised in order", toks == ["your", "name", "what"], (toks, lm0, await pg.inner_text("[data-testid=pause-note]")))
        # ---- part 3: pause after each recognised word + adding a word with an automatic example count
        await pg.get_by_role("button", name="Clear", exact=True).click()
        await set_pause(pg, 2)
        await pg.evaluate(FEED, [[LM["L:A"][4]], ""])
        n1 = len(await pg.evaluate("window.__sign2speech.tokens()"))
        await pg.wait_for_timeout(300)
        note = await pg.inner_text("[data-testid=pause-note]")
        check("a word is recognised and a pause message with countdown appears", n1 == 1 and "Pause" in note, (n1, note))
        await pg.evaluate(FEED, [[LM["L:B"][4]], ""])
        n2 = len(await pg.evaluate("window.__sign2speech.tokens()"))
        check("a sign made during the pause is ignored", n2 == 1, n2)
        await pg.wait_for_timeout(2300)
        await pg.evaluate(FEED, [[LM["L:B"][4]], ""])
        n3 = len(await pg.evaluate("window.__sign2speech.tokens()"))
        check("after the pause the next sign is recognised", n3 == 2, n3)
        await set_pause(pg, 0)
        await pg.fill("[data-testid=teach-target]", "2")
        await pg.fill("[data-testid=teach-input]", "newword")
        await pg.evaluate(FEED, [LM["L:W"][:2], "newword"])
        left = await pg.input_value("[data-testid=teach-input]")
        has = await pg.evaluate("window.__sign2speech.labels().includes('newword')")
        check("added word stops teaching by itself after the chosen 2 examples", has and left == "", (has, left))
        await pg.get_by_role("button", name="Clear", exact=True).click()
        for _, s in STAND_IN:
            await pg.evaluate(FEED, [[LM[s][3]], ""])
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        lastmsg = await pg.inner_text("[data-testid=last]")
        check("recognition still works in order after adding a word", toks == ["your", "name", "what"], (toks, lastmsg))
        await pg.click("text=Make sentence")
        await pg.wait_for_selector("[data-testid=s2s-result]", timeout=20000)
        en = await pg.inner_text("[data-testid=s2s-result] .row"); kn = await pg.inner_text("[data-testid=kannada-out]")
        check("English sentence from the signs", "What is your name?" in en, en)
        check("Kannada text returned", len(kn) > 3 and any("ಀ" <= c <= "೿" for c in kn), kn)
        await pg.click("text=Speak Kannada")
        await pg.wait_for_function("document.querySelector('[data-testid=speak-msg]')", timeout=20000)
        msg = await pg.inner_text("[data-testid=speak-msg]")
        played = await pg.evaluate("(() => { const a = document.querySelector('audio'); return a && a.src.startsWith('blob:') && a.duration > 0.2; })()")
        check("Kannada audio fetched and loaded into the player", played and "Playing" in msg, msg)
        await pg.screenshot(path=str(OUT / "sign2speech.png"), full_page=True)
        check("no page errors", not [e for e in errs if "favicon" not in e], errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
