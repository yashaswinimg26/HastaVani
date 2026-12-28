import { useI18n } from "../app/i18n.jsx";
import { confidenceState } from "../sign2speech/confidence.js";

/** Last recognition result: the sign, its confidence, status and timing. Uncertain results never look like a recognised word. */
export default function SignDashboard({ last }) {
  const { t } = useI18n();
  if (!last || last.kind !== "predicted") return null;
  const c = confidenceState(last);
  const status = last.accepted ? (c.state === "confirmed" ? "confirmed" : "tentative") : "unknown";
  return (
    <div className={`sign-dash st-${status}`} data-testid="sign-dash" data-status={status} role="status">
      <div className="sd-main">
        {last.accepted ? <b className="sd-sign">{last.label}</b> : <b className="sd-sign unsure">{t("sd.notsure")}</b>}
        <span className="sd-status">{t(`sd.st.${status}`)}</span>
      </div>
      {c.percent != null && (
        <div className="sd-bar" aria-label={`${t("sd.conf")} ${c.percent}%`}>
          <i style={{ width: `${c.percent}%` }} /><span>{c.percent}%</span>
        </div>
      )}
      <div className="muted small">
        {t("sd.frames", { n: last.frames ?? 0 })}{last.ms != null ? ` · ${t("sd.ms", { n: last.ms })}` : ""}
        {!last.accepted && last.best ? ` · ${t("sd.nearest")} “${last.best}”` : ""}
      </div>
    </div>
  );
}
