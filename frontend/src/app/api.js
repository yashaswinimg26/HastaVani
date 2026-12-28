import { hasCloudConsent, needsConsent, requestConsent } from "./consent.jsx";

// One place for the backend address, so it can be changed in Settings (or at build time) without touching the pages.
const KEY = "hastavani-api-base";
export function getApiBase() {
  try { const v = localStorage.getItem(KEY); if (v != null) return v; } catch { /* ignore */ }
  return import.meta.env?.VITE_API_BASE || "";
}
export function setApiBase(v) {
  try { if (v) localStorage.setItem(KEY, v.replace(/\/+$/, "")); else localStorage.removeItem(KEY); } catch { /* ignore */ }
}
/** "/api/health" -> "http://host:8000/api/health" when a backend address is configured, unchanged otherwise */
export const apiUrl = (path) => getApiBase() + path;
export function apiFetch(path, init) {
  if (needsConsent(path) && !hasCloudConsent()) {
    requestConsent();
    const err = new Error("consent"); err.code = "consent";
    return Promise.reject(err);
  }
  return fetch(apiUrl(path), init);
}

/** Plain-language message for the failures a person can actually fix (camera/mic/network/server). t = the i18n function. */
export function friendlyMessage(e, t) {
  if (e?.code === "consent") return t("err.consent");
  const n = e?.name || "", m = String(e?.message || e || "");
  if (e?.code === "network" || (n === "TypeError" && /fetch|network|load failed/i.test(m))) return t(typeof navigator !== "undefined" && navigator.onLine === false ? "err.offline" : "err.network");
  if (n === "NotAllowedError" || n === "SecurityError") return t("err.permission");
  if (n === "NotFoundError" || n === "DevicesNotFoundError" || n === "OverconstrainedError") return t("err.nodevice");
  if (n === "NotReadableError" || n === "TrackStartError" || n === "AbortError") return t("err.busy");
  if (/Too many requests/i.test(m)) return t("err.rate");
  if (/\((5\d\d)\)|502|503|504/.test(m) && !/Sarvam/i.test(m)) return t("err.server") + " " + m;
  return m;
}

async function netFetch(path, init) {
  try { return await apiFetch(path, init); }
  catch (e) { const err = new Error("network"); err.code = "network"; throw err; }
}

export async function postJson(path, body) {
  const res = await netFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const detail = Array.isArray(j.detail) ? j.detail.map((d) => d.msg).join("; ") : j.detail;
    throw new Error(detail || `Server error (${res.status})`);
  }
  return res.json();
}
