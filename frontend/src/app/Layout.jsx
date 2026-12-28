import { useEffect, useState } from "react";
import { NavLink, Link, Outlet, useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Menu, X, Accessibility, ArrowUp } from "lucide-react";
import ConsentHost from "./consent.jsx";
import Logo from "../components/Logo.jsx";
import { useI18n } from "./i18n.jsx";
import { usePrefs } from "./prefs.jsx";
import { SITE, telHref, mailHref } from "./site.js";

const META = { "/": "home", "/speech-to-isl": "speech", "/isl-to-speech": "sign", "/history": "history", "/settings": "settings", "/privacy": "privacy", "/terms": "terms", "/storage": "storage" };

// keeps <title> and <meta name="description"> right for the page and language
function useOnline() {
  const [on, setOn] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const u = () => setOn(true), d = () => setOn(false);
    window.addEventListener("online", u); window.addEventListener("offline", d);
    return () => { window.removeEventListener("online", u); window.removeEventListener("offline", d); };
  }, []);
  return on;
}

function usePageMeta(pathname, t) {
  useEffect(() => {
    const key = META[pathname.replace(/\/+$/, "") || "/"];
    document.title = t(key ? `meta.${key}.title` : "meta.404.title");
    let m = document.querySelector('meta[name="description"]');
    if (!m) { m = document.createElement("meta"); m.name = "description"; document.head.appendChild(m); }
    m.content = key ? t(`meta.${key}.desc`) : t("meta.home.desc");
    let r = document.querySelector('meta[name="robots"]');
    if (!key) { if (!r) { r = document.createElement("meta"); r.name = "robots"; document.head.appendChild(r); } r.content = "noindex"; }
    else if (r) r.remove();
  }, [pathname, t]);
}

const LINKS = [
  ["/", "nav.home", true],
  ["/speech-to-isl", "nav.speech"],
  ["/isl-to-speech", "nav.sign"],
  ["/history", "nav.history"],
  ["/settings", "nav.settings"],
];

function BackToTop() {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  useEffect(() => {
    const f = () => setShow(window.scrollY > 600);
    f(); window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, []);
  if (!show) return null;
  return <button className="to-top" aria-label={t("top.label")} data-testid="to-top" onClick={() => { window.scrollTo({ top: 0, behavior: "instant" }); document.getElementById("main")?.focus({ preventScroll: true }); }}><ArrowUp size={20} /></button>;
}

function A11yPopover() {
  const { t } = useI18n();
  const { prefs, set, reset } = usePrefs();
  const sizes = [["A-", 0.9], ["A", 1], ["A+", 1.2]];
  return (
    <div className="pop" role="dialog" aria-label={t("a11y.title")}>
      <h3>{t("a11y.title")}</h3>
      <div className="row"><span>{t("a11y.textSize")}</span>
        <div className="seg">{sizes.map(([l, v]) => (
          <button key={l} aria-pressed={prefs.fontScale === v} onClick={() => set({ fontScale: v })}>{l}</button>
        ))}</div>
      </div>
      <div className="row"><label htmlFor="hc">{t("a11y.contrast")}</label>
        <input id="hc" type="checkbox" checked={!!prefs.contrast} onChange={(e) => set({ contrast: e.target.checked })} /></div>
      <div className="row"><label htmlFor="rm">{t("a11y.motion")}</label>
        <input id="rm" type="checkbox" checked={!!prefs.reduceMotion} onChange={(e) => set({ reduceMotion: e.target.checked })} /></div>
      <button className="btn sm" onClick={reset}>{t("a11y.reset")}</button>
    </div>
  );
}

export default function Layout() {
  const { t, lang, setLang } = useI18n();
  const { prefs } = usePrefs();
  const [open, setOpen] = useState(false);
  const [a11y, setA11y] = useState(false);
  const loc = useLocation();
  usePageMeta(loc.pathname, t);
  const online = useOnline();
  const yr = new Date().getFullYear();
  const years = yr > SITE.startYear ? `${SITE.startYear}–${yr}` : String(yr);
  return (
    <>
      <a className="skip" href="#main">{t("a11y.skip")}</a>
      <header className="nav">
        <div className="container wide nav-in">
          <Link to="/" className="brand" onClick={() => setOpen(false)}>
            <Logo />
            <span>HastaVani<small>{t("brand.tagline")}</small></span>
          </Link>
          <nav className={`nav-links ${open ? "open" : ""}`} aria-label="Main">
            {LINKS.map(([to, key, end]) => (
              <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? "active" : "")} onClick={() => setOpen(false)}>{t(key)}</NavLink>
            ))}
          </nav>
          <div className="nav-tools">
            <div className="seg" role="group" aria-label={t("lang.label")}>
              <button aria-pressed={lang === "en"} onClick={() => setLang("en")} lang="en">EN</button>
              <button aria-pressed={lang === "kn"} onClick={() => setLang("kn")} lang="kn">ಕನ್ನಡ</button>
            </div>
            <button className="icon-btn" aria-label={t("a11y.title")} aria-expanded={a11y} onClick={() => setA11y((v) => !v)}><Accessibility size={20} /></button>
            <button className="icon-btn menu-btn" aria-label={t("nav.menu")} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? <X size={20} /> : <Menu size={20} />}</button>
            {a11y && <A11yPopover />}
          </div>
        </div>
      </header>
      {!online && <div className="offline-banner" role="status" data-testid="offline-banner">{t("off.banner")}</div>}
      <main id="main" tabIndex={-1}>
        <AnimatePresence mode="wait">
          <motion.div key={loc.pathname} initial={prefs.reduceMotion ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: prefs.reduceMotion ? 0 : 0.18 }}>
            <Outlet />
          </motion.div>
        </AnimatePresence>
      </main>
      <footer className="footer">
        <div className="container wide">
          <nav className="footer-nav" aria-label={t("footer.nav")}>
            {LINKS.map(([to, key]) => <Link key={to} to={to}>{t(key)}</Link>)}
            {SITE.phone && <a href={telHref(SITE.phone)}>{t("footer.phone")}: {SITE.phone}</a>}
            {SITE.email && <a href={mailHref(SITE.email)}>{t("footer.email")}: {SITE.email}</a>}
          </nav>
          <nav className="footer-nav" aria-label={t("footer.legal")} data-testid="footer-legal">
            <Link to="/privacy">{t("legal.privacy")}</Link>
            <Link to="/terms">{t("legal.terms")}</Link>
            <Link to="/storage">{t("legal.storage")}</Link>
          </nav>
          <strong>HastaVani · ಹಸ್ತವಾಣಿ</strong>, {t("brand.tagline")}
          <div className="disc">{t("footer.disclaimer")}</div>
          <div className="copy">© {years} {SITE.name}. {t("footer.rights")}</div>
        </div>
      </footer>
      <BackToTop />
      <ConsentHost />
    </>
  );
}
