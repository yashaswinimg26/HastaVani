"""v24 e2e. usage: e2e_v24.py LANDMARKS.json URL
 A  real camera path: the REAL MediaPipe face mesh finds the face in the fake camera video -> anchor (nose, width) used by the recogniser
 B  face distance through the page's own code: same hand shape + path, taught twice with a different face position -> told apart (and not with the feature off)
 C  fast accept: the word is given while the hands are still moving (and only once); off -> it waits for the hands to settle
 D  fast accept never gives a word below the chosen confidence"""
import asyncio, json, sys
from playwright.async_api import async_playwright
LM = json.load(open(sys.argv[1])); URL = sys.argv[2]
FAIL = []
def check(n, ok, d=""):
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"  [{d}]")); (not ok) and FAIL.append(n)
FEED = """async ([reps, face, tail]) => {
  let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) { if (face) window.__sign2speech.setFace(face); window.__sign2speech.feed(fr, (t += 33)); }
    if (tail) for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); }
  window.__t = t;
}"""
# feed one rep frame by frame; report after how many frames the word appeared and how many words there are at the end
TIMED = """async ([rep, hold, face]) => {
  let t = Math.max(window.__t || 0, performance.now()) + 1000; const n0 = window.__sign2speech.tokens().length; let at = null;
  const all = rep.concat(Array.from({ length: hold }, () => rep[rep.length - 1]));      // the hands stay up after the sign (held pose)
  for (let i = 0; i < all.length; i++) { if (face) window.__sign2speech.setFace(face); window.__sign2speech.feed(all[i], (t += 33));
    if (at === null && window.__sign2speech.tokens().length > n0) at = i + 1; }
  const during = window.__sign2speech.tokens().length - n0;
  for (let i = 0; i < 40; i++) window.__sign2speech.feed([], (t += 33));
  window.__t = t; return { frames: rep.length, at, during, total: window.__sign2speech.tokens().length - n0 };
}"""
def anchor(rep, dy):   # face anchor: nose `dy` face-widths above the palm of the first frame (aspect 1, face width 0.2)
    p = rep[0][0]["landmarks"][9]
    return {"nx": p["x"], "ny": p["y"] - dy * 0.2, "w": 0.2, "aspect": 1}
SET_RANGE = """([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }"""
async def fresh(b):
    ctx = await b.new_context(viewport={"width": 1100, "height": 1500}, permissions=["camera"]); pg = await ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
    await pg.evaluate(SET_RANGE, ["[data-testid=pause-slider]", "0"]); await pg.wait_for_timeout(150)
    return pg, errs
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream",
                  "--use-file-for-fake-video-capture=/tmp/claude-0/chart/face.y4m","--autoplay-policy=no-user-gesture-required"])
        # ---------- A
        pg, errs = await fresh(b)
        await pg.click("text=Turn camera on")
        try:
            await pg.wait_for_function("window.__sign2speech.faceInfo().anchor !== null", timeout=150000)
            fi = await pg.evaluate("window.__sign2speech.faceInfo()")
            check("A: real MediaPipe face mesh gives a face anchor from the camera", fi["on"] and fi["anchor"]["w"] > 0.05, fi)
            check("A: status shows the face was found", "ound" in (await pg.inner_text("[data-testid=face-feature-status]")), await pg.inner_text("[data-testid=face-feature-status]"))
        except Exception as e:
            check("A: real MediaPipe face mesh gives a face anchor from the camera", False, str(e)[:100])
        await pg.click("text=Turn camera off"); await pg.close()
        # ---------- B
        A = LM["L:A"]
        for on in (True, False):
            pg, errs = await fresh(b)
            if not on: await pg.click("[data-testid=face-feature]")
            fnear, ffar = anchor(A[0], 0.3), anchor(A[0], 3.0)
            for label, fa in (("a-near", fnear), ("a-far", ffar)):
                await pg.fill("[data-testid=teach-input]", label); await pg.evaluate(FEED, [A[:3], fa, True])
            await pg.fill("[data-testid=teach-input]", "")
            r1 = await pg.evaluate(TIMED, [A[3], 0, fnear]); t1 = await pg.evaluate("window.__sign2speech.tokens()")
            r2 = await pg.evaluate(TIMED, [A[4], 0, ffar]); t2 = await pg.evaluate("window.__sign2speech.tokens()")
            if on:
                check("B: face feature ON: same sign near the face -> 'a-near', far from it -> 'a-far'", t2 == ["a-near", "a-far"] or t2[-2:] == ["a-near", "a-far"], t2)
            else:
                check("B: face feature OFF: the two are not reliably told apart (feature really matters)", t2 != ["a-near", "a-far"], t2)
            await pg.close()
        # ---------- C / D
        pg, errs = await fresh(b)
        for label, sign in (("your", "L:A"), ("name", "L:B"), ("what", "L:L")):
            await pg.fill("[data-testid=teach-input]", label); await pg.evaluate(FEED, [LM[sign][:3], None, True])
        await pg.fill("[data-testid=teach-input]", "")
        res = {}
        for fast in (False, True):
            if fast != await pg.is_checked("[data-testid=fast-accept]"): await pg.click("[data-testid=fast-accept]")
            out = []
            for sign in ("L:A", "L:B", "L:L"):
                out.append(await pg.evaluate(TIMED, [LM[sign][3], 60, None]))
            res[fast] = out; print("  fast" if fast else "  normal", out)
        on, off = res[True], res[False]
        check("C: fast accept: every word is given once (no repeats while the pose is held)", all(o["total"] == 1 and o["during"] == 1 for o in on), on)
        check("C: fast accept gives the word before the sign has even ended (at least one sign)", any(o["at"] is not None and o["at"] < o["frames"] for o in on), on)
        check("C: fast accept never later than the normal wait", all((o["at"] or 9999) <= (f["at"] or 9999) for o, f in zip(on, off)), (on, off))
        check("C: normal mode still works (words given once)", all(o["total"] == 1 for o in off), off)
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        check("C: words are the right ones in both modes", toks == ["your", "name", "what"] * 2, toks)
        # D: with confidence demanded above what is achievable the early path stays quiet; the normal path still delivers
        await pg.click("[data-testid=fast-accept]") if not await pg.is_checked("[data-testid=fast-accept]") else None
        await pg.select_option("[data-testid=fast-conf]", "0.9")
        # a sign unknown to the recogniser (label never taught): nothing at all may be given early
        r = await pg.evaluate(TIMED, [LM["L:W"][0], 60, None])
        check("D: an untaught sign is never given early", r["during"] == 0, r)
        check("no page errors", not errs, errs[:2])
        await b.close()
    print("FAILED" if FAIL else "ALL PASSED"); sys.exit(1 if FAIL else 0)
asyncio.run(main())
