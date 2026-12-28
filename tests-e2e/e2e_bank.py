"""E2E: built-in sign bank + 'did you mean' suggestions on the ISL -> speech page.
usage: python e2e_bank.py fixtures/avatar_landmarks.json [url]      (frontend + backend running, see README)
Signs: REAL MediaPipe landmarks of the avatar signing letters (stand-in for a person). Bank = A, B, L (3 reps each);
W is never in the bank. Checks: bank loads, a bank sign is recognised with NOTHING taught, an unknown sign gives suggestions,
tapping one adds the word and learns the example."""
import asyncio, json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import npz_to_bank as nb
from playwright.async_api import async_playwright

LM = json.load(open(sys.argv[1])); URL = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:5173"
R = {}
def check(name, ok, extra=""):
    R[name] = ok; print(("PASS " if ok else "FAIL ") + name, "" if ok else extra)

def raw(frame):
    v = np.zeros(126, np.float32)
    for h in frame:
        s = 0 if h["label"] == "Left" else 1
        v[s * 63:(s + 1) * 63] = np.array([[p["x"], p["y"], p["z"]] for p in h["landmarks"]], np.float32).reshape(-1)
    return v
def pad(rep, n=30):
    idx = np.linspace(0, len(rep) - 1, n).round().astype(int); return np.stack([raw(rep[i]) for i in idx])

signs = {k: v for k, v in LM.items() if k != "L:W"}
X, y, labels = [], [], list(signs)
for i, (k, reps) in enumerate(signs.items()):
    for rep in reps[:3]: X.append(pad(rep)); y.append(i)
tmp = Path("e2e_out"); tmp.mkdir(exist_ok=True)
np.savez_compressed(tmp / "bank.npz", X=np.stack(X), y=np.array(y), labels=np.array(labels), src=np.array(["x"] * len(X)))
import subprocess
subprocess.run([sys.executable, str(Path(nb.__file__)), str(tmp / "bank.npz"), "--out", str(tmp / "bank.json")], check=True)
BANK = (tmp / "bank.json").read_text()

FEED = """async (reps) => { let t = Math.max(window.__t || 0, performance.now()) + 1000;
  for (const rep of reps) { for (const fr of rep) window.__sign2speech.feed(fr, (t += 33)); for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); }
  window.__t = t; }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"])
        pg = await (await b.new_context(viewport={"width": 1000, "height": 1500})).new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.route("**/recogniser/bank.json", lambda r: r.fulfill(status=200, content_type="application/json", body=BANK))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.wait_for_selector("[data-testid=bank-info]", timeout=20000)
        check("bank loads and is announced", f"{len(labels)}" in await pg.inner_text("[data-testid=bank-info]"))
        check("bank signs are not listed as the user's taught signs", await pg.evaluate("window.__sign2speech.labels().length") == 0)
        await pg.evaluate(FEED, [LM["L:B"][3]])                      # a held-out rep of B, nothing taught by the user
        await pg.wait_for_function("window.__sign2speech.tokens().length >= 1", timeout=10000)
        check("a bank sign is recognised with nothing taught", await pg.evaluate("window.__sign2speech.tokens()[0]") == "l:b",
              await pg.evaluate("window.__sign2speech.tokens()"))
        await pg.evaluate("document.querySelector('[data-testid=pause-slider]') && 0")
        await pg.uncheck("[data-testid=spell-unknown]")             # keep the page in word mode for the suggestion test
        await pg.wait_for_timeout(2500)                              # pause after the last word
        n0 = await pg.evaluate("window.__sign2speech.tokens().length")
        await pg.evaluate(FEED, [LM["L:W"][0]])                      # W is not in the bank
        await pg.wait_for_timeout(500)
        shown = await pg.query_selector("[data-testid=suggestions]")
        accepted = await pg.evaluate("window.__sign2speech.tokens().length") > n0
        check("an unknown sign is not forced into a word and shows suggestions", shown is not None and not accepted,
              f"suggestions={shown is not None} accepted={accepted}")
        if shown:
            btn = (await pg.query_selector_all("[data-testid=suggestions] button"))[0]
            word = (await btn.inner_text()).split(" ·")[0]
            await btn.click(); await pg.wait_for_timeout(300)
            check("tapping a suggestion adds that word", await pg.evaluate("window.__sign2speech.tokens().slice(-1)[0]") == word)
            check("...and learns the sign as the user's own example", word in await pg.evaluate("window.__sign2speech.labels()"))
        check("no page errors", not errs, errs)
        await pg.screenshot(path=str(tmp / "bank.png")); await b.close()
asyncio.run(main())
sys.exit(0 if all(R.values()) else 1)
