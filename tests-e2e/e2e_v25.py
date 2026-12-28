"""v25 e2e: consent gate, privacy tab (export/delete with confirm), legal pages, footer links, FAQ, back to top,
CSP (no violations on camera/avatar pages), no overflow at 390px, no pill buttons, no em dashes in visible text.
Usage: e2e_v25.py URL outdir"""
import asyncio, sys, json
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1]; OUT = Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True); FAIL = []
def check(n, ok, d=""):
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"  [{d}]")); (not ok) and FAIL.append(n)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        ctx = await b.new_context(viewport={"width": 1366, "height": 768}); pg = await ctx.new_page()
        errs, csp = [], []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: (csp.append(m.text) if "Content Security Policy" in m.text or "violates" in m.text else None))
        # 1. consent modal appears on a pipeline page, blocks cloud calls until accepted
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(1500)
        check("consent modal shown first visit", await pg.locator("[data-testid=consent-modal]").count() == 1)
        check("accept disabled until age box ticked", await pg.locator("[data-testid=consent-accept]").is_disabled())
        await pg.keyboard.press("Escape"); await pg.wait_for_timeout(200)
        check("Escape closes (not now)", await pg.locator("[data-testid=consent-modal]").count() == 0)
        calls = []
        pg.on("request", lambda r: calls.append(r.url) if "/api/" in r.url and "health" not in r.url else None)
        await pg.fill("[data-testid=text-input]", "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?")
        await pg.click("[data-testid=convert]"); await pg.wait_for_timeout(800)
        check("no cloud request made without consent", len(calls) == 0, calls)
        check("modal re-opens when a cloud action is tried", await pg.locator("[data-testid=consent-modal]").count() == 1)
        await pg.screenshot(path=str(OUT / "v25_consent.png"))
        await pg.click("[data-testid=consent-adult]"); await pg.click("[data-testid=consent-accept]"); await pg.wait_for_timeout(300)
        check("consent stored", await pg.evaluate("JSON.parse(localStorage.getItem('hastavani-cloud-consent-v1')).granted") is True)
        # 2. settings privacy tab
        await pg.goto(URL + "/settings#privacy"); await pg.wait_for_timeout(800)
        check("privacy tab opens from hash", await pg.locator("[data-testid=privacy-section]").count() == 1)
        check("state says given", "given" in (await pg.inner_text("[data-testid=consent-state]")).lower())
        await pg.click("[data-testid=consent-withdraw]"); await pg.wait_for_timeout(200)
        check("withdraw removes consent", await pg.evaluate("localStorage.getItem('hastavani-cloud-consent-v1')") is None)
        await pg.evaluate("localStorage.setItem('hastavani-history-v2','[]')")
        async with pg.expect_download() as dl: await pg.click("[data-testid=priv-export]")
        d = await dl.value; data = json.load(open(await d.path()))
        check("export is valid json with data", data["format"] == "hastavani-data-export-v1" and "hastavani-history-v2" in data["data"])
        await pg.click("[data-testid=priv-delete]"); await pg.wait_for_timeout(200)
        check("delete asks to confirm", await pg.locator("[data-testid=confirm-modal]").count() == 1)
        await pg.click("[data-testid=confirm-no]"); check("cancel keeps data", await pg.evaluate("localStorage.getItem('hastavani-history-v2')") is not None)
        await pg.click("[data-testid=priv-delete]"); await pg.click("[data-testid=confirm-yes]"); await pg.wait_for_timeout(200)
        left = await pg.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('hastavani-')||k.startsWith('isl-bridge-'))")
        check("delete all clears every key of ours", left == [] or left == ["hastavani-lang-v1"] or left == ["hastavani-prefs-v1"], left)
        # 3. legal pages + footer
        for path, tid in [("/privacy", "legal-privacy"), ("/terms", "legal-terms"), ("/storage", "legal-storage")]:
            await pg.goto(URL + path); await pg.wait_for_timeout(700)
            check(f"{path} renders", await pg.locator(f"[data-testid={tid}]").count() == 1)
            check(f"{path} has a title", "HastaVani" in await pg.title() and "Page not found" not in await pg.title(), await pg.title())
            check(f"{path} has last updated", "Last updated" in await pg.inner_text("article"))
        await pg.goto(URL + "/"); await pg.wait_for_timeout(800)
        hrefs = await pg.eval_on_selector_all("[data-testid=footer-legal] a", "a=>a.map(x=>x.getAttribute('href'))")
        check("footer links to the 3 legal pages", hrefs == ["/privacy", "/terms", "/storage"], hrefs)
        await pg.screenshot(path=str(OUT / "v25_home.png"), full_page=False)
        # 4. FAQ, back to top
        check("FAQ has 4 expandable items", await pg.locator("[data-testid=faq] details").count() == 4)
        await pg.locator("[data-testid=faq] summary").first.click()
        check("FAQ item opens", await pg.locator("[data-testid=faq] details[open]").count() == 1)
        await pg.evaluate("window.scrollTo(0, 2000)"); await pg.wait_for_timeout(300)
        check("back to top appears after scrolling", await pg.locator("[data-testid=to-top]").count() == 1)
        await pg.click("[data-testid=to-top]"); await pg.wait_for_timeout(1500)
        check("back to top scrolls up", await pg.evaluate("scrollY") == 0)
        # 5. design rules on visible text
        for path in ["/", "/speech-to-isl", "/isl-to-speech", "/settings", "/privacy", "/terms", "/storage", "/nope"]:
            await pg.goto(URL + path); await pg.wait_for_timeout(1500)
            if await pg.locator("[data-testid=consent-modal]").count(): await pg.keyboard.press("Escape")
            txt = await pg.evaluate("document.body.innerText")
            check(f"{path}: no em dash or tick glyphs", not any(c in txt for c in "—✓✔"), [c for c in "—✓✔" if c in txt])
            r = await pg.evaluate("[...document.querySelectorAll('button,.btn,a.btn')].filter(e=>parseFloat(getComputedStyle(e).borderRadius)>=e.getBoundingClientRect().height/2 && e.getBoundingClientRect().height>0).length")
            check(f"{path}: no pill-shaped buttons", r == 0, r)
        await pg.goto(URL + "/nope"); await pg.wait_for_timeout(500)
        check("404 page + noindex", await pg.locator("[data-testid=not-found]").count() == 1 and await pg.locator('meta[name=robots][content=noindex]').count() == 1)
        # 6. mobile
        m = await b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True); mp = await m.new_page()
        for path in ["/", "/speech-to-isl", "/isl-to-speech", "/settings", "/history", "/privacy", "/terms", "/storage", "/nope"]:
            await mp.goto(URL + path); await mp.wait_for_timeout(1300)
            ov = await mp.evaluate("document.documentElement.scrollWidth - innerWidth")
            check(f"390px {path}: no horizontal overflow", ov <= 0, ov)
        await mp.goto(URL + "/"); await mp.wait_for_timeout(500)
        await mp.click(".menu-btn"); await mp.wait_for_timeout(200)
        check("mobile menu opens with links", await mp.locator(".nav-links.open a").count() >= 4)
        await mp.screenshot(path=str(OUT / "v25_mobile_menu.png"))
        # 7. CSP: camera page loads avatar + tracker with no violation
        await ctx.grant_permissions(["camera", "microphone"])
        await pg.evaluate("localStorage.setItem('hastavani-cloud-consent-v1', JSON.stringify({granted:true,version:1,at:'x'}))")
        for path in ["/speech-to-isl", "/isl-to-speech"]:
            await pg.goto(URL + path); await pg.wait_for_timeout(7000)
        check("no CSP violations", not csp, csp[:3])
        check("no page errors", not errs, errs[:3])
        await b.close()
    print("\nFAILED:" if FAIL else "\nALL PASSED", FAIL or "")
    sys.exit(1 if FAIL else 0)
asyncio.run(main())
