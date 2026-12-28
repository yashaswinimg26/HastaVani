import { useState } from "react";
import { useI18n } from "../app/i18n.jsx";
import { loadConsent, saveConsent } from "../app/store.js";
import { loadCorrections, saveCorrections, makeCorrection, toJSONText } from "../sign2speech/corrections.js";

/** "Wrong sign?" Pick a word of the sentence and the right one. The sentence is fixed at once; saving a record needs consent. */
export default function CorrectionPanel({ tokens, confs, labels, onReplace, modelVersion }) {
  const { t } = useI18n();
  const [idx, setIdx] = useState(-1);
  const [pick, setPick] = useState("");
  const [consent, setConsent] = useState(() => loadConsent().shareCorrections);
  const [saved, setSaved] = useState(() => loadCorrections().length);
  const [msg, setMsg] = useState("");
  if (!tokens.length) return null;
  function apply() {
    if (idx < 0 || !pick || pick === tokens[idx]) return;
    const rec = makeCorrection({ predicted: tokens[idx], corrected: pick, confidence: confs?.[idx], modelVersion, consent });
    onReplace(idx, pick);
    if (rec) { const n = [rec, ...loadCorrections()]; saveCorrections(n); setSaved(n.length); setMsg(t("cor.saved")); } else setMsg(t("cor.fixedonly"));
    setIdx(-1); setPick("");
  }
  function exportAll() {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([toJSONText(loadCorrections())], { type: "application/json" })); a.download = "hastavani-corrections.json"; a.click();
  }
  return (
    <details className="corr" data-testid="corrections">
      <summary>{t("cor.title")}</summary>
      <p className="muted small">{t("cor.help")}</p>
      <div className="controls">
        <label>{t("cor.which")} <select value={idx} onChange={(e) => setIdx(+e.target.value)} data-testid="cor-which">
          <option value={-1}>-</option>{tokens.map((tk, i) => <option key={i} value={i}>{i + 1}. {tk}</option>)}</select></label>
        <label>{t("cor.right")} <select value={pick} onChange={(e) => setPick(e.target.value)} data-testid="cor-right">
          <option value="">-</option>{labels.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
        <button className="btn sm primary" onClick={apply} disabled={idx < 0 || !pick} data-testid="cor-apply">{t("cor.apply")}</button>
      </div>
      <label className="small"><input type="checkbox" checked={consent} data-testid="cor-consent"
        onChange={(e) => { setConsent(e.target.checked); saveConsent({ shareCorrections: e.target.checked }); }} /> {t("cor.consent")}</label>
      <p className="muted small">{t("cor.note")} {saved ? t("cor.count", { n: saved }) : ""}</p>
      {saved > 0 && <button className="btn sm" onClick={exportAll}>{t("cor.export")}</button>}
      {msg && <p className="small" role="status" data-testid="cor-msg">{msg}</p>}
    </details>
  );
}
