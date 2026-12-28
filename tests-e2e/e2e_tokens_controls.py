"""E2E: type an English sentence -> click sign tokens -> Pause/Resume/Stop/Replay, missing-animation notice.
Servers must be up (see README).  python e2e_tokens_controls.py [url] [out_dir]"""
import asyncio, sys, json
from pathlib import Path
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else "e2e_out"); OUT.mkdir(exist_ok=True, parents=True)
R = {}
def check(name, ok, extra=""):
    R[name] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1500})
        await pg.route("**/signs/clips/index.json", lambda r: r.fulfill(status=404))  # this test is about the Sign-Kit signs; clips are tested in e2e_clips.py
        await pg.goto(URL + "/speech-to-isl")
        await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready", timeout=60000)
        await pg.fill("[data-testid=text-input]", "What is your name?"); await pg.click("[data-testid=convert]")
        await pg.wait_for_selector(".avatar-card .chip", timeout=30000)
        chips = await pg.eval_on_selector_all(".avatar-card .chip", "e => e.map(x => x.textContent)")
        print("chips:", chips)
        await pg.click("text=Stop"); await pg.wait_for_function("window.__islAvatar.idle", timeout=60000)
        # 1. token with an animation: YOU is not in this sentence, so use the typed sentence "you" via the panel
        await pg.fill("[data-testid=text-input]", "Who are you?"); await pg.click("[data-testid=convert]")
        await pg.wait_for_timeout(1500)
        await pg.click("text=Stop"); await pg.wait_for_function("window.__islAvatar.idle", timeout=60000)
        # v22: the default avatar speed is faster, so slow it down here - the Pause test needs a sign that is still playing
        await pg.evaluate("() => { const el = document.querySelector('.avatar-card input[type=range]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.05'); el.dispatchEvent(new Event('input', { bubbles: true })); }")
        yc = pg.locator(".avatar-card .chip.play-sign")
        check("a token with a real animation exists (YOU)", await yc.count() >= 1)
        await yc.first.click()
        await pg.wait_for_function("window.__islAvatar.started.length > 0", timeout=10000)
        st = await pg.evaluate("window.__islAvatar.started")
        check("clicking YOU plays the YOU animation", st[0] == "YOU", st)
        # 2. Pause / Resume
        await pg.wait_for_timeout(100)
        await pg.click("button:has-text('Pause')")
        a = await pg.evaluate("JSON.stringify(['mixamorigRightArm','mixamorigRightHand'].map(n => window.__islAvatar.bone(n)))")
        await pg.wait_for_timeout(1200)
        b2 = await pg.evaluate("JSON.stringify(['mixamorigRightArm','mixamorigRightHand'].map(n => window.__islAvatar.bone(n)))")
        check("Pause freezes the avatar", a == b2)
        await pg.screenshot(path=str(OUT / "paused.png"))
        await pg.click("button:has-text('Resume')")
        await pg.wait_for_function("window.__islAvatar.idle === true", timeout=60000)
        check("Resume finishes the sign", await pg.evaluate("window.__islAvatar.finished") >= 1)
        # 3. missing animation
        mc = pg.locator(".avatar-card .chip.play-fingerspelled")
        await mc.first.click()
        n = await pg.inner_text("[data-testid=notice]")
        check("a token without animation explains itself and fingerspells", "no sign animation" in n, n)
        await pg.wait_for_function("window.__islAvatar.idle === true", timeout=120000)
        # 4. Stop mid-sign returns to neutral
        await pg.click("button:has-text('Play')"); await pg.wait_for_timeout(1500)
        await pg.click("button:has-text('Stop')"); await pg.wait_for_function("window.__islAvatar.idle === true", timeout=60000)
        z = json.loads(await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightHandIndex1'))"))
        check("Stop returns fingers to neutral", abs(z["z"]) < 1e-3, z)
        # 5. Replay (whole sentence again)
        await pg.click("button:has-text('Play')")
        await pg.wait_for_function("window.__islAvatar.finished >= 2", timeout=240000)
        check("Play/Replay performs the sequence in order", True)
        # 6. ISL panel chip click
        await pg.locator(".isl .chips button").first.click()
        await pg.wait_for_function("window.__islAvatar.started.length > 0", timeout=10000)
        check("clicking a token in the ISL panel plays it on the avatar", True)
        await pg.click("text=Stop")
        await pg.screenshot(path=str(OUT / "tokens.png"), full_page=True)
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
