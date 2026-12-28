"""v23 UI e2e: navigation has no Conversation/About, removed routes show Not found, Settings has all sections incl. About,
layout fills the laptop screen, no horizontal overflow, camera/avatar large. Usage: e2e_v23_ui.py URL outdir"""
import asyncio, sys
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1]; OUT = Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True); FAIL = []
def check(n, ok, d=""):
    print(("PASS " if ok else "FAIL ") + n + ("" if ok else f"  [{d}]")); (not ok) and FAIL.append(n)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        for (w, h) in [(1366, 768), (1536, 864), (1920, 1080), (820, 1000)]:
            pg = await (await b.new_context(viewport={"width": w, "height": h})).new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(URL + "/"); await pg.wait_for_timeout(1200)
            nav = await pg.inner_text("nav")
            check(f"{w}: nav has no Conversation/About", "Conversation" not in nav and "About" not in nav, nav)
            for path in ["/conversation", "/about"]:
                await pg.goto(URL + path); await pg.wait_for_timeout(600)
                check(f"{w}: {path} is gone", await pg.locator("[data-testid=not-found]").count() == 1)
            await pg.goto(URL + "/settings"); await pg.wait_for_timeout(800)
            for k in ["general", "language", "access", "appearance", "about"]:
                await pg.click(f"[data-testid=set-tab-{k}]"); await pg.wait_for_timeout(150)
            check(f"{w}: About lives in Settings", await pg.locator("[data-testid=about-section]").count() == 1 and await pg.locator("[data-testid=offline-panel]").count() == 1)
            await pg.click("[data-testid=set-tab-general]"); check(f"{w}: API base field kept", await pg.locator("[data-testid=api-base]").count() == 1)
            for path in ["/speech-to-isl", "/isl-to-speech", "/settings", "/history", "/"]:
                await pg.goto(URL + path); await pg.wait_for_timeout(1500)
                ov = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
                check(f"{w}: {path} no horizontal overflow", ov <= 0, ov)
            await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_timeout(3000)
            st = await pg.locator("[data-testid=avatar-stage]").bounding_box()
            check(f"{w}: avatar stage large", st["width"] >= (w * 0.45 if w > 980 else w * 0.8) and st["height"] >= 380, st)
            await pg.screenshot(path=str(OUT / f"speech_{w}.png"))
            await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_timeout(1500)
            await pg.click("text=Turn camera on"); await pg.wait_for_timeout(4000)
            cw = await pg.locator("[data-testid=cam-wrap]").bounding_box(); vid = await pg.locator("[data-testid=cam]").bounding_box()
            check(f"{w}: camera panel large", cw["width"] >= (w * 0.5 if w > 980 else w * 0.8) and cw["height"] >= 380, cw)
            check(f"{w}: video fills its parent", abs(vid["width"] - cw["width"]) < 2 and abs(vid["height"] - cw["height"]) < 2, (vid, cw))
            fit = await pg.evaluate("[getComputedStyle(document.querySelector('[data-testid=cam]')).objectFit,getComputedStyle(document.querySelector('.cam-overlay')).objectFit]")
            check(f"{w}: video + overlay use object-fit contain", fit == ["contain", "contain"], fit)
            await pg.screenshot(path=str(OUT / f"sign_{w}.png"))
            check(f"{w}: no page errors", not errs, errs[:2])
        await b.close()
    print("FAILED" if FAIL else "ALL PASSED"); sys.exit(1 if FAIL else 0)
asyncio.run(main())
