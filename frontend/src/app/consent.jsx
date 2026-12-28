// Consent before anything leaves the device (DPDP Act 2023: free, specific, informed, withdrawable).
// What needs consent: voice audio, typed text, recognised words and text-to-speech text are sent to the HastaVani
// server, and from there to Sarvam AI. Camera video is never sent, so the camera needs no cloud consent.
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useI18n } from "./i18n.jsx";

export const CLOUD_KEY = "hastavani-cloud-consent-v1";
export const CONSENT_VERSION = 1; // raise it when the privacy policy changes in a way that needs fresh consent
export const NEED_EVENT = "hastavani:need-consent";
export const CHANGED_EVENT = "hastavani:consent-changed";

const rd = () => { try { return JSON.parse(localStorage.getItem(CLOUD_KEY)); } catch { return null; } };
export const hasCloudConsent = () => { const c = rd(); return !!(c && c.granted === true && c.version === CONSENT_VERSION); };
export function grantCloudConsent() {
  try { localStorage.setItem(CLOUD_KEY, JSON.stringify({ granted: true, version: CONSENT_VERSION, at: new Date().toISOString() })); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}
export function withdrawCloudConsent() {
  try { localStorage.removeItem(CLOUD_KEY); } catch { /* ignore */ }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}
export const consentRecord = () => rd();

/** paths that carry personal data off the device. Health and the language list carry none. */
export const needsConsent = (path) => path.startsWith("/api/") && !["/api/health", "/api/languages"].includes(path.split("?")[0]);

export function requestConsent() { window.dispatchEvent(new Event(NEED_EVENT)); }

const SEEN = "hastavani-consent-asked"; // sessionStorage: do not nag again this visit after "Not now"
const askedThisVisit = () => { try { return sessionStorage.getItem(SEEN) === "1"; } catch { return false; } };

/** Modal. Opens when a cloud call is attempted without consent, and once when a pipeline page is opened. */
export default function ConsentHost() {
  const { t } = useI18n();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [adult, setAdult] = useState(false);
  const boxRef = useRef(null);
  const prevFocus = useRef(null);

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(NEED_EVENT, on);
    return () => window.removeEventListener(NEED_EVENT, on);
  }, []);
  useEffect(() => {
    if (/^\/(speech-to-isl|isl-to-speech)\/?$/.test(loc.pathname) && !hasCloudConsent() && !askedThisVisit()) setOpen(true);
  }, [loc.pathname]);

  useEffect(() => {
    if (!open) return undefined;
    prevFocus.current = document.activeElement;
    boxRef.current?.querySelector("input,button,a")?.focus();
    const key = (e) => {
      if (e.key === "Escape") close(false);
      if (e.key === "Tab") { // keep keyboard focus inside the dialog
        const f = [...boxRef.current.querySelectorAll("a[href],button:not([disabled]),input:not([disabled])")];
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); prevFocus.current?.focus?.(); };
  }, [open]);

  function close(accepted) {
    if (accepted) grantCloudConsent();
    else { try { sessionStorage.setItem(SEEN, "1"); } catch { /* ignore */ } }
    setOpen(false); setAdult(false);
  }
  if (!open) return null;
  return (
    <div className="modal-back" data-testid="consent-modal">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="consent-h" aria-describedby="consent-d" ref={boxRef}>
        <h2 id="consent-h">{t("consent.title")}</h2>
        <div id="consent-d">
          <p>{t("consent.intro")}</p>
          <ul>{[1, 2, 3].map((n) => <li key={n}>{t(`consent.i${n}`)}</li>)}</ul>
          <p>{t("consent.not")}</p>
          <p>{t("consent.withdraw")} <Link to="/privacy" onClick={() => close(false)}>{t("legal.privacy")}</Link></p>
        </div>
        <label className="check"><input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} data-testid="consent-adult" /> {t("consent.adult")}</label>
        <div className="btn-row">
          <button className="btn primary" disabled={!adult} onClick={() => close(true)} data-testid="consent-accept">{t("consent.accept")}</button>
          <button className="btn" onClick={() => close(false)} data-testid="consent-decline">{t("consent.decline")}</button>
        </div>
      </div>
    </div>
  );
}
