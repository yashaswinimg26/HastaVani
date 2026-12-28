import { useState } from "react";
import { Trash2, Download, RotateCcw, Volume2 } from "lucide-react";
import { useI18n } from "../app/i18n.jsx";
import { loadConsent, saveConsent, loadEntries, saveEntries, removeEntry, toJSONText, toCSV } from "../app/store.js";
import { loadHistory as loadSignPageHistory } from "../sign2speech/history.js";
import { speakKannada } from "../app/speak.js";
import { postJson } from "../app/api.js";
import AvatarStage from "../avatar/AvatarStage.jsx";
import { usePrefs } from "../app/prefs.jsx";

function dl(name, text, type) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); }

// sentences made on the older ISL -> speech page are shown too (read only), so nothing the person already made disappears
const legacy = () => loadSignPageHistory().map((e) => ({ id: "s-" + e.id, at: e.at, direction: "isl2speech", source: "sign-page", signs: e.tokens || [], english: e.english || "", kannada: e.kannada || "", language: e.language || "kn-IN", legacy: true }));

export default function History() {
  const { t } = useI18n();
  const { avatar } = usePrefs();
  const [list, setList] = useState(() => loadEntries());
  const [consent, setConsent] = useState(() => loadConsent());
  const [filter, setFilter] = useState("all");
  const [isl, setIsl] = useState(null);
  const [note, setNote] = useState("");
  const all = [...list, ...legacy()].sort((a, b) => b.at - a.at).filter((e) => filter === "all" || e.direction === filter);

  async function replay(e) {
    setNote("");
    try {
      if (e.direction === "speech2isl") { if (e.english) setIsl(await postJson("/api/isl", { text: e.english })); }
      else { const r = await speakKannada(e.kannada, undefined, e.language || "kn-IN"); setNote(r.ok ? (r.via === "browser" ? t("cv.browservoice") : "") : r.error); }
    } catch (err) { setNote(err.message); }
  }
  function del(id) { const n = removeEntry(list, id); setList(n); saveEntries(n); }
  function clearAll() { if (window.confirm(t("hi.confirm"))) { setList([]); saveEntries([]); try { localStorage.removeItem("isl-bridge-history-v1"); } catch { /* ignore */ } } }

  return (
    <div className="container page">
      <div className="page-head"><div><h1>{t("hi.title")}</h1><p>{t("hi.sub")}</p></div></div>
      <section className="panel">
        <label className="small"><input type="checkbox" checked={consent.storeHistory} data-testid="store-toggle"
          onChange={(e) => setConsent(saveConsent({ storeHistory: e.target.checked }))} /> {t("hi.store")}</label>
        <p className="muted small">{t("hi.privacy")}</p>
        <div className="controls">
          <label>{t("hi.filter")} <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">{t("hi.all")}</option><option value="speech2isl">{t("cv.d1")}</option><option value="isl2speech">{t("cv.d2")}</option></select></label>
          <button className="btn sm" onClick={() => dl("hastavani-history.json", toJSONText(list), "application/json")} disabled={!list.length}><Download size={14} /> JSON</button>
          <button className="btn sm" onClick={() => dl("hastavani-history.csv", toCSV(list), "text/csv;charset=utf-8")} disabled={!list.length}><Download size={14} /> CSV</button>
          <button className="btn sm danger" onClick={clearAll} disabled={!all.length} data-testid="hist-clear"><Trash2 size={14} /> {t("hi.clear")}</button>
        </div>
      </section>
      <div className="workspace">
        <section className="panel">
          {all.length === 0 && <div className="empty">{t("hi.empty")}</div>}
          <ul className="history" data-testid="hist-list">
            {all.map((e) => (
              <li key={e.id} data-testid="hist-item" data-dir={e.direction}>
                <div className="muted small">{new Date(e.at).toLocaleString()} · {e.direction === "speech2isl" ? t("cv.d1") : t("cv.d2")}{e.source === "public" ? ` · ${t("ps.title")}` : ""}</div>
                {e.kannada && <div lang={(e.language || "kn-IN").slice(0, 2)} className="kn-out">{e.kannada}</div>}
                {e.english && <div>{e.english}</div>}
                {e.signs.length > 0 && <div className="muted small">{e.signs.join(" → ")}</div>}
                <div className="btn-row">
                  <button className="btn sm" onClick={() => replay(e)} data-testid="hist-replay">{e.direction === "speech2isl" ? <RotateCcw size={14} /> : <Volume2 size={14} />} {t("hi.replay")}</button>
                  {!e.legacy && <button className="btn sm" onClick={() => del(e.id)} data-testid="hist-del"><Trash2 size={14} /> {t("hi.delete")}</button>}
                </div>
              </li>
            ))}
          </ul>
          {note && <p className="muted small" role="status">{note}</p>}
        </section>
        {isl && <div className="stack"><AvatarStage key={avatar.id} model={avatar.file} isl={isl} /></div>}
      </div>
    </div>
  );
}
