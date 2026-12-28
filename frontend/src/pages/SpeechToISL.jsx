import { useEffect, useRef, useState } from "react";
import { Mic, Square, Loader2, Check, X, Minus, Circle, Eraser, Send, Keyboard } from "lucide-react";
import { useRecorder } from "../useRecorder.js";
import IslPanel from "../IslPanel.jsx";
import { useSpeechLang, VoiceLangSelect, SPEECH_LANGS, speechLangKey } from "../app/voicelang.jsx";
import { detectTypedLanguage } from "../app/scriptlang.js";
import AvatarStage from "../avatar/AvatarStage.jsx";
import { useI18n } from "../app/i18n.jsx";
import { usePrefs } from "../app/prefs.jsx";
import { apiFetch, postJson, friendlyMessage } from "../app/api.js";
import { useServerHealth } from "../app/health.js";
import { stagesFor } from "../app/stages.js";

const MIN_SECONDS = 0.6;
const BARS = 28;
const extFor = (m) => (m.includes("mp4") ? "m4a" : m.includes("ogg") ? "ogg" : "webm");

function StageIcon({ state }) {
  if (state === "done") return <Check size={16} />;
  if (state === "error") return <X size={16} />;
  if (state === "skipped") return <Minus size={16} />;
  if (state === "active") return <Loader2 size={16} className="spin" />;
  return <Circle size={10} />;
}

export default function SpeechToISL() {
  const { t } = useI18n();
  const [vlang, setVlang] = useSpeechLang();   // kn-IN, en-IN, hi-IN, ta-IN or te-IN
  const vlangName = t(`lang.${speechLangKey(vlang)}`);
  const { avatar } = usePrefs();
  const server = useServerHealth();
  const { state, seconds, level, start, stop, cut } = useRecorder();
  const segRef = useRef([]); // transcription promises of the segments cut so far (long recordings)
  const [rec, setRec] = useState("idle"); // idle | processing | done | error (recording comes from the hook)
  const [recError, setRecError] = useState("");
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [source, setSource] = useState(null); // voice | kannada | english
  const [voiceText, setVoiceText] = useState("");
  const [pipe, setPipe] = useState("idle");
  const [view, setView] = useState({ heard: null, english: "", isl: null });
  const [pipeError, setPipeError] = useState("");
  const [tokenClick, setTokenClick] = useState(null);
  const [bars, setBars] = useState(() => Array(BARS).fill(0));
  const recording = state === "recording";
  const busy = rec === "processing";

  // real microphone level -> scrolling bars
  useEffect(() => { if (recording) setBars((b) => [...b.slice(1), level]); }, [level, recording]);
  useEffect(() => { if (!recording) setBars(Array(BARS).fill(0)); }, [recording]);

  async function handleStart() {
    setError(""); setRecError(""); segRef.current = [];
    try { await start(); setRec("idle"); }
    catch (e) {
      setRecError("mic"); setRec("error");
      setError(e.name === "NotAllowedError" ? t("sp.err.denied") : friendlyMessage(e, t));
    }
  }

  async function runPipeline(kn, src, srcLang = "kn-IN") {
    setSource(src); setPipe("loading"); setPipeError("");
    try {
      const d = await postJson("/api/pipeline", { text: kn, language: srcLang });
      const text = d.source_text ?? d.kannada;
      setView({ heard: text ? { text, lang: speechLangKey(d.source_language || srcLang) } : null, english: d.english, isl: d.isl }); setPipe("done");
    } catch (e) { setView({ heard: null, english: "", isl: null }); setPipeError(friendlyMessage(e, t)); setPipe("error"); }
  }
  async function runEnglish(en) {
    setSource("english"); setPipe("loading"); setPipeError("");
    try {
      const d = await postJson("/api/isl", { text: en });
      setView({ heard: null, english: en, isl: d }); setPipe("done");
    } catch (e) { setView({ heard: null, english: "", isl: null }); setPipeError(friendlyMessage(e, t)); setPipe("error"); }
  }

  // one audio segment -> { ok, text, error }. Never throws, so a failed segment cannot lose the others.
  async function transcribeBlob(blob, mimeType) {
    try {
      const form = new FormData();
      form.append("audio", blob, `speech.${extFor(mimeType)}`); form.append("language", vlang);
      const res = await apiFetch("/api/transcribe", { method: "POST", body: form });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.detail || `Server error (${res.status})`); }
      const data = await res.json();
      return { ok: true, text: (data.text || "").trim() };
    } catch (e) { return { ok: false, text: "", error: friendlyMessage(e, t) }; }
  }

  // Long speech: at the per-request limit the recorder keeps going and the finished part is sent in the background.
  async function cutSegment() {
    try {
      const seg = await cut();
      if (seg.seconds >= MIN_SECONDS) segRef.current.push(transcribeBlob(seg.blob, seg.mimeType));
    } catch { /* recorder already stopped */ }
  }

  async function handleStop() {
    try {
      const { blob, mimeType, seconds: secs } = await stop();
      const parts = segRef.current; segRef.current = [];
      if (secs >= MIN_SECONDS) parts.push(transcribeBlob(blob, mimeType));
      if (!parts.length) { setRec("idle"); setError(t("sp.err.short")); return; }
      setRec("processing"); setSource("voice"); setError("");
      const results = await Promise.all(parts);
      const joined = results.map((r) => r.text).filter(Boolean).join(" ");
      const failed = results.filter((r) => !r.ok);
      setText(joined); setVoiceText(joined);
      if (failed.length) {
        // keep whatever was recognised; the person can edit it and press Convert, or record again
        setRecError("asr"); setRec("error");
        setError(`${failed[0].error}${joined ? ", " + t("sp.err.partial") : ""}`);
        return;
      }
      setRec("done");
      if (joined) runPipeline(joined, "voice", vlang); else setError(t("sp.err.nospeech"));
    } catch (e) { setRecError("asr"); setRec("error"); setError(friendlyMessage(e, t)); }
  }

  function submit(e) {
    e?.preventDefault();
    const v = text.trim(); if (!v) { setError(t("err.empty")); return; }
    if (source === "voice" && v === voiceText) runPipeline(v, "voice", vlang);
    else { const typed = detectTypedLanguage(v); if (typed) runPipeline(v, "kannada", typed); else runEnglish(v); }   // typed Indian-script text: language from its script ("kannada" = any non-English typed text, as the stage list only needs "not voice")
  }
  function clearAll() {
    setText(""); setVoiceText(""); setSource(null); setRec("idle"); setRecError(""); setError(""); setPipe("idle"); setPipeError("");
    setView({ heard: null, english: "", isl: null });
  }

  const autoStopAt = server.maxSeconds - 1;
  useEffect(() => { if (recording && seconds >= autoStopAt) cutSegment(); /* eslint-disable-next-line */ }, [recording, seconds, autoStopAt]);

  const mm = String(Math.floor(seconds / 60)).padStart(2, "0"), ss = String(seconds % 60).padStart(2, "0");
  const engine = server.provider === "sarvam" ? `Sarvam ${server.model}` : server.provider === "whisper" ? `Whisper ${server.model}` : t("health.engine.default");
  const notConfigured = server.ok && !server.loaded && server.error;
  const pill = server.ok === false || notConfigured ? "bad" : server.loaded ? "good" : "wait";
  const pillText = server.ok === false ? t("health.offline") : notConfigured ? t("health.notconfigured") : server.loaded ? t("health.ready", { engine }) : t("health.loading", { engine });
  const stages = stagesFor({ source, rec: recording ? "recording" : rec, recError, pipe, hasSigns: !!view.isl?.signs?.length });

  return (
    <div className="container wide page">
      <div className="page-head">
        <div><h1>{t("sp.title")}</h1><p>{t("vl.sub", { lang: vlangName })}</p></div>
        <span className={`pill ${pill}`} role="status">{pillText}</span>
      </div>
      {notConfigured && <div className="error">{server.error}</div>}

      <div className="workspace s2i-layout">
        <div className="stack">
          <section className="panel">
            <h2 className="panel-title"><span className="ico"><Mic size={18} /></span>{t("sp.input")}</h2>
            <div className="mic-zone">
              <VoiceLangSelect value={vlang} onChange={setVlang} disabled={recording || busy} langs={SPEECH_LANGS} />
              <button className={`mic ${recording ? "rec" : ""}`} onClick={recording ? handleStop : handleStart}
                disabled={busy || server.ok === false || !!notConfigured} aria-label={recording ? t("sp.stop") : t("sp.start")} style={{ "--level": level }} data-testid="mic">
                <span className="ring" />
                {recording ? <Square size={34} fill="currentColor" /> : <Mic size={38} />}
              </button>
              <div className="wave" aria-hidden="true">{bars.map((b, i) => <i key={i} style={{ height: `${Math.max(0.35, b * 2.4)}rem` }} />)}</div>
              <div className="mic-hint" role="status">
                {recording ? <><span className="timer">{mm}:{ss}</span> / {autoStopAt}s, {t("sp.tapstop")}</> : busy ? t("sp.processing") : t("vl.speak", { lang: vlangName })}
              </div>
            </div>
            <ol className="steps3" data-testid="stages" aria-label={t("st.title")}>
              {stages.map((s) => (
                <li key={s.id} className={s.state} data-stage={s.id} data-state={s.state}>
                  <StageIcon state={s.state} />{t(`st.${s.id}`)}
                </li>
              ))}
            </ol>
            {error && <div className="error" role="alert">{error}</div>}
          </section>

          <section className="panel">
            <h2 className="panel-title"><span className="ico"><Keyboard size={18} /></span>{t("sp.text")}</h2>
            <form onSubmit={submit}>
              <textarea className="transcript edit" lang={speechLangKey(vlang)} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000}
                placeholder={busy ? t("sp.transcribing") : t("sp.placeholder")} aria-label={t("sp.text")} data-testid="text-input" />
              <div className="btn-row">
                <button className="btn primary" type="submit" disabled={pipe === "loading" || busy || !text.trim()} data-testid="convert"><Send size={18} />{t("sp.convert")}</button>
                <button className="btn" type="button" onClick={clearAll} disabled={!text && !view.isl}><Eraser size={18} />{t("common.clear")}</button>
              </div>
            </form>
          </section>
        </div>

        <div className="stack">
          <AvatarStage key={avatar.id} model={avatar.file} isl={view.isl} tokenClick={tokenClick} />
          <IslPanel heard={view.heard} english={view.english} isl={view.isl} loading={pipe === "loading"} error={pipeError}
            onSignClick={(i) => setTokenClick((c) => ({ index: i, n: (c?.n || 0) + 1 }))} />
        </div>
      </div>
    </div>
  );
}
