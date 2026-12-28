"""E2E: fingerspelling after a recorded sign. Each letter of P-A-S-S-P-O-R-T (after YOU) must end in the same pose as that letter shown alone,
and neither hand may swing behind the body on the way. usage: python e2e_fingerspell.py [url]"""
import asyncio, json, sys
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173"
R = {}
def check(n, ok, extra=""):
    R[n] = "PASS" if ok else "FAIL " + str(extra); print(("PASS " if ok else "FAIL ") + n, "" if ok else extra)
HANDS = "(() => { const h = window.__islAvatar; return { R: h.wpos('mixamorigRightHand'), L: h.wpos('mixamorigLeftHand') }; })()"
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
            args=["--no-sandbox","--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        pg = await b.new_page(viewport={"width": 500, "height": 600}); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(URL + "/speech-to-isl"); await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready && !!window.__islAvatar.playSeq", timeout=180000, polling=500)
        alone = {}
        for L in "PASORT":
            await pg.evaluate("(L)=>window.__islAvatar.showLetter(L)", L)
            await pg.wait_for_function("window.__islAvatar.phase() === 'holding'", timeout=60000, polling=200); await pg.wait_for_timeout(200)
            alone[L] = await pg.evaluate(HANDS)
        await pg.evaluate("([c,w])=>window.__islAvatar.playSeq(c,w)", ["you", "PASSPORT"])
        out = await pg.evaluate("""async () => { const h = window.__islAvatar; const seen = {}, res = []; let minZ = 9; const t0 = performance.now();
          while (performance.now() - t0 < 120000) {
            const r = h.wpos('mixamorigRightHand'), l = h.wpos('mixamorigLeftHand'); minZ = Math.min(minZ, r[2], l[2]);
            if (h.phase() === 'holding') { const n = h.started.length; if (!seen[n]) { seen[n] = 1; res.push({ name: (h.started[n - 1] || {}).name || h.started[n - 1], R: r, L: l }); } }
            if (h.idle && performance.now() - t0 > 2000) break; await new Promise(r => setTimeout(r, 40)); }
          return { res, minZ }; }""")
        letters = [x for x in out["res"] if isinstance(x["name"], str) and len(x["name"]) == 1]
        check("all 8 letters were performed", len(letters) == 8, [x["name"] for x in out["res"]])
        bad = []
        for x in letters:
            a = alone[x["name"]]; d = max(abs(u - v) for u, v in zip(x["R"] + x["L"], a["R"] + a["L"]))
            if d > 0.03: bad.append((x["name"], round(d, 3)))
        check("every letter ends in the same pose as when shown alone", not bad, bad)
        check("neither hand goes behind the body", out["minZ"] > 0.0, out["minZ"])
        # WHAT then V-I-S-H-U: while a letter is held the two hands must stay close together (one-handed letters used to leave the other arm out at the side)
        await pg.evaluate("([c,w])=>window.__islAvatar.playSeq(c,w)", ["what", "VISHU"])
        gaps = await pg.evaluate("""async () => { const h = window.__islAvatar; const seen = {}, g = []; const t0 = performance.now();
          while (performance.now() - t0 < 120000) {
            if (h.phase() === 'holding') { const n = h.started.length; const nm = (h.started[n - 1] || {}).name || h.started[n - 1];
              if (!seen[n] && typeof nm === 'string' && nm.length === 1) { seen[n] = 1; const r = h.wpos('mixamorigRightHand'), l = h.wpos('mixamorigLeftHand'); g.push([nm, Math.hypot(r[0]-l[0], r[1]-l[1], r[2]-l[2])]); } }
            if (h.idle && performance.now() - t0 > 2000) break; await new Promise(r => setTimeout(r, 40)); }
          return g; }""")
        print("gaps", [(a, round(b, 3)) for a, b in gaps]); check("WHAT then VISHU: all 5 letters performed", [x[0] for x in gaps] == list("VISHU"), gaps)
        check("WHAT then VISHU: hands stay within 0.27 m of each other while spelling", all(x[1] < 0.27 for x in gaps), [(a, round(b, 3)) for a, b in gaps])
        check("no page errors", not errs, errs[:3])
        await b.close()
    print(json.dumps(R, indent=1))
asyncio.run(main())
