// Chosen speech language (Kannada / English). One value shared by both pipelines; saved on this device; changing it needs no restart.
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "./i18n.jsx";

const KEY = "hastavani-voicelang-v1";
export const VOICE_LANGS = [["kn-IN", "ಕನ್ನಡ", "Kannada"], ["en-IN", "English", "English"]];
const listeners = new Set();
function read() { try { const v = localStorage.getItem(KEY); return v === "en-IN" ? "en-IN" : "kn-IN"; } catch { return "kn-IN"; } }

export function useVoiceLang() {
  const [code, setCode] = useState(read);
  useEffect(() => { listeners.add(setCode); return () => listeners.delete(setCode); }, []);
  const set = useCallback((c) => { try { localStorage.setItem(KEY, c); } catch { /* ignore */ } listeners.forEach((f) => f(c)); }, []);
  return [code, set];
}


// ---- Speech to ISL INPUT languages (v26): Kannada, English, Hindi, Tamil, Telugu ---------------------------------
// ISL to Speech still speaks Kannada or English only. Choosing Kannada/English here also sets the shared value above (as before);
// Hindi/Tamil/Telugu are kept in their own key so the ISL to Speech page is not affected.
const SKEY = "hastavani-speechlang-v1";
export const SPEECH_LANGS = [["kn-IN", "ಕನ್ನಡ", "Kannada"], ["en-IN", "English", "English"], ["hi-IN", "हिन्दी", "Hindi"], ["ta-IN", "தமிழ்", "Tamil"], ["te-IN", "తెలుగు", "Telugu"]];
const EXTRA = new Set(["hi-IN", "ta-IN", "te-IN"]);
export const speechLangKey = (c) => (c || "").slice(0, 2);     // "hi-IN" -> "hi" (the lang.* i18n keys and the HTML lang attribute)
const sListeners = new Set();
function readExtra() { try { const v = localStorage.getItem(SKEY); return EXTRA.has(v) ? v : ""; } catch { return ""; } }

export function useSpeechLang() {
  const [base, setBase] = useVoiceLang();
  const [extra, setExtra] = useState(readExtra);
  useEffect(() => { sListeners.add(setExtra); return () => sListeners.delete(setExtra); }, []);
  const set = useCallback((c) => {
    const e = EXTRA.has(c) ? c : "";
    try { if (e) localStorage.setItem(SKEY, e); else localStorage.removeItem(SKEY); } catch { /* ignore */ }
    sListeners.forEach((f) => f(e));
    if (!e) setBase(c === "en-IN" ? "en-IN" : "kn-IN");
  }, [setBase]);
  return [extra || base, set];
}

export function VoiceLangSelect({ value, onChange, disabled, langs = VOICE_LANGS }) {
  const { t } = useI18n();
  return (
    <div className="seg voice-lang" role="group" aria-label={t("vl.label")}>
      {langs.map(([c, label]) => (
        <button key={c} type="button" lang={speechLangKey(c)} disabled={disabled} className={value === c ? "on" : ""} aria-pressed={value === c} data-testid={`vl-${c}`} onClick={() => onChange(c)}>{label}</button>
      ))}
    </div>
  );
}
