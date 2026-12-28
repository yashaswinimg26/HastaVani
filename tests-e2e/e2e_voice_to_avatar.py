"""End-to-end: fake microphone -> backend -> (mock) Sarvam STT + translate -> ISL -> avatar plays signs.
Run (servers must be up, see README):  python e2e_voice_to_avatar.py [http://127.0.0.1:5173] [out_dir]"""
import asyncio, sys, json
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else "e2e_out"); OUT.mkdir(exist_ok=True, parents=True)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist",
                  "--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"])
        ctx = await b.new_context(viewport={"width": 1000, "height": 1500}, permissions=["microphone"])
        pg = await ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        await pg.goto(URL + "/speech-to-isl")
        await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready", timeout=60000)
        await pg.wait_for_selector(".pill.good", timeout=30000)
        await pg.click("button.mic"); await pg.wait_for_timeout(2500); await pg.click("button.mic")
        await pg.wait_for_selector(".chips .chip", timeout=30000)
        await pg.wait_for_function("window.__islAvatar.started.length > 0", timeout=30000)
        await pg.wait_for_timeout(1500)
        r0 = await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightArm'))")
        await pg.screenshot(path=str(OUT / "signing_midway.png"), full_page=True)
        await pg.wait_for_function("window.__islAvatar.idle === true && window.__islAvatar.finished > 0", timeout=240000)
        st = await pg.evaluate("({started: window.__islAvatar.started, finished: window.__islAvatar.finished})")
        chips = await pg.eval_on_selector_all(".avatar-card .chip", "els => els.map(e => e.textContent + ' | ' + e.className)")
        await pg.screenshot(path=str(OUT / "done.png"), full_page=True)
        print(json.dumps({"kannada": await pg.inner_text(".transcript"), "chips": chips, "started": st["started"], "finished": st["finished"], "page_errors": errs}, ensure_ascii=False, indent=1))
        await b.close()
asyncio.run(main())
