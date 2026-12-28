"""MediaPipe Hands on still photos. usage: extract_photos.py OUT.json dir1 [dir2...]  (dirs under /home/claude/work/extract/yath/...)"""
import asyncio, json, sys, glob, os
from playwright.async_api import async_playwright
out = sys.argv[1]; dirs = sys.argv[2:]
async def main():
    res = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1194/chrome-linux/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(); await pg.goto("http://127.0.0.1:8124/extract.html")
        await pg.wait_for_function("window.ready === true", timeout=180000)
        for d in dirs:
            for f in sorted(glob.glob(f"/home/claude/work/extract/yath/{d}/?.jpg")):
                url = "http://127.0.0.1:8124/yath/" + d + "/" + os.path.basename(f)
                res[f"{d}/{os.path.basename(f)[0]}"] = await pg.evaluate("(u) => run(u)", url)
                print(d, os.path.basename(f), len(res[f"{d}/{os.path.basename(f)[0]}"]), flush=True)
        await b.close()
    json.dump(res, open(out, "w"))
asyncio.run(main())
