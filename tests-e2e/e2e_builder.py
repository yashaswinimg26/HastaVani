"""E2E for the letters/digits builder page with a small made-up dataset (photos from the earlier repo, each rotated/scaled/brightened a bit,
one sub-folder per letter, like the Kaggle dataset). Checks the page builds a file, reports held-out accuracy, calibrates the threshold and keeps <= N per class.
usage: python e2e_builder.py PHOTO_DIR   (PHOTO_DIR has A.jpg, B.jpg ...)   -> NOT a measure of real accuracy"""
import asyncio, json, sys, shutil, random
from pathlib import Path
from PIL import Image, ImageEnhance
from playwright.async_api import async_playwright
src = Path(sys.argv[1]); URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:5173"
work = Path("e2e_out/fake_dataset"); shutil.rmtree(work, ignore_errors=True)
rnd = random.Random(3); letters = "ABCDEFGH"
for L in letters:
    (work / L).mkdir(parents=True)
    im = Image.open(src / f"{L}.jpg").convert("RGB")
    for i in range(8):
        v = im.rotate(rnd.uniform(-8, 8), expand=False, fillcolor=(255, 255, 255))
        s = rnd.uniform(0.9, 1.0); w, h = v.size; v = v.crop((int(w * (1 - s) / 2), int(h * (1 - s) / 2), int(w * (1 + s) / 2), int(h * (1 + s) / 2)))
        v = ImageEnhance.Brightness(v).enhance(rnd.uniform(0.85, 1.15)); v.save(work / L / f"{i}.jpg")
R = {}
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/build-letters.html")
        await pg.set_input_files("#folder", str(work))
        await pg.fill("#keep", "5")
        await pg.click("#go")
        await pg.wait_for_function("document.querySelector('#result').textContent.length > 20", timeout=900000)
        res = await pg.inner_text("#result"); log = await pg.inner_text("#log")
        check("page reports held-out accuracy", "held-out" in res and "%" in res, res[:200])
        check("threshold measured and saved", "threshold" in res, res[:200])
        async with pg.expect_download() as d:
            await pg.click("#dl")
        f = await (await d.value).path(); j = json.load(open(f))
        per = {}
        for r in j["refs"]: per[r["letter"]] = per.get(r["letter"], 0) + 1
        check("file has a calibration", j.get("calibration") and j["calibration"]["maxDistance"] > 0, j.get("calibration"))
        check("at most 5 examples kept per class", per and max(per.values()) <= 5, per)
        check("no page errors", not errs, errs[:3])
        print(log[-300:]); print(res[:300])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
