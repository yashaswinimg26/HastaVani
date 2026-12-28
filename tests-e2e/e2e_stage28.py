#!/usr/bin/env python3
"""Stage 28 (v21): diagnostics panel + Test Lab + stage timings + recogniser presets.
usage: python e2e_stage28.py fixtures/avatar_landmarks.json [url]
Uses REAL MediaPipe landmarks of the avatar as a stand-in signer (see README); timings are for this sandbox's CPU, not a laptop."""
import asyncio, json, sys
from playwright.async_api import async_playwright
LM = json.load(open(sys.argv[1])); URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:5173"
R = {}
def check(n, ok, d=""):
    R[n] = "PASS" if ok else f"FAIL {d}"; print(R[n][:4], n, "" if ok else d)
FEED = """async ([reps]) => { let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) window.__sign2speech.feed(fr, (t += 33)); for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); }
  window.__t = t; }"""
SET = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }"""
SIGNS = [("your", "L:A"), ("name", "L:B"), ("what", "L:L")]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=["--no-sandbox"])
        pg = await (await b.new_context(viewport={"width": 1000, "height": 1500})).new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.evaluate(SET, ["[data-testid=pause-slider]", "0"])
        for lab, s in SIGNS:
            await pg.fill("[data-testid=teach-input]", lab); await pg.evaluate(FEED, [LM[s][:3]])
        await pg.fill("[data-testid=teach-input]", "")
        check("panel is closed by default (nothing measured)", not await pg.is_visible("[data-testid=diag-live]"))
        await pg.click("[data-testid=lab-toggle]")
        check("diagnostic panel opens", await pg.is_visible("[data-testid=diag-live]"))
        await pg.evaluate(FEED, [[LM[SIGNS[0][1]][3]]]); await pg.wait_for_timeout(900)
        txt = await pg.inner_text("[data-testid=diag-last]")
        check("last sign explanation shows best/second/distance/margin/confidence/latency", all(k in txt for k in ["best", "second", "margin", "confidence", "hand stopped"]), txt[:300])
        st = await pg.inner_text("[data-testid=diag-stages]")
        check("stage table has recognition + wait rows", "recognition" in st and "wait after hand stopped" in st, st[:300])
        # Test Lab: record 3 tests per sign (held-out repetitions 3..), then evaluate
        for lab, s in SIGNS:
            await pg.select_option("[data-testid=test-expect]", lab)
            await pg.evaluate(FEED, [LM[s][3:5]])
        await pg.select_option("[data-testid=test-expect]", "")
        n = await pg.inner_text("[data-testid=test-count]")
        check("6 test recordings stored (separate from taught)", n.startswith("6"), n)
        lab_after = await pg.evaluate("window.__sign2speech.labels()")
        counts = await pg.evaluate("window.__sign2speech.labels().map(l => 0)")
        await pg.click("[data-testid=test-eval]"); await pg.wait_for_selector("[data-testid=test-results]", timeout=60000)
        res = await pg.inner_text("[data-testid=test-results]")
        check("evaluation shows accuracy/precision/coverage/false-accept/latency", all(k in res for k in ["accuracy", "precision", "coverage", "false-accept", "hand stopped"]), res[:300])
        # presets reversible
        await pg.click("input[name=preset] >> nth=0"); msg = await pg.inner_text("[data-testid=lab-msg]")
        check("switching to the v19 preset keeps taught signs", "not changed" in msg and sorted(await pg.evaluate("window.__sign2speech.labels()")) == sorted(lab_after), msg)
        await pg.reload(); await pg.wait_for_function("window.__sign2speech", timeout=60000); await pg.click("[data-testid=lab-toggle]")
        check("test recordings survive a reload", (await pg.inner_text("[data-testid=test-count]")).startswith("6"))
        check("no page errors", not errs, errs[:2])
        await b.close()
    print("FAILED:", [k for k, v in R.items() if v != "PASS"] or "none")
asyncio.run(main())
