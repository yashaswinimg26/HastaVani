/**
 * clips.js - recorded sign motions (quaternion keyframes made by tools/retarget/retarget.py from SilentTalk's data).
 * They are optional: when public/signs/clips/index.json does not exist the app behaves exactly as before.
 */
const BASE = "/signs/clips/";

export async function loadClipIndex() {
  try {
    const r = await fetch(BASE + "index.json");
    if (!r.ok) return null;
    const j = await r.json();
    return j?.clips ? j : null;
  } catch { return null; }
}

/** index key for a backend gloss ("THANK-YOU", "HOME") or null. Only exact names (after case/space/dash normalising) match; nothing is guessed. */
export function clipKeyFor(gloss, index) {
  if (!index?.clips) return null;
  const g = String(gloss ?? "").trim().toLowerCase();
  if (!g) return null;
  const candidates = [g, g.replace(/[-_]+/g, " "), g.replace(/[-_\s]+/g, ""), g.replace(/[\s_]+/g, "-")];
  for (const c of candidates) if (Object.prototype.hasOwnProperty.call(index.clips, c)) return c;
  return null;
}

const cache = new Map();
/** fetches one clip; resolves to the clip object or null (never throws) */
export async function loadClip(index, key) {
  if (cache.has(key)) return cache.get(key);
  try {
    const r = await fetch(BASE + encodeURIComponent(index.clips[key].file));
    if (!r.ok) throw new Error("HTTP " + r.status);
    const clip = await r.json();
    if (clip?.format !== "isl-bridge-clip-v1" || !Array.isArray(clip.t) || !clip.t.length) throw new Error("not a clip file");
    cache.set(key, clip);
    return clip;
  } catch { return null; }
}
