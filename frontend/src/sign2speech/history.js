/** history.js - the list of sentences made on the ISL -> speech page (kept in this browser only), with JSON/CSV export. */
export const HISTORY_KEY = "isl-bridge-history-v1";
export const HISTORY_MAX = 50;

export function loadHistory(storage = globalThis.localStorage) {
  try { const a = JSON.parse(storage.getItem(HISTORY_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
export function saveHistory(list, storage = globalThis.localStorage) {
  try { storage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch { /* storage blocked: keep going */ }
}
/** newest first; the same tokens made twice in a row are replaced, not duplicated */
export function addEntry(list, e, now = Date.now()) {
  const entry = { id: now + "-" + Math.random().toString(36).slice(2, 7), at: now, tokens: e.tokens, english: e.english, kannada: e.kannada, language: e.language || "kn-IN",   // "kannada" holds the sentence in the chosen output language (name kept for old saved data)
    minConfidence: e.minConfidence ?? null, avgConfidence: e.avgConfidence ?? null };
  const rest = list[0] && list[0].tokens.join("|") === entry.tokens.join("|") ? list.slice(1) : list;
  return [entry, ...rest].slice(0, HISTORY_MAX);
}
export function toJSONText(list) { return JSON.stringify({ format: "isl-bridge-history-v1", entries: list }, null, 1); }
const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
export function toCSV(list) {
  const rows = [["time", "signs", "english", "kannada", "min_confidence", "avg_confidence", "language"].map(q).join(",")];
  for (const e of list) rows.push([new Date(e.at).toISOString(), e.tokens.join(" "), e.english, e.kannada, e.minConfidence ?? "", e.avgConfidence ?? "", e.language || "kn-IN"].map(q).join(","));
  return "﻿" + rows.join("\r\n");   // BOM so Excel shows Kannada correctly
}
