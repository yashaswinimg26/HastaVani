"""Link crawl: every internal link on every page must open a real page (not the 404 page); external links are listed. Usage: e2e_links.py URL"""
import asyncio, sys
from playwright.async_api import async_playwright
URL = sys.argv[1]; bad = []
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args=["--no-sandbox"])
        ctx = await b.new_context(bypass_csp=True); await ctx.add_init_script("localStorage.setItem('hastavani-cloud-consent-v1','{\"granted\":true,\"version\":1}')")
        pg = await ctx.new_page(); seen = {}; ext = set()
        for path in ["/", "/speech-to-isl", "/isl-to-speech", "/history", "/settings", "/privacy", "/terms", "/storage"]:
            await pg.goto(URL + path); await pg.wait_for_timeout(900)
            for h in await pg.eval_on_selector_all("a[href]", "a=>a.map(x=>x.getAttribute('href'))"):
                (seen.setdefault(h, path) if h.startswith(("/", "#")) else ext.add(h))
        for h, src in sorted(seen.items()):
            await pg.goto(URL + h.split("#")[0] if h.startswith("/") else URL + src); await pg.wait_for_timeout(500)
            nf = await pg.locator("[data-testid=not-found]").count()
            print(("BROKEN " if nf else "ok     ") + h + f"  (found on {src})"); nf and bad.append(h)
        print("external/other links:", sorted(ext) or "none")
        await b.close()
asyncio.run(main()); sys.exit(1 if bad else 0)
