// Launch gate: `npm run prelaunch` (run from frontend/). Exits 1 while anything that must be true before launch is not.
// It checks facts it can check in files. It cannot check your DNS, HTTPS certificate or your Git history (see docs below).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const { SITE, OPERATOR, missingOperator } = await import(pathToFileURL(join(root, "src/app/site.js")).href);
const bad = [], ok = [];
const need = (cond, okMsg, badMsg) => (cond ? ok : bad).push(cond ? okMsg : badMsg);

const miss = missingOperator();
need(miss.length === 0, "operator, contact, grievance officer and domain are filled in", `fill in src/app/site.js: ${miss.join(", ")}`);
need(!SITE.domain || !/^(localhost|127\.|.*\.(vercel|netlify|onrender|lovable|replit|github)\.(app|io|dev|com))/i.test(SITE.domain) , "domain is a custom domain", `SITE.domain "${SITE.domain}" is a platform sub-domain, connect your own custom domain`);
need(existsSync(join(root, "public/favicon.svg")), "favicon.svg exists", "public/favicon.svg is missing");
const idx = readFileSync(join(root, "index.html"), "utf8");
need(/rel="icon"/.test(idx), "index.html links the favicon", "index.html has no favicon link");
need(/<meta name="description"/.test(idx), "index.html has a meta description", "index.html has no meta description");

// "Made with AI" style badges and builder tags anywhere in shipped source
const badges = /made with (ai|lovable|bolt|claude|chatgpt|v0)|built with (lovable|bolt|v0)|lovable\.(app|dev)|bolt\.new|powered by (ai|chatgpt)/i;
const hits = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    if (["node_modules", "dist", "mediapipe", ".git", "tools"].includes(f)) continue;
    const p = join(d, f), s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (/\.(jsx?|html|css|json|md)$/.test(f) && s.size < 2e6 && badges.test(readFileSync(p, "utf8"))) hits.push(p.replace(root, "frontend"));
  }
})(root);
need(hits.length === 0, 'no "Made with AI" or builder badge found in the frontend', `badge text found in: ${hits.join(", ")}`);

const app = readFileSync(join(root, "src/main.jsx"), "utf8");
for (const r of ["privacy", "terms", "storage"]) need(new RegExp(`path="${r}"`).test(app), `/${r} page is routed`, `/${r} page is not routed`);
need(!/dangerouslySetInnerHTML/.test(readdirSync(join(root, "src"), { recursive: true }).filter((f) => /\.jsx$/.test(f)).map((f) => readFileSync(join(root, "src", f), "utf8")).join("\n")), "no dangerouslySetInnerHTML in the app", "dangerouslySetInnerHTML is used");

// secrets
const env = join(repo, "backend/.env");
const ex = readFileSync(join(repo, "backend/.env.example"), "utf8");
need(!/SARVAM_API_KEY=\S+/.test(ex), ".env.example holds no key", ".env.example contains a key value");
need(/(^|\n)\.env\b/.test(readFileSync(join(repo, ".gitignore"), "utf8")), ".env is git-ignored", ".env is not in .gitignore");

// third-party sign data licence: you must confirm it yourself, in writing
need(existsSync(join(root, "public/signs/LICENCE_CONFIRMED.txt")), "licence of the bundled sign data was confirmed (LICENCE_CONFIRMED.txt)",
  "bundled sign data (Sign-Kit pose data, SilentTalk clips, letter chart) has no confirmed licence: get permission, or remove frontend/public/signs and public/letters, then add public/signs/LICENCE_CONFIRMED.txt saying who allowed it and when");

ok.forEach((m) => console.log("PASS " + m));
bad.filter(Boolean).forEach((m) => console.log("FAIL " + m));
console.log(bad.filter(Boolean).length ? `\nNOT READY TO LAUNCH: ${bad.filter(Boolean).length} item(s)` : "\nAll file-level launch checks pass. Still do the manual list in deploy/LAUNCH_CHECKLIST.md");
process.exit(bad.filter(Boolean).length ? 1 : 0);
