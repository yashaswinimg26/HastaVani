#!/usr/bin/env python3
"""Stage 27: live status line, tracker speed readout, idle throttling, fast (lite) model, camera-interruption message.
usage: python e2e_stage27.py [url] [video_with_a_hand.y4m]     (measured frames/second are for THIS machine's CPU, headless Chromium)"""
import asyncio, json, re, sys
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
VID = sys.argv[2] if len(sys.argv) > 2 else None
R, M = {}, {}
def check(n, ok, d=""):
    R[n] = "PASS" if ok else f"FAIL {d}"; print(R[n][:4], n, d if not ok else "")

async def session(p, video, fast):
    args = ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
    if video: args.append(f"--use-file-for-fake-video-capture={video}")
    b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=args)
    ctx = await b.new_context(viewport={"width": 1000, "height": 1400}, permissions=["camera"]); pg = await ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_selector("[data-testid=fast-model]", timeout=60000)
    if fast: await pg.check("[data-testid=fast-model]")
    await pg.click("text=Turn camera on")
    await pg.wait_for_selector("[data-testid=live-fps]", timeout=90000); await pg.wait_for_timeout(12000)
    txt = await pg.inner_text("[data-testid=live-fps]")
    return b, pg, txt, errs

async def main():
    async with async_playwright() as p:
        b, pg, txt, errs = await session(p, VID, False)
        m = re.search(r"(\d+) fps · (\d+) ms", txt); M["full_model_hand_in_view"] = txt
        check("live status line is shown with state text", await pg.is_visible("[data-testid=live-state]"))
        check("fps and ms per frame are shown", bool(m), txt)
        # camera interruption
        await pg.evaluate("() => { const v = document.querySelector('video'); v.srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended')); }")
        await pg.wait_for_timeout(600)
        check("an ended camera shows a clear message", "ountdown" not in (await pg.inner_text("[data-testid=live-state]")) and "Camera stopped" in (await pg.inner_text("[data-testid=live-state]")), await pg.inner_text("[data-testid=live-state]"))
        check("no page errors (full model)", not errs, errs[:2]); await b.close()
        b, pg, txt, errs = await session(p, VID, True); M["fast_model_hand_in_view"] = txt
        check("fast (lite) hand model runs and reports speed", "fps" in txt, txt)
        check("no page errors (fast model)", not errs, errs[:2]); await b.close()
        b, pg, txt, errs = await session(p, None, False); M["no_hand_in_view"] = txt
        check("with no hand in view the tracker goes idle (throttled)", "idle" in txt, txt); await b.close()
    print(json.dumps(M, indent=1)); json.dump({"checks": R, "measured": M}, open("e2e_out_stage27.json", "w"), indent=1)
asyncio.run(main())
