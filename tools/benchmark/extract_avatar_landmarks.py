#!/usr/bin/env python3
"""Step 2 of the benchmark: run the REAL MediaPipe Hands (the same files the web app serves) over the frames from render_avatar_clips.py,
after applying each clip's camera condition (far/near = zoom out/in, shift = move sideways, dim/bright = lighting).
  python tools/benchmark/extract_avatar_landmarks.py --bench /tmp/bench   ->  /tmp/bench/landmarks.json
Output: [{id, cls, split, cond, frames:[{hands:[{landmarks,label}], repeat}]}]   (frames with no detected hand have hands = [])"""
import argparse, asyncio, http.server, json, shutil, socketserver, threading
from pathlib import Path
from functools import partial
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
HTML = """<!doctype html><meta charset=utf-8><canvas id=c width=640 height=480></canvas><img id=im>
<script src="/mediapipe/hands/hands.js"></script><script>
window.ready=false; let resolve;
const hands=new Hands({locateFile:f=>"/mediapipe/hands/"+f});
hands.setOptions({maxNumHands:2,modelComplexity:1,minDetectionConfidence:0.6,minTrackingConfidence:0.5});
hands.onResults(r=>resolve((r.multiHandLandmarks||[]).map((lm,i)=>({landmarks:lm.map(p=>({x:p.x,y:p.y,z:p.z})),label:r.multiHandedness[i].label}))));
window.run=async(url,a)=>{const im=document.getElementById("im");await new Promise((ok,no)=>{im.onload=ok;im.onerror=no;im.src=url;});
 const c=document.getElementById("c"),g=c.getContext("2d");g.setTransform(1,0,0,1,0,0);g.filter="none";g.fillStyle="#222";g.fillRect(0,0,640,480);
 const s0=480/im.naturalHeight*a.scale, w=im.naturalWidth*s0, h=im.naturalHeight*s0;
 g.filter=`brightness(${a.brightness}) contrast(${a.contrast})`;
 g.drawImage(im,(640-w)/2+a.dx*640,(480-h)/2+a.dy*480,w,h);
 const p=new Promise(r=>resolve=r);await hands.send({image:c});return await p;};
hands.initialize().then(()=>window.ready=true);</script>"""
COND = {"std": dict(scale=1.0, dx=0, dy=0, brightness=1.0, contrast=1.0), "far": dict(scale=0.6, dx=0, dy=0.05, brightness=1.0, contrast=1.0),
        "near": dict(scale=1.35, dx=0, dy=-0.05, brightness=1.0, contrast=1.0), "shift": dict(scale=1.0, dx=0.14, dy=0.04, brightness=1.0, contrast=1.0),
        "dim": dict(scale=1.0, dx=0, dy=0, brightness=0.45, contrast=0.85), "bright": dict(scale=1.0, dx=0, dy=0, brightness=1.7, contrast=1.15)}


async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--bench", required=True); a = ap.parse_args()
    bench = Path(a.bench).resolve(); web = bench / "web"; web.mkdir(exist_ok=True)
    (web / "extract.html").write_text(HTML)
    for n, tgt in (("mediapipe", ROOT / "frontend/public/mediapipe"), ("frames", bench / "frames")):
        l = web / n
        if not l.exists(): l.symlink_to(tgt)
    h = partial(http.server.SimpleHTTPRequestHandler, directory=str(web))
    h.log_message = lambda *args, **kw: None
    srv = socketserver.TCPServer(("127.0.0.1", 0), h); port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    index = json.loads((bench / "index.json").read_text()); out = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
                                    args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        pg = await b.new_page(); await pg.goto(f"http://127.0.0.1:{port}/extract.html")
        await pg.wait_for_function("window.ready === true", timeout=240000, polling=500)
        for n, clip in enumerate(index):
            fr = []
            for f in clip["frames"]:
                hs = await pg.evaluate("([u,a])=>run(u,a)", [f"http://127.0.0.1:{port}/{f['file']}", COND[clip["cond"]]])
                fr.append({"hands": hs, "repeat": f["repeat"]})
            out.append({**{k: clip[k] for k in ("id", "cls", "split", "cond")}, "frames": fr})
            if n % 20 == 0:
                print(n, "/", len(index), flush=True); (bench / "landmarks.json").write_text(json.dumps(out))
        await b.close()
    (bench / "landmarks.json").write_text(json.dumps(out))
    det = [sum(1 for f in c["frames"] if f["hands"]) / len(c["frames"]) for c in out]
    print("clips", len(out), "mean fraction of stills with a hand found", round(sum(det) / len(det), 3))

asyncio.run(main())
