// Builds an isl-bridge-letters-v1 file (letters A-Z and digits 0-9) from hand-sign images, in the browser.
import { loadScript } from "../sign2speech/tracker.js";
import { LetterRecognizer, poseDistance } from "../sign2speech/letters.js";

const $ = (id) => document.getElementById(id);
const log = (m) => { $("log").textContent += m + "\n"; $("log").scrollTop = 1e9; };
let built = null, stopFlag = false;

/** class label for an image file: parent folder name, else the file-name prefix before _ - space or a trailing number. */
export function classFor(file) {
  const rel = file.webkitRelativePath || file.name; const parts = rel.split("/");
  let c = parts.length >= 3 ? parts[parts.length - 2] : parts.length === 2 && file.webkitRelativePath ? parts[0] : file.name.replace(/\.[^.]+$/, "").split(/[_\-\s]/)[0];
  c = String(c).trim().toUpperCase();
  return /^[A-Z0-9]$/.test(c) ? c : "";
}

async function makeHands() {
  await loadScript("/mediapipe/hands/hands.js");
  const h = new window.Hands({ locateFile: (f) => "/mediapipe/hands/" + f });
  h.setOptions({ maxNumHands: 2, modelComplexity: 1, minDetectionConfidence: 0.4, minTrackingConfidence: 0.4, staticImageMode: true });
  let resolve = null;
  h.onResults((r) => resolve?.((r.multiHandLandmarks || []).map((lm, i) => ({ landmarks: lm, label: r.multiHandedness?.[i]?.label || "Right" }))));
  await h.initialize();
  h.detect = (img) => new Promise(async (res) => { resolve = res; await h.send({ image: img }); });
  return h;
}
const loadImage = (file) => new Promise((res, rej) => { const u = URL.createObjectURL(file); const i = new Image(); i.onload = () => res({ i, u }); i.onerror = () => { URL.revokeObjectURL(u); rej(new Error("not an image")); }; i.src = u; });

function loo(rec) { // leave-one-out over references
  const per = new Map(), conf = new Map(); let ok = 0, n = 0;
  const all = rec.refs;
  for (let k = 0; k < all.length; k++) {
    const test = all[k]; const other = new LetterRecognizer(); other.refs = all.filter((_, j) => j !== k);
    if (!other.refs.some((r) => r.letter !== test.letter)) continue;
    const p = other.predictFeat ? other.predictFeat(test.feat) : null; if (!p) continue;
    n++; const good = p.best === test.letter; if (good) ok++;
    const s = per.get(test.letter) || { n: 0, ok: 0 }; s.n++; if (good) s.ok++; per.set(test.letter, s);
    if (!good) { const key = test.letter + " → " + p.best; conf.set(key, (conf.get(key) || 0) + 1); }
  }
  return { n, ok, per, conf };
}

const allFiles = () => [...$("folder").files, ...$("files").files].filter((f) => /\.(jpe?g|png|webp|bmp)$/i.test(f.name));
for (const id of ["folder", "files"]) $(id).addEventListener("change", () => { $("go").disabled = allFiles().length === 0; });
$("stop").addEventListener("click", () => { stopFlag = true; });
$("dl").addEventListener("click", () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(built.toJSON())], { type: "application/json" })); a.download = "my-letters.json"; a.click(); });

$("go").addEventListener("click", async () => {
  stopFlag = false; $("go").disabled = true; $("stop").disabled = false; $("dl").disabled = true; $("log").textContent = ""; $("result").textContent = "";
  const maxPer = +$("maxPer").value; const by = new Map(); let unknown = 0;
  for (const f of allFiles()) { const c = classFor(f); if (!c) { unknown++; continue; } if (!by.has(c)) by.set(c, []); by.get(c).push(f); }
  const jobs = []; for (const [c, fs] of by) { const step = Math.max(1, fs.length / maxPer); for (let i = 0; i < Math.min(maxPer, fs.length); i++) jobs.push([c, fs[Math.floor(i * step)]]); } // evenly spread over the folder, not just the first few
  log(`${allFiles().length} images; ${by.size} classes (${[...by.keys()].sort().join(" ")}); ${unknown} skipped (no class found); analysing ${jobs.length}.`);
  if (!jobs.length) { log("Nothing to do: the class (A-Z or 0-9) could not be worked out from folder or file names."); $("go").disabled = false; $("stop").disabled = true; return; }
  $("prog").max = jobs.length; $("prog").value = 0;
  let hands; try { hands = await makeHands(); } catch (e) { log("Could not start the hand tracker: " + e.message); $("go").disabled = false; return; }
  const rec = new LetterRecognizer(); const ex = $("existing").files[0];
  if (ex) { try { log(`Loaded ${rec.merge(LetterRecognizer.fromJSON(JSON.parse(await ex.text())))} existing examples.`); } catch (e) { log("Could not read the existing file: " + e.message); $("go").disabled = false; return; } }
  let noHand = 0;
  for (let i = 0; i < jobs.length && !stopFlag; i++) {
    const [c, f] = jobs[i]; let img;
    try { img = await loadImage(f); const h = await hands.detect(img.i); if (h.length) rec.add(c, h, "dataset"); else noHand++; }
    catch (e) { log(`skip ${f.name}: ${e.message}`); } finally { if (img) URL.revokeObjectURL(img.u); }
    $("prog").value = i + 1; if ((i + 1) % 25 === 0) log(`${i + 1}/${jobs.length}`);
  }
  log(`${stopFlag ? "Stopped. " : "Done. "}${rec.refs.length} examples kept, ${noHand} images had no hand found, ${rec.letters().length} classes.`);
  // 1) honest check: every 5th example of each class is held out, the rest are the references
  const held = new LetterRecognizer(); const test = [], seenN = new Map();
  for (const r of rec.refs) { const n = seenN.get(r.letter) || 0; seenN.set(r.letter, n + 1); if (n % 5 === 4) test.push(r); else held.refs.push(r); }
  let ho = null;
  if (test.length && held.letters().length > 1) {
    const good = []; let ok = 0; const per = new Map(), conf = new Map();
    for (const t of test) {
      const p = held.predictFeat(t.feat); const hit = p.best === t.letter; if (hit) { ok++; good.push(p.distance); }
      const s = per.get(t.letter) || { n: 0, ok: 0 }; s.n++; if (hit) s.ok++; per.set(t.letter, s);
      if (!hit) conf.set(t.letter + " → " + p.best, (conf.get(t.letter + " → " + p.best) || 0) + 1);
    }
    good.sort((a, b) => a - b);
    const p95 = good.length ? good[Math.min(good.length - 1, Math.floor(good.length * 0.95))] : 0.4;
    ho = { n: test.length, ok, per, conf, maxDistance: Math.min(0.9, Math.max(0.55, +(p95 * 1.25).toFixed(2))) };
  }
  // 2) keep a spread-out subset per class (drops near-duplicates, keeps the file and the app fast)
  const keep = +$("keep").value; const kept = new LetterRecognizer();
  for (const L of rec.letters()) {
    const mine = rec.refs.filter((r) => r.letter === L); if (mine.length <= keep) { kept.refs.push(...mine); continue; }
    const chosen = [mine[0]]; const dmin = mine.map((r) => poseDistance(r.feat, mine[0].feat));
    while (chosen.length < keep) { let bi = 0; for (let i = 1; i < mine.length; i++) if (dmin[i] > dmin[bi]) bi = i; chosen.push(mine[bi]); for (let i = 0; i < mine.length; i++) dmin[i] = Math.min(dmin[i], poseDistance(mine[i].feat, mine[bi].feat)); }
    kept.refs.push(...chosen);
  }
  if (ho) kept.calibrate({ maxDistance: ho.maxDistance });
  built = kept; log(`Kept ${kept.refs.length} spread-out examples (up to ${keep} per class).`);
  if (ho) {
    const rows = [...ho.per].sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).map(([l, s]) => `<tr><td>${l}</td><td>${s.n}</td><td>${s.ok}/${s.n}</td></tr>`).join("");
    const conf = [...ho.conf].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k} (${n}×)`).join(", ") || "none";
    $("result").innerHTML = `<p><b>${ho.ok}/${ho.n}</b> held-out images (never used as references) were matched to the right class: <b>${(100 * ho.ok / ho.n).toFixed(0)}%</b>.
      Matching threshold saved in the file: ${ho.maxDistance} (never below the default 0.55, because dataset photos are tidier than a live webcam).</p><p class="muted">Most common mix-ups: ${conf}</p><table><tr><th>class</th><th>held-out images</th><th>correct</th></tr>${rows}</table>`;
  } else $("result").textContent = "Not enough images per class to hold some out and check.";
  if (rec.refs.length) $("dl").disabled = false; $("go").disabled = false; $("stop").disabled = true;
});
