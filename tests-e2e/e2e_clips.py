"""E2E: recorded sign clips (retargeted SilentTalk data) in the real app.
Needs frontend/public/signs/clips/ (made by tools/retarget/retarget.py).  Servers up as in the README.
python e2e_clips.py [url]"""
import asyncio, sys, json
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
R = {}
def check(name, ok, extra=""):
    R[name] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + name, extra if not ok else "")
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1500}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready", timeout=60000)
        idx = await pg.evaluate("fetch('/signs/clips/index.json').then(r => r.ok ? r.json() : null)")
        check("clip index is served", bool(idx) and idx["count"] > 100, idx and idx.get("count"))
        await pg.fill("[data-testid=text-input]", "Where is the doctor?"); await pg.click("[data-testid=convert]")
        await pg.wait_for_selector(".avatar-card .chip", timeout=30000)
        await pg.wait_for_function("window.__islAvatar.idle === true || window.__islAvatar.started.length > 0", timeout=60000)
        chips = await pg.eval_on_selector_all(".avatar-card .chip", "e => e.map(x => [x.textContent, x.className])")
        print("chips:", chips)
        doc = [c for c in chips if "DOCTOR" in c[0].upper()]
        check("DOCTOR is a sign chip (recorded motion), not fingerspelled", bool(doc) and "play-sign" in doc[0][1], chips)
        await pg.wait_for_function("window.__islAvatar.idle", timeout=120000)
        await pg.locator(".avatar-card .chip.play-sign", has_text="DOCTOR").first.click()
        await pg.wait_for_function("window.__islAvatar.started.length > 0", timeout=20000)
        st = await pg.evaluate("window.__islAvatar.started"); check("clicking DOCTOR plays it", st and "DOCTOR" in st[0].upper(), st)
        await pg.wait_for_timeout(1500)
        moved = await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightHand'))")
        check("the avatar's hand moved while the clip played", moved and moved != json.dumps({"x": 0, "y": 0, "z": 0}), moved)
        await pg.click("button:has-text('Pause')"); a = await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightArm'))")
        await pg.wait_for_timeout(1000); b2 = await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightArm'))")
        check("Pause freezes a clip", a == b2)
        await pg.click("button:has-text('Resume')")
        await pg.wait_for_function("window.__islAvatar.idle === true", timeout=120000)
        z = json.loads(await pg.evaluate("JSON.stringify(window.__islAvatar.bone('mixamorigRightHandIndex1'))"))
        check("the finger is back at neutral afterwards", abs(z["z"]) < 0.05 and abs(z["x"]) < 0.05, z)
        # a clip file that fails to load -> fingerspelling, not silence
        await pg.route("**/signs/clips/money.json", lambda r: r.fulfill(status=500))
        await pg.fill("[data-testid=text-input]", "money"); await pg.click("[data-testid=convert]")
        await pg.wait_for_function("window.__islAvatar.idle === true", timeout=120000)
        await pg.locator(".avatar-card .chip.play-sign", has_text="MONEY").first.click()
        await pg.wait_for_selector("[data-testid=notice]", timeout=10000)
        n = await pg.inner_text("[data-testid=notice]"); check("a clip that cannot load is fingerspelled and says so", "fingerspelled" in n, n)
        check("no page errors", not [e for e in errs if "favicon" not in e], errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
