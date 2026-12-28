// Builds a few-shot signs file (format isl-bridge-fewshot-v1) from videos, in the browser, with the app's own tracker + features.
import { loadScript } from "../sign2speech/tracker.js";
import { frameFeatures } from "../sign2speech/features.js";
import { SignRecognizer, resample, dtw } from "../sign2speech/recognizer.js";

const $ = (id) => document.getElementById(id);
const log = (m) => { $("log").textContent += m + "\n"; $("log").scrollTop = 1e9; };
let rows = null; // parsed csv
let stopFlag = false;
let built = null;

export function parseCsv(text) {
  const out = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.length > 1 || row[0] !== "") out.push(row); row = []; }
    else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); out.push(row); }
  const head = out.shift() || [];
  return { head, rows: out.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))) };
}

const base = (p) => String(p).split(/[\\/]/).pop();
export function labelFor(file, csvMap, wordCol) {
  const rel = file.webkitRelativePath || file.name;
  if (csvMap) {
    const hit = csvMap.get(base(rel)) ?? csvMap.get(rel);
    if (hit) return String(hit[wordCol] ?? "").trim().toLowerCase();
  }
  const parts = rel.split("/");
  if (parts.length >= 3) return parts[parts.length - 2].trim().toLowerCase().replace(/[_-]+/g, " ");
  return base(rel).replace(/\.[^.]+$/, "").split(/[_\-\d]/)[0].trim().toLowerCase();
}

function once(el, ev) { return new Promise((res, rej) => { const ok = () => { cl(); res(); }; const bad = () => { cl(); rej(new Error("video error")); }; const cl = () => { el.removeEventListener(ev, ok); el.removeEventListener("error", bad); }; el.addEventListener(ev, ok); el.addEventListener("error", bad); }); }

async function makeHands() {
  await loadScript("/mediapipe/hands/hands.js");
  const h = new window.Hands({ locateFile: (f) => "/mediapipe/hands/" + f });
  h.setOptions({ maxNumHands: 2, modelComplexity: 1, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  let resolve = null;
  h.onResults((r) => resolve?.((r.multiHandLandmarks || []).map((lm, i) => ({ landmarks: lm, label: r.multiHandedness?.[i]?.label || "Right" }))));
  await h.initialize();
  h.detect = (video) => new Promise(async (res) => { resolve = res; await h.send({ image: video }); });
  return h;
}

/** Feature frames of one video file: samples every 1/fps s, trimmed to the part where hands are visible. */
export async function clipFrames(file, hands, { fps, maxSec }) {
  const v = $("v"); const url = URL.createObjectURL(file);
  try {
    v.src = url; await once(v, "loadedmetadata");
    const dur = Math.min(v.duration || 0, maxSec); const frames = [];
    for (let t = 0; t < dur; t += 1 / fps) { v.currentTime = t; await once(v, "seeked"); frames.push(frameFeatures(await hands.detect(v))); }
    const first = frames.findIndex(Boolean); let last = -1; frames.forEach((f, i) => { if (f) last = i; });
    if (first < 0) return [];
    const seq = []; let prev = null;
    for (let i = first; i <= last; i++) { prev = frames[i] || prev; seq.push(prev); }
    return seq;
  } finally { URL.revokeObjectURL(url); }
}

export function leaveOneOut(samples) { // samples: Map word -> [resampled seq]
  const all = []; for (const [w, arr] of samples) arr.forEach((s) => all.push({ w, s }));
  const per = new Map(); const conf = new Map(); let ok = 0;
  all.forEach((a, i) => {
    let best = Infinity, bw = null;
    all.forEach((b, j) => { if (i === j) return; const d = dtw(a.s, b.s, 4); if (d < best) { best = d; bw = b.w; } });
    const good = bw === a.w; if (good) ok++;
    const p = per.get(a.w) || { n: 0, ok: 0 }; p.n++; if (good) p.ok++; per.set(a.w, p);
    if (!good && bw) { const k = a.w + " → " + bw; conf.set(k, (conf.get(k) || 0) + 1); }
  });
  return { total: all.length, ok, per, conf };
}

function showResult(rec) {
  const smp = rec.samples; const r = leaveOneOut(smp);
  const rowsHtml = [...r.per].sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).map(([w, p]) => `<tr><td>${w}</td><td>${p.n}</td><td>${p.ok}/${p.n}</td></tr>`).join("");
  const conf = [...r.conf].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => `${k} (${n}×)`).join(", ") || "none";
  $("result").innerHTML = `<p><b>${r.ok}/${r.total}</b> clips matched their own word (${(100 * r.ok / Math.max(r.total, 1)).toFixed(0)}%) across ${smp.size} words.</p>
    <p class="muted">Most common mix-ups: ${conf}</p><table><tr><th>word</th><th>clips</th><th>correct</th></tr>${rowsHtml}</table>`;
}

$("csv").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) { rows = null; return; }
  rows = parseCsv(await f.text());
  for (const id of ["pathCol", "wordCol"]) $(id).innerHTML = rows.head.map((h) => `<option>${h}</option>`).join("");
  const guess = (names) => rows.head.find((h) => names.includes(h.toLowerCase())) || rows.head[0];
  $("pathCol").value = guess(["video_path", "path", "file", "filename"]);
  $("wordCol").value = guess(["word", "label", "gloss", "text", "class", "sign"]);
  $("csvcols").textContent = `${rows.rows.length} rows; columns: ${rows.head.join(", ")}. Check the word column is right.`;
});
const allFiles = () => [...$("videos").files, ...$("folder").files];
for (const id of ["videos", "folder"]) $(id).addEventListener("change", () => { $("go").disabled = allFiles().length === 0; });
$("stop").addEventListener("click", () => { stopFlag = true; });
$("dl").addEventListener("click", () => {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(built.toJSON())], { type: "application/json" })); a.download = "my-signs.json"; a.click();
});

$("go").addEventListener("click", async () => {
  stopFlag = false; $("go").disabled = true; $("stop").disabled = false; $("dl").disabled = true; $("log").textContent = ""; $("result").textContent = "";
  const files = allFiles().filter((f) => /\.(mp4|webm|mov|m4v)$/i.test(f.name));
  const fps = +$("fps").value, maxPer = +$("maxPer").value, maxSec = +$("maxSec").value;
  const csvMap = rows ? new Map(rows.rows.map((r) => [base(r[$("pathCol").value]), r])) : null;
  const wordCol = $("wordCol").value;
  const byWord = new Map();
  for (const f of files) { const w = labelFor(f, csvMap, wordCol); if (!w) continue; if (!byWord.has(w)) byWord.set(w, []); byWord.get(w).push(f); }
  const jobs = []; for (const [w, fs] of byWord) fs.slice(0, maxPer).forEach((f) => jobs.push([w, f]));
  log(`${files.length} videos, ${byWord.size} words; analysing ${jobs.length} clips (max ${maxPer} per word).`);
  if (!jobs.length) { log("Nothing to do: could not work out a word for any video. Check the CSV columns."); $("go").disabled = false; $("stop").disabled = true; return; }
  $("prog").max = jobs.length; $("prog").value = 0;
  let hands; try { hands = await makeHands(); } catch (e) { log("Could not start the hand tracker: " + e.message); $("go").disabled = false; return; }
  const rec = new SignRecognizer(); let skipped = 0;
  const ex = $("existing").files[0];
  if (ex) { try { const n = rec.merge(SignRecognizer.fromJSON(JSON.parse(await ex.text()))); log(`Loaded ${n} existing examples from ${ex.name}.`); } catch (e) { log("Could not read the existing signs file: " + e.message); $("go").disabled = false; $("stop").disabled = true; return; } }
  for (let i = 0; i < jobs.length && !stopFlag; i++) {
    const [w, f] = jobs[i];
    try {
      hands.reset?.();
      const seq = await clipFrames(f, hands, { fps, maxSec });
      if (seq.length >= 6) { rec.addSample(w, seq); } else { skipped++; log(`skip ${f.name}: hands seen in only ${seq.length} frames`); }
    } catch (e) { skipped++; log(`skip ${f.name}: ${e.message}`); }
    $("prog").value = i + 1;
    if ((i + 1) % 10 === 0) log(`${i + 1}/${jobs.length} clips done`);
  }
  built = rec; log(`${stopFlag ? "Stopped. " : "Done. "}${[...rec.samples.values()].reduce((a, b) => a + b.length, 0)} clips kept, ${skipped} skipped, ${rec.samples.size} words.`);
  if (rec.samples.size) { showResult(rec); $("dl").disabled = false; }
  $("go").disabled = false; $("stop").disabled = true;
});
