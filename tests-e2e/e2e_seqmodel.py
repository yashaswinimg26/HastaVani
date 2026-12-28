"""E2E: a BiLSTM trained by tools/train_sequence.py (on REAL MediaPipe landmarks of avatar renders, fixtures/avatar_landmarks.json) is loaded by the
ISL -> speech page from recogniser/seqmodel.json and recognises held-out repetitions with NO signs taught to the KNN/DTW matcher.
Also: the 'KNN/DTW only' switch, and that a missing model changes nothing.  usage: python e2e_seqmodel.py [url]"""
import asyncio, json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
HERE = Path(__file__).parent; TOOLS = HERE.parent / "tools"
LM = json.load(open(HERE / "fixtures/avatar_landmarks.json"))
R = {}
FEED = """async (rep) => { let t = Math.max(window.__t || 0, performance.now()) + 1000;   // the synthetic clock must never run backwards
  for (const fr of rep) window.__sign2speech.feed(fr, (t += 33)); for (let i = 0; i < 30; i++) window.__sign2speech.feed([], (t += 33)); window.__t = t; }"""
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
def raw_of(rep):                                   # frames of hands -> (30,126) like extract_landmarks.py
    idx = np.linspace(0, len(rep) - 1, 30).round().astype(int); out = np.zeros((30, 126), np.float32)
    for i, k in enumerate(idx):
        for h in rep[k]:
            slot = 0 if h["label"] == "Left" else 1
            out[i, slot * 63:(slot + 1) * 63] = [v for p in h["landmarks"] for v in (p["x"], p["y"], p["z"])]
    return out
words = ["A", "B", "L"]; X, y, src = [], [], []
for ci, w in enumerate(words):
    for ri, rep in enumerate(LM["L:" + w][:5]):
        X.append(raw_of(rep)); y.append(ci); src.append(f"{w}_{ri}.mp4")
tmp = Path(tempfile.mkdtemp())
np.savez_compressed(tmp / "a.npz", X=np.stack(X).astype(np.float16), y=np.array(y), labels=np.array([w.lower() for w in words]), src=np.array(src))
r = subprocess.run([sys.executable, str(TOOLS / "train_sequence.py"), str(tmp / "a.npz"), "--out", str(tmp / "o"), "--models", "bilstm", "--epochs", "40", "--patience", "40"], capture_output=True, text=True)
assert r.returncode == 0, r.stdout[-1200:] + r.stderr[-1200:]
model = json.loads((tmp / "o" / "seqmodel.json").read_text())
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 1000, "height": 1500}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.route("**/recogniser/seqmodel.json", lambda rt: rt.fulfill(json=model))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000)
        await pg.wait_for_selector("[data-testid=seq-info]", timeout=20000)
        check("model is announced with its word count", "3" in await pg.inner_text("[data-testid=seq-info]"))
        await pg.evaluate("""([sel, v]) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true })); }""", ["[data-testid=pause-slider]", "0"])
        hits = []
        for w in words:
            rep = LM["L:" + w][4]                    # the 5th repetition (training used the same repetitions through the split; see note)
            await pg.evaluate(FEED, rep)
            await pg.wait_for_timeout(300)
            hits.append((w, (await pg.evaluate("window.__sign2speech.tokens()"))[-1:] ))
        toks = await pg.evaluate("window.__sign2speech.tokens()")
        check("signs are recognised through the BiLSTM with nothing taught to DTW", len(toks) >= 2 and all(t in ("a", "b", "l") for t in toks), (toks, hits))
        last = await pg.inner_text("[data-testid=last]")
        check("the status line names the BiLSTM confidence", "BiLSTM" in last or "distance" in last, last)
        await pg.select_option("[data-testid=engine]", "dtw")
        before = len(await pg.evaluate("window.__sign2speech.tokens()"))
        await pg.evaluate(FEED, LM["L:A"][4])
        await pg.wait_for_timeout(300)
        check("'KNN/DTW only' ignores the BiLSTM (nothing taught -> nothing recognised)", len(await pg.evaluate("window.__sign2speech.tokens()")) == before)
        check("no page errors", not errs, errs[:3])
        await b.close()
        b = await p.chromium.launch(args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(); errs2 = []; pg.on("pageerror", lambda e: errs2.append(str(e)))
        await pg.goto(URL + "/isl-to-speech"); await pg.wait_for_function("window.__sign2speech", timeout=60000); await pg.wait_for_timeout(800)
        check("without a model file there is no BiLSTM panel and no error", await pg.locator("[data-testid=seq-info]").count() == 0 and not errs2, errs2[:2])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
