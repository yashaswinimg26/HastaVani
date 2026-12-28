/**
 * store.js - the conversation / translation history shown on the Conversation and History pages.
 * Kept ONLY in this browser (localStorage). The person can turn storing off, delete single entries, or clear everything.
 * Consent for sharing anything beyond this browser (sign corrections) is stored separately and is OFF by default.
 */
export const HISTORY_KEY = "hastavani-history-v2";
export const CONSENT_KEY = "hastavani-consent-v1";
export const HISTORY_MAX = 200;
export const DIRECTIONS = ["speech2isl", "isl2speech"];

const read = (k, fb, st) => { try { const v = JSON.parse(st.getItem(k)); return v ?? fb; } catch { return fb; } };

export function loadConsent(st = globalThis.localStorage) {
  const c = read(CONSENT_KEY, {}, st);
  return { storeHistory: c.storeHistory !== false, shareCorrections: c.shareCorrections === true };
}
export function saveConsent(patch, st = globalThis.localStorage) {
  const n = { ...loadConsent(st), ...patch };
  try { st.setItem(CONSENT_KEY, JSON.stringify(n)); } catch { /* storage blocked */ }
  return n;
}

export function loadEntries(st = globalThis.localStorage) {
  const a = read(HISTORY_KEY, [], st);
  return Array.isArray(a) ? a.filter((e) => e && DIRECTIONS.includes(e.direction)) : [];
}
export function saveEntries(list, st = globalThis.localStorage) {
  try { st.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch { /* storage blocked: keep going */ }
}
/** newest first. e: {direction, kannada?, english?, signs?: string[], source?: "conversation"|"public"|"sign-page"} */
export function makeEntry(e, now = Date.now()) {
  if (!DIRECTIONS.includes(e.direction)) throw new Error("bad direction");
  return { id: now + "-" + Math.random().toString(36).slice(2, 7), at: now, direction: e.direction, source: e.source || "conversation",
    kannada: e.kannada || "", english: e.english || "", signs: Array.isArray(e.signs) ? e.signs.map(String) : [] };
}
export function addEntry(list, e, now = Date.now()) { return [makeEntry(e, now), ...list].slice(0, HISTORY_MAX); }
export const removeEntry = (list, id) => list.filter((e) => e.id !== id);
export function toJSONText(list) { return JSON.stringify({ format: "hastavani-history-v2", entries: list }, null, 1); }
const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
export function toCSV(list) {
  const rows = [["time", "direction", "source", "signs", "english", "kannada"].map(q).join(",")];
  for (const e of list) rows.push([new Date(e.at).toISOString(), e.direction, e.source, e.signs.join(" "), e.english, e.kannada].map(q).join(","));
  return "﻿" + rows.join("\r\n");
}
