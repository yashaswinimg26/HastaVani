import { Link, useLocation } from "react-router-dom";
import { useI18n } from "../app/i18n.jsx";

export default function NotFound() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  return (
    <div className="container page notfound" data-testid="not-found">
      <div className="panel">
        <p className="nf-code" aria-hidden="true">404</p>
        <h1>{t("nf.title")}</h1>
        <p className="muted">{t("nf.text", { path: pathname })}</p>
        <div className="btn-row">
          <Link to="/" className="btn primary">{t("nf.home")}</Link>
          <Link to="/speech-to-isl" className="btn">{t("nav.speech")}</Link>
          <Link to="/isl-to-speech" className="btn">{t("nav.sign")}</Link>
        </div>
      </div>
    </div>
  );
}
