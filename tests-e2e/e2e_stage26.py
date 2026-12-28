#!/usr/bin/env python3
"""Stage 26: hand + face tracking overlay on the ISL->speech camera (smoke test, not an accuracy test).
Uses a fake camera that plays a still picture (default: the avatar render; pass a face photo y4m as argv[2]).
usage: python e2e_stage26.py [url] [video.y4m]"""
import asyncio, json, sys
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
VID = sys.argv[2] if len(sys.argv) > 2 else None
R = {}
def check(n, ok, d=""):
    R[n] = "PASS" if ok else f"FAIL {d}"; print(R[n][:4], n, d if not ok else "")
async def main():
    async with async_playwright() as p:
        args = ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
        if VID: args.append(f"--use-file-for-fake-video-capture={VID}")
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=args)
        ctx = await b.new_context(viewport={"width": 1000, "height": 1500}, permissions=["camera"])
        pg = await ctx.new_page(); errs = []; reqs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("requestfinished", lambda r: reqs.append(r.url))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_selector("[data-testid=overlay-toggle]", timeout=60000)
        check("overlay controls exist, on by default", await pg.is_checked("[data-testid=overlay-toggle]"))
        await pg.click("text=Turn camera on"); await pg.wait_for_timeout(25000)
        check("face-mesh model files were loaded from /mediapipe/face_mesh (local, no CDN)", any("/mediapipe/face_mesh/" in u for u in reqs) and not any("cdn" in u for u in reqs), [u for u in reqs if "mediapipe" in u][:5])
        st = await pg.inner_text("[data-testid=face-status]"); print("face status:", st)
        px = await pg.evaluate("""() => { const c = document.querySelector('canvas.cam-overlay'); const g = c.getContext('2d'); const d = g.getImageData(0,0,c.width,c.height).data; let n = 0, red = 0, yel = 0, green = 0;
          for (let i = 0; i < d.length; i += 4) { if (d[i+3] > 0) { n++; if (d[i] > 200 && d[i+1] < 60) red++; if (d[i] > 200 && d[i+1] > 180 && d[i+2] < 80) yel++; if (d[i+1] > 200 && d[i] < 80) green++; } } return { n, red, yel, green, w: c.width, h: c.height }; }""")
        print("overlay pixels:", px)
        await pg.click("[data-testid=overlay-toggle]"); await pg.wait_for_timeout(1500)
        off = await pg.evaluate("""() => { const c = document.querySelector('canvas.cam-overlay'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; let yel = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 0 && d[i] > 200 && d[i+1] > 180 && d[i+2] < 80) yel++; return yel; }""")
        check("turning the overlay off removes the face mesh drawing", off == 0, off)
        check("numbers toggle is disabled while overlay is off", await pg.is_disabled("[data-testid=numbers-toggle]"))
        await pg.click("[data-testid=overlay-toggle]"); await pg.click("text=Turn camera off")
        check("no page errors", not errs, errs[:3])
        await b.close()
    json.dump(R, open("e2e_out_stage26.json", "w"), indent=1)
asyncio.run(main())
