"""Accessibility audit with axe-core (WCAG 2.1 A/AA rules incl. colour contrast) on every page. Usage: e2e_axe.py URL axe.min.js"""
import asyncio, sys, json
from playwright.async_api import async_playwright
URL, AXE = sys.argv[1], open(sys.argv[2]).read(); bad = 0
async def main():
    global bad
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=["--no-sandbox","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader"])
        ctx = await b.new_context(viewport={"width": 1366, "height": 768}, bypass_csp=True)
        await ctx.add_init_script("localStorage.setItem('hastavani-cloud-consent-v1','{\"granted\":true,\"version\":1}')")
        pg = await ctx.new_page()
        for path in ["/", "/speech-to-isl", "/isl-to-speech", "/history", "/settings", "/settings#privacy", "/privacy", "/terms", "/storage", "/nope"]:
            await pg.goto(URL + path); await pg.wait_for_timeout(2500)
            await pg.evaluate(AXE)
            r = await pg.evaluate("axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})")
            v = r["violations"]; bad += len(v)
            print(f"{path}: {len(v)} violations", [(x['id'], x['impact'], len(x['nodes'])) for x in v])
            for x in v[:6]:
                for n in x["nodes"][:2]: print("    ", x["id"], n["target"], (n.get("failureSummary") or "")[:160].replace("\n", " "))
        await b.close()
asyncio.run(main()); sys.exit(1 if bad else 0)
