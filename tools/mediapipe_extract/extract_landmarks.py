"""Run the real MediaPipe Hands (same files the web app uses) on rendered frames. usage: extract_landmarks.py FRAMES_DIR OUT.json"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright
d = Path(sys.argv[1]); idx = json.load(open(d / "index.json"))
async def main():
    res = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1194/chrome-linux/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(); logs = []
        pg.on("console", lambda m: logs.append(m.text)); pg.on("pageerror", lambda e: logs.append("ERR " + str(e)))
        await pg.goto("http://127.0.0.1:8124/extract.html")
        await pg.wait_for_function("window.ready === true", timeout=180000)
        for sign, reps in idx.items():
            res[sign] = []
            for frames in reps:
                seq = []
                for fn in frames:
                    seq.append(await pg.evaluate("(u) => run(u)", f"http://127.0.0.1:8124/{d.resolve().relative_to('/home/claude/work/extract')}/{fn}"))
                res[sign].append(seq)
                json.dump(res, open(sys.argv[2], 'w')); print(sign, len(res[sign]), flush=True)
        await b.close()
    json.dump(res, open(sys.argv[2], "w"))
    for s, reps in res.items():
        print(s, [(sum(1 for f in r if f), len(r)) for r in reps])
    print("\n".join(l for l in logs if "ERR" in l)[:500])
asyncio.run(main())
