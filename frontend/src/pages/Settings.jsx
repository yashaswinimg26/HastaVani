import { useEffect, useRef, useState } from "react";
import { useI18n } from "../app/i18n.jsx";
import { usePrefs } from "../app/prefs.jsx";
import { Link } from "react-router-dom";
import { getApiBase, setApiBase } from "../app/api.js";
import { hasCloudConsent, grantCloudConsent, withdrawCloudConsent, consentRecord, CHANGED_EVENT } from "../app/consent.jsx";
import { exportAll, deleteAll, ownKeys } from "../app/privacydata.js";

const TAUGHT_KEYS = ["isl-bridge-fewshot-v1", "isl-bridge-letters-user-v1"];
const TABS = [["general", "set.tab.general"], ["language", "set.tab.language"], ["access", "set.tab.access"], ["appearance", "set.tab.appearance"], ["privacy", "set.tab.privacy"], ["about", "set.tab.about"]];

function Confirm({ title, body, yes, no, onYes, onNo }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement; ref.current?.querySelector("button")?.focus();
    const k = (e) => { if (e.key === "Escape") onNo(); if (e.key === "Tab") { const f = [...ref.current.querySelectorAll("button")]; const a = document.activeElement; if (e.shiftKey && a === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); } } };
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("keydown", k); prev?.focus?.(); };
  }, [onNo]);
  return (
    <div className="modal-back" data-testid="confirm-modal">
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="cf-h" aria-describedby="cf-d" ref={ref}>
        <h2 id="cf-h">{title}</h2><p id="cf-d">{body}</p>
        <div className="btn-row"><button className="btn" onClick={onNo} data-testid="confirm-no">{no}</button><button className="btn danger" onClick={onYes} data-testid="confirm-yes">{yes}</button></div>
      </div>
    </div>
  );
}

function PrivacySection() {
  const { t } = useI18n();
  const [granted, setGranted] = useState(hasCloudConsent());
  const [ask, setAsk] = useState(false);
  const [done, setDone] = useState("");
  const [count, setCount] = useState(ownKeys().length);
  useEffect(() => { const f = () => setGranted(hasCloudConsent()); window.addEventListener(CHANGED_EVENT, f); return () => window.removeEventListener(CHANGED_EVENT, f); }, []);
  const rec = consentRecord();
  function doExport() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([exportAll()], { type: "application/json" }));
    a.download = "hastavani-my-data.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setDone(t("priv.exported"));
  }
  function doDelete() { const n = deleteAll(); setAsk(false); setGranted(false); setCount(0); setDone(t("priv.deleted", { n })); }
  return (
    <div className="stack" data-testid="privacy-section">
      <section className="panel">
        <h2>{t("priv.cloud.title")}</h2>
        <p>{t("priv.cloud.text")}</p>
        <p><strong data-testid="consent-state">{granted ? t("priv.cloud.on") : t("priv.cloud.off")}</strong>{granted && rec?.at ? <> <span className="muted">({rec.at.slice(0, 10)})</span></> : null}</p>
        <div className="btn-row">
          {granted
            ? <button className="btn" onClick={() => { withdrawCloudConsent(); setGranted(false); setDone(t("priv.withdrawn")); }} data-testid="consent-withdraw">{t("priv.withdraw")}</button>
            : <button className="btn primary" onClick={() => { grantCloudConsent(); setGranted(true); setDone(t("priv.granted")); }} data-testid="consent-grant">{t("priv.grant")}</button>}
        </div>
      </section>
      <section className="panel">
        <h2>{t("priv.data.title")}</h2>
        <p>{t("priv.data.text", { n: count })}</p>
        <div className="btn-row">
          <button className="btn" onClick={doExport} data-testid="priv-export">{t("priv.export")}</button>
          <button className="btn danger" onClick={() => setAsk(true)} data-testid="priv-delete">{t("priv.delete")}</button>
        </div>
      </section>
      <section className="panel">
        <h2>{t("priv.read.title")}</h2>
        <p><Link to="/privacy">{t("legal.privacy")}</Link> · <Link to="/terms">{t("legal.terms")}</Link> · <Link to="/storage">{t("legal.storage")}</Link></p>
      </section>
      {done && <div className="ok-note" role="status" data-testid="priv-done">{done}</div>}
      {ask && <Confirm title={t("priv.confirm.title")} body={t("priv.confirm.body")} yes={t("priv.confirm.yes")} no={t("common.cancel")} onYes={doDelete} onNo={() => setAsk(false)} />}
    </div>
  );
}

function AboutSection() {
  const { t } = useI18n();
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => { const u = () => setOnline(true), d = () => setOnline(false); window.addEventListener("online", u); window.addEventListener("offline", d); return () => { window.removeEventListener("online", u); window.removeEventListener("offline", d); }; }, []);
  const list = (k, n) => <ul>{Array.from({ length: n }, (_, i) => <li key={i}>{t(`${k}.${i + 1}`)}</li>)}</ul>;
  return (
    <div className="stack prose" data-testid="about-section">
      <section className="panel"><h2>{t("about.title")}</h2><p>{t("about.p1")}</p></section>
      <div className="set-two">
        <section className="panel"><h2>{t("about.works.title")}</h2>{list("about.works", 6)}</section>
        <section className="panel"><h2>{t("about.limits.title")}</h2>{list("about.limits", 6)}</section>
      </div>
      <section className="panel" data-testid="offline-panel"><h2>{t("off.title")} · <span className="pill">{online ? t("off.online") : t("off.offline")}</span></h2><p>{t("off.ready")}</p><p>{t("off.needs")}</p></section>
      <section className="panel"><h2>{t("about.built.title")}</h2><p>{t("about.built.text")}</p></section>
    </div>
  );
}

export default function Settings() {
  const { t, lang, setLang } = useI18n();
  const { prefs, set, reset } = usePrefs();
  const [tab, setTab] = useState(() => { const h = (typeof location !== "undefined" && location.hash || "").slice(1); return TABS.some(([k]) => k === h) ? h : "general"; });
  const [base, setBase] = useState(getApiBase());
  const [msg, setMsg] = useState(null); // {kind, text}
  const [cleared, setCleared] = useState(false);

  async function test() {
    try {
      const r = await fetch((base.replace(/\/+$/, "") || "") + "/api/health");
      setMsg(r.ok ? { kind: "ok-note", text: t("set.api.ok") } : { kind: "error", text: t("set.api.bad") });
    } catch { setMsg({ kind: "error", text: t("set.api.bad") }); }
  }
  function save() { setApiBase(base.trim()); setMsg({ kind: "ok-note", text: t("set.api.saved") }); }
  function clearTaught() {
    try { TAUGHT_KEYS.forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    setCleared(true);
  }
  return (
    <div className="container wide page">
      <div className="page-head"><h1>{t("set.title")}</h1></div>
      <div className="set-layout">
        <nav className="set-tabs" role="tablist" aria-label={t("set.title")}>
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} data-testid={`set-tab-${k}`} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(label)}</button>
          ))}
        </nav>
        <div className="set-body" role="tabpanel">
          {tab === "general" && (
            <div className="stack">
              <section className="panel">
                <h2>{t("set.api.title")}</h2><p className="muted">{t("set.api.desc")}</p>
                <input value={base} onChange={(e) => setBase(e.target.value)} placeholder={t("set.api.ph")} aria-label={t("set.api.title")} data-testid="api-base" />
                <div className="btn-row"><button className="btn dark" onClick={save}>{t("common.save")}</button><button className="btn" onClick={test}>{t("common.test")}</button></div>
                {msg && <div className={msg.kind}>{msg.text}</div>}
              </section>
              <section className="panel">
                <h2>{t("set.data.title")}</h2><p className="muted">{t("set.data.desc")}</p>
                <button className="btn" onClick={clearTaught}>{t("set.data.clear")}</button>
                {cleared && <div className="ok-note">{t("set.data.done")}</div>}
              </section>
            </div>
          )}
          {tab === "language" && (
            <section className="panel">
              <h2>{t("set.lang.title")}</h2><p className="muted">{t("set.lang.desc")}</p>
              <div className="seg" role="group" aria-label={t("set.lang.title")}>
                <button className={lang === "en" ? "on" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")} data-testid="set-lang-en">English</button>
                <button className={lang === "kn" ? "on" : ""} aria-pressed={lang === "kn"} onClick={() => setLang("kn")} data-testid="set-lang-kn">ಕನ್ನಡ</button>
              </div>
            </section>
          )}
          {tab === "access" && (
            <section className="panel">
              <h2>{t("set.access.title")}</h2>
              <div className="controls col">
                <label><input type="checkbox" checked={!!prefs.contrast} onChange={(e) => set({ contrast: e.target.checked })} />{t("a11y.contrast")}</label>
                <label><input type="checkbox" checked={!!prefs.reduceMotion} onChange={(e) => set({ reduceMotion: e.target.checked })} />{t("a11y.motion")}</label>
              </div>
            </section>
          )}
          {tab === "appearance" && (
            <section className="panel">
              <h2>{t("set.app.title")}</h2><p className="muted">{t("set.app.desc")}</p>
              <label>{t("set.app.size")} <input type="range" min="0.9" max="1.3" step="0.05" value={prefs.fontScale} onChange={(e) => set({ fontScale: +e.target.value })} data-testid="font-scale" /> {Math.round(prefs.fontScale * 100)}%</label>
              <div className="btn-row"><button className="btn" onClick={reset}>{t("set.app.reset")}</button></div>
            </section>
          )}
          {tab === "privacy" && <PrivacySection />}
          {tab === "about" && <AboutSection />}
        </div>
      </div>
    </div>
  );
}
