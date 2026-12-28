"""Long recording: the per-request limit is shrunk to 5 s (via a mocked /api/health) and the fake
microphone records ~11 s, so the page must cut >=2 segments, send each, and join the text.
Then one segment is made to fail: the text recognised so far must be kept. Integration test only."""
import asyncio, sys, json
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader",
                  "--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"])
        ctx = await b.new_context(permissions=["microphone"]); pg = await ctx.new_page()
        calls = []; fail = {"on": False}
        async def health(route):
            r = await route.fetch(); j = await r.json(); j["max_seconds"] = 5
            await route.fulfill(response=r, json=j)
        await pg.route("**/api/health", health)
        async def tr(route):
            calls.append(1)
            if fail["on"] and len(calls) % 2 == 0:
                return await route.fulfill(status=502, json={"detail": "Could not reach Sarvam API: simulated"})
            await route.continue_()
        await pg.route("**/api/transcribe", tr)
        res = []
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_selector(".pill.good", timeout=30000)
        await pg.click("button.mic"); await pg.wait_for_timeout(11000); await pg.click("button.mic")
        await pg.wait_for_selector(".chips .chip", timeout=60000)
        txt = await pg.input_value("[data-testid=text-input]")
        one = "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?"
        res.append(("segments sent >= 3", len(calls) >= 3, len(calls)))
        res.append(("text joined from every segment", txt.count(one) == len(calls), txt.count(one)))
        # failure case
        await pg.click("text=Clear"); calls.clear(); fail["on"] = True
        await pg.click("button.mic"); await pg.wait_for_timeout(8000); await pg.click("button.mic")
        await pg.wait_for_selector(".error[role=alert]", timeout=60000)
        txt2 = await pg.input_value("[data-testid=text-input]")
        err = await pg.inner_text(".error[role=alert]")
        res.append(("partial text kept after a failed segment", one in txt2, txt2))
        res.append(("error mentions kept text", "simulated" in err, err))
        for n, ok, d in res: print(("PASS" if ok else "FAIL"), n, d)
        await b.close(); sys.exit(0 if all(r[1] for r in res) else 1)
asyncio.run(main())
