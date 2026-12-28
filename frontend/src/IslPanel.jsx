// Shows the result of the ISL linguistic processing: sign sequence, removed words, analysis.
import { Languages } from "lucide-react";
import { useI18n } from "./app/i18n.jsx";

function chipInfo(s, t) {
  if (s.kind === "missing") return { cls: "missing", note: t("isl.note.missing") };
  if (s.kind === "fingerspell") return { cls: "fs", note: t("isl.note.fs") };
  if (s.available) return { cls: "ready", note: t("isl.note.ready") };
  return { cls: "unavail", note: `${t("isl.note.unavail")} (${s.status})` };
}
const chipText = (s) => (s.kind === "fingerspell" ? s.letters.join("-") : s.gloss);

// heard = {text, lang} for any input language (v26); kannada = old prop, still accepted.
export default function IslPanel({ english, kannada, heard, isl, loading, error, onSignClick }) {
  const { t } = useI18n();
  if (!loading && !error && !isl) return null;
  const typeLabel = (k) => t(`isl.type.${k}`) === `isl.type.${k}` ? k : t(`isl.type.${k}`);
  return (
    <section className="panel isl" data-testid="isl-panel">
      <h2 className="panel-title"><span className="ico"><Languages size={18} /></span>{t("isl.title")}</h2>
      {loading && <p className="muted">{t("isl.loading")}</p>}
      {error && <div className="error" role="alert" data-testid="isl-error">{error}</div>}
      {isl && (
        <>
          <div className="result-rows">
            {heard?.text
              ? <div className="row"><span className="label">{t(`res.${heard.lang}`)}</span><span className="kn" lang={heard.lang} data-testid="heard-text">{heard.text}</span></div>
              : kannada && <div className="row"><span className="label">{t("res.kannada")}</span><span className="kn" lang="kn">{kannada}</span></div>}
            {english && <div className="row"><span className="label">{t("res.english")}</span><span>{english}</span></div>}
          </div>
          {isl.warnings?.map((w) => <div className="error" key={w}>{w}</div>)}
          <div className="seq-title">{t("isl.seq")}</div>
          <div className="chips" aria-label={t("isl.seq")}>
            {isl.signs.length === 0 && <span className="muted">{t("isl.none")}</span>}
            {isl.signs.map((s, i) => {
              const { cls, note } = chipInfo(s, t);
              return (
                <button type="button" key={i} className={`chip ${cls}`} title={`${s.animation || s.animations?.join(", ") || "-"} · ${note}, ${t("av.clickplay")}`} onClick={() => onSignClick?.(i)}>
                  <span className="n">{i + 1}</span>{chipText(s)}
                </button>
              );
            })}
          </div>
          {isl.sentences.map((s, i) => (
            <div className="sentence" key={i}>
              <div className="badges">
                <span className="badge info">{typeLabel(s.analysis.type)}</span>
                {s.nmm.question && <span className="badge">{t("isl.face")}: {t(`isl.q.${s.nmm.question}`)}</span>}
                {s.nmm.negation_headshake && <span className="badge">{t("isl.face")}: {t("isl.headshake")}</span>}
              </div>
              <div className="sentence-text">{s.english}</div>
              <div className="sentence-gloss">{s.gloss.join(" → ") || "-"}</div>
            </div>
          ))}
          <details>
            <summary>{t("isl.removed")} ({isl.dropped.length})</summary>
            {isl.dropped.length === 0 ? <p className="muted">{t("isl.removed.none")}</p> : (
              <ul>{isl.dropped.map((d, i) => <li key={i}><b>{d.word}</b>, {d.reason}</li>)}</ul>
            )}
          </details>
        </>
      )}
    </section>
  );
}
