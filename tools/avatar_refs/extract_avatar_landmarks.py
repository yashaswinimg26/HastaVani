"""
Reads the HAND JOINT POSITIONS of the 3D avatar (the same avatar, letter poses and recorded sign clips that the SPEECH -> ISL page
shows) so the ISL -> SPEECH side can be taught to recognise exactly what the avatar signs.

  (start the frontend:  cd frontend && npm run dev)      python tools/avatar_refs/extract_avatar_landmarks.py OUT.json [--frames 30] [--url http://127.0.0.1:5173]

The avatar's 21 hand bones per hand (wrist + 4 per finger) correspond one-to-one to MediaPipe's 21 hand landmarks.
Output (world coordinates, metres): {"letters": {"A": [R(21x3), L(21x3)]}, "clips": {"word": {"seconds": s, "frames": [[R, L], ...]}}}
Nothing here is verified by an ISL signer: the avatar's signs come from SilentTalk HamNoSys data / Sign-Kit.
"""
import argparse, asyncio, json
from playwright.async_api import async_playwright

ap = argparse.ArgumentParser(); ap.add_argument("out"); ap.add_argument("--frames", type=int, default=30)
ap.add_argument("--url", default="http://127.0.0.1:5173"); ap.add_argument("--limit", type=int, default=0)
a = ap.parse_args()

JS = """
async ({frames, limit}) => {
  const h = window.__islAvatar;
  const FING = ["Thumb", "Index", "Middle", "Ring", "Pinky"];
  const names = side => ["mixamorig" + side + "Hand", ...FING.flatMap(f => [1,2,3,4].map(i => "mixamorig" + side + "Hand" + f + i))];
  const R = names("Right"), L = names("Left");
  const grab = () => [R.map(n => h.wpos(n)), L.map(n => h.wpos(n))];
  const out = { letters: {}, clips: {}, torso: null, missing: [] };
  const idx = await (await fetch("/signs/clips/index.json")).json();
  const lib = await (await fetch("/signs/library.json")).json();
  const body = () => ({ RS: h.wpos("mixamorigRightShoulder"), LS: h.wpos("mixamorigLeftShoulder"), hips: h.wpos("mixamorigHips"), head: h.wpos("mixamorigHead") });
  for (const Lt of Object.keys(lib.letters)) {
    await h.showLetter(Lt);
    for (let i = 0; i < 400 && h.phase() !== 'holding'; i++) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 150));
    out.letters[Lt] = grab(); if (!out.torso) out.torso = body();
  }
  let keys = Object.keys(idx.clips); if (limit) keys = keys.slice(0, limit);
  for (const k of keys) {
    const sec = idx.clips[k].seconds, fr = [];
    for (let i = 0; i < frames; i++) {
      const ok = await h.showClipFrame(k, sec * i / (frames - 1));
      if (!ok) { out.missing.push(k); break; }
      fr.push(grab());
    }
    if (fr.length === frames) out.clips[k] = { seconds: sec, frames: fr };
  }
  return out;
}
"""

async def main():
    async with async_playwright() as p:
        kw = dict(args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        try: b = await p.chromium.launch(**kw)
        except Exception: b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1194/chrome-linux/chrome", **kw)
        pg = await b.new_page(viewport={"width": 500, "height": 600}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(a.url + "/speech-to-isl")
        await pg.wait_for_function("window.__islAvatar && window.__islAvatar.ready && !!window.__islAvatar.showClipFrame && !!window.__islAvatar.showLetter", timeout=180000, polling=500)
        await pg.wait_for_timeout(1500)
        res = await pg.evaluate(JS, {"frames": a.frames, "limit": a.limit})
        await b.close()
    json.dump(res, open(a.out, "w"))
    print(f"letters {len(res['letters'])}, clips {len(res['clips'])}, missing {len(res['missing'])}, page errors {errs[:3]}")
asyncio.run(main())
