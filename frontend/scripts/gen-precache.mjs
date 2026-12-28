// After `vite build`: lists the files the service worker should keep for offline use -> dist/precache.json
//   core  = app shell + sign library + letters + recogniser   (small, installed first)
//   extra = avatar model + MediaPipe hand tracker             (large, cached best-effort so recognition + avatar work offline)
// Sign clips under /signs/clips are NOT precached (they are cached the first time they are used).
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
const dist = new URL("../dist/", import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(dist).map((p) => "/" + relative(dist, p).split(sep).join("/")).filter((f) => !["/precache.json", "/sw.js"].includes(f));
const core = files.filter((f) => f === "/index.html" || f === "/favicon.svg" || f.startsWith("/assets/") || f.startsWith("/letters/") || f.startsWith("/recogniser/") || f === "/signs/library.json");
const extra = files.filter((f) => f.startsWith("/models/") || f.startsWith("/mediapipe/"));
const version = Date.now().toString(36);
writeFileSync(join(dist, "precache.json"), JSON.stringify({ version, core: ["/", ...core], extra }, null, 1));
console.log(`precache: ${core.length + 1} core + ${extra.length} extra files, version ${version}`);
