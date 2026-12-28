// SignToSpeech - the reverse pipeline: camera -> hand tracking -> sign recogniser -> sentence -> Kannada -> speech.
import { useSpeechLang, VoiceLangSelect, SPEECH_LANGS, speechLangKey } from "../app/voicelang.jsx";
import { useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Hand, MessageSquareText, Volume2, Copy, Upload, Download, Delete } from "lucide-react";
import { useI18n } from "../app/i18n.jsx";
import { apiFetch, friendlyMessage } from "../app/api.js";
import { startTracker, HAND_CONNECTIONS } from "./tracker.js";
import { frameFeatures, SlotTracker, faceAnchor } from "./features.js";
import { Segmenter } from "./segmenter.js";
import { RollingRecognizer } from "./rolling.js";
import { PauseGate, DEFAULT_PAUSE_MS } from "./pausegate.js";
import { handQuality } from "./handquality.js";
import { confidenceState, CONF_LEVELS } from "./confidence.js";
import CameraAssist from "../components/CameraAssist.jsx";
import SignDashboard from "../components/SignDashboard.jsx";
import CorrectionPanel from "../components/CorrectionPanel.jsx";
import { loadHistory, saveHistory, addEntry, toJSONText, toCSV } from "./history.js";
import { SignRecognizer, resample, REC_PRESETS as REC_PRESETS_ } from "./recognizer.js";
import { SeqModel, combine } from "./seqmodel.js";
import { diag, mark, count } from "./diag.js";
import LabPanel, { loadSavedOptions, loadSavedTests, saveTests } from "./LabPanel.jsx";
import { LetterRecognizer, HoldDetector, LETTER_DEFAULTS } from "./letters.js";

const STORE = "isl-bridge-fewshot-v1";
const SPELL_IDLE_MS = 4000; // stop signing for this long = the spelled word is finished
const LSTORE = "isl-bridge-letters-user-v1";

function loadModel() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) return SignRecognizer.fromJSON(JSON.parse(raw));
  } catch { /* ignore */ }
  return new SignRecognizer();
}

async function postJson(path, body) {
  const res = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error((Array.isArray(j.detail) ? j.detail.map((d) => d.msg).join("; ") : j.detail) || `Server error (${res.status})`);
  }
  return res;
}

const CONF_KEYS = { confirmed: "sg.conf.confirmed", tentative: "sg.conf.tentative", unclear: "sg.conf.unclear" };
function ConfBadge({ result, t }) {
  const c = confidenceState(result);
  if (c.state === "none") return null;
  return <span className={`conf conf-${c.state}`} data-testid="conf" title={t("sg.conf.hint")}>{c.percent}% · {t(CONF_KEYS[c.state])}</span>;
}
function downloadText(name, text, type) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
}

export default function SignToSpeech({ onSentence } = {}) {
  const { t } = useI18n();
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState("");
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const faceRef = useRef(null);
  const [overlay, setOverlay] = useState(() => { try { return localStorage.getItem("hastavani-overlay") !== "0"; } catch { return true; } });
  const [numbers, setNumbers] = useState(false);
  // v24: hand-to-face distance as a recognition feature (signs made at the forehead / cheek / chin / chest / away from the body)
  const [faceFeat, setFaceFeat] = useState(() => { try { return localStorage.getItem("hastavani-facefeat") !== "0"; } catch { return true; } });
  const faceFeatRef = useRef(faceFeat); faceFeatRef.current = faceFeat;
  const faceAnchorRef = useRef(null);                  // {a: anchor|null, t: time}
  // v24: give the word as soon as it is recognised with enough confidence (no waiting for the hands to settle)
  const [fastOn, setFastOn] = useState(() => { try { return localStorage.getItem("hastavani-fastaccept") !== "0"; } catch { return true; } });
  const [fastConf, setFastConf] = useState(() => { try { const v = +localStorage.getItem("hastavani-fastconf"); return v >= 0.5 && v <= 0.95 ? v : 0.65; } catch { return 0.65; } });
  const fastRef = useRef({ on: fastOn, conf: fastConf }); fastRef.current = { on: fastOn, conf: fastConf };
  const earlyRef = useRef({ next: 0, label: null, n: 0 });
  const [faceSeen, setFaceSeen] = useState(false);
  const overlayRef = useRef(overlay), numbersRef = useRef(numbers);
  const faceArg = () => {   // undefined = face feature off (128 numbers, as v22/v23); anchor = face found; null = on but no fresh face (flag 0)
    if (!faceFeatRef.current) return undefined;
    const fa = faceAnchorRef.current;
    return fa && fa.a && performance.now() - fa.t < 900 ? fa.a : null;
  };
  overlayRef.current = overlay; numbersRef.current = numbers;
  const trackerRef = useRef(null);
  const segRef = useRef(new Segmenter());
  const recRef = useRef(loadModel());
  const slotsRef = useRef(new SlotTracker());          // v22: follows the hands frame to frame so a missed hand does not change slots
  const testsRef = useRef(null);                        // v21: real-webcam TEST recordings (kept apart from taught examples), see LabPanel.jsx
  if (testsRef.current === null) testsRef.current = loadSavedTests();
  const [testExpect, setTestExpect] = useState("");     // v21: non-empty = "record the next sign as a test of this label"
  const testExpectRef = useRef(""); testExpectRef.current = testExpect;
  const [diagLast, setDiagLast] = useState(null);
  const [fullPicture, setFullPicture] = useState(true);   // v23: default = whole camera picture (object-fit: contain) so hands/face/upper body are never cropped; untick to fill the panel
  const optsApplied = useRef(false);
  if (!optsApplied.current) { optsApplied.current = true; const so = loadSavedOptions(); if (so?.preset) { try { recRef.current.setOptions({ ...REC_PRESETS_[so.preset], ...(so.extra || {}) }); } catch { /* keep defaults */ } } }
  const teachRef = useRef("");
  const gateRef = useRef(new PauseGate(DEFAULT_PAUSE_MS));
  const [pauseSec, setPauseSec] = useState(DEFAULT_PAUSE_MS / 1000);
  const [outLang, setOutLang] = useSpeechLang(); // Kannada (default), English, Hindi, Tamil or Telugu; shared with the Speech to ISL page
    const [pauseLeft, setPauseLeft] = useState(0);
  const [teachTarget, setTeachTarget] = useState(3);
  const teachDone = useRef(0);
  const tokensRef = useRef([]);
  const [camera, setCamera] = useState("off"); // off | starting | on | error
  const [error, setError] = useState("");
  const [handIssue, setHandIssue] = useState(null); // null | "cut" | "small" | "weak": why the camera hand may not be read well
  const qualityRef = useRef({ ok: true, blocking: false, issue: null });
  const [handsSeen, setHandsSeen] = useState(0);
  const [history, setHistory] = useState(() => loadHistory());
  const [banks, setBanks] = useState([]);              // loaded vocabulary files: {file, words, sources}
  const [vocabQ, setVocabQ] = useState("");
  const seqRef = useRef(null);                          // optional BiLSTM (public/recogniser/seqmodel.json), trained with tools/train_sequence.py
  const [seqInfo, setSeqInfo] = useState(null);
  const [engine, setEngine] = useState("auto");         // auto = BiLSTM + KNN/DTW together when a model is present, dtw = KNN/DTW only
  const engineRef = useRef("auto");
  useEffect(() => { engineRef.current = engine; }, [engine]);
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch("/recogniser/seqmodel.json"); if (!r.ok) return;
        const m = new SeqModel(await r.json());
        seqRef.current = m; setSeqInfo({ type: m.type, words: m.labels.length, calibrated: !!m.j.meta?.threshold_calibrated_on_unknown_words, threshold: m.threshold });
      } catch { /* no model, or an incompatible one: the KNN/DTW matcher keeps working */ }
    })();
  }, []);
  const rollRef = useRef(new RollingRecognizer((fr) => recogniseRef.current(fr)));
  const recogniseRef = useRef(() => null);
  const [rolling, setRolling] = useState(false);       // continuous mode (no pause needed between signs)
  const rollingOn = useRef(false);
  useEffect(() => { rollingOn.current = rolling; rollRef.current.reset(); segRef.current.reset(); }, [rolling]);
  useEffect(() => {   // face distance on/off: the recogniser only uses the face block when it is on; taught examples are never touched
    recRef.current.setOptions({ faceGain: faceFeat ? 1.2 : 0 });
    segRef.current.reset(); rollRef.current.reset();
    if (!faceFeat) faceAnchorRef.current = null;
    try { localStorage.setItem("hastavani-facefeat", faceFeat ? "1" : "0"); } catch { /* ignore */ }
  }, [faceFeat]);
  useEffect(() => { try { localStorage.setItem("hastavani-fastaccept", fastOn ? "1" : "0"); localStorage.setItem("hastavani-fastconf", String(fastConf)); } catch { /* ignore */ } }, [fastOn, fastConf]);
  const confAcc = useRef([]);                          // confidences of the words added since the sentence was last made/cleared
  const [practice, setPractice] = useState({ on: false, target: "", score: 0, tries: 0, msg: "" });
  const practiceRef = useRef({ on: false, target: "", score: 0, tries: 0, msg: "" });
  const [segState, setSegState] = useState("waiting");
  const trackStatsRef = useRef(null);
  const [trackStats, setTrackStatsRaw] = useState(null);
  const setTrackStats = (v) => { trackStatsRef.current = v; setTrackStatsRaw(v); };
  const [camProblem, setCamProblem] = useState("");         // v20: "ended" | "stalled" when the camera stops delivering pictures
  const [alike, setAlike] = useState(null);                 // v20: pairs of taught signs that look alike (null = not asked yet)
  const [flash, setFlash] = useState(0);                    // v20: bumps on every accepted sign -> green "recognised" flash
  const [fastModel, setFastModel] = useState(() => { try { return localStorage.getItem("hastavani-fast") === "1"; } catch { return false; } });
  const [teachLabel, setTeachLabel] = useState("");
  const [labels, setLabels] = useState(recRef.current.labels());
  const [tokens, setTokens] = useState([]);
  const [last, setLast] = useState(null);
  const [bankN, setBankN] = useState(0);            // words from the built-in bank (public/recogniser/bank.json), 0 = none
  const lastSegRef = useRef(null);                  // the last sign that was NOT recognised (so a suggestion can be learned)
  const [autoFinish, setAutoFinish] = useState(0);  // seconds without hands after which the sentence is made automatically (0 = off)
  const activityRef = useRef(performance.now());
  const [result, setResult] = useState(null); // {english, kannada, method}
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [speakMsg, setSpeakMsg] = useState("");
  const [autoSpeak, setAutoSpeak] = useState(false);
  const audioRef = useRef(null);
  const busyRef = useRef(false);
  const madeFor = useRef("");
  const makeSentenceRef = useRef(null);
  // ---- letters (fingerspelling) mode
  const [mode, setMode] = useState("words"); // words | letters
  const modeRef = useRef("words");
  const letterRec = useRef(new LetterRecognizer());
  const hold = useRef(new HoldDetector(LETTER_DEFAULTS.stableFrames));
  const spellRef = useRef("");
  const [spelling, setSpelling] = useState("");
  const [letterInfo, setLetterInfo] = useState(null); // live guess
  const [letterMeta, setLetterMeta] = useState({ loaded: false, letters: [], missing: [], error: "" });
  const [letterTeach, setLetterTeach] = useState("");
  const letterTeachRef = useRef("");
  const lastHands = useRef([]);
  // unknown signs are spelled instead of ignored
  const [spellUnknown, setSpellUnknown] = useState(false);   // v22: off by default - a sign that is not recognised no longer throws the page into letters mode
  const spellUnknownRef = useRef(false);
  const unknownFlow = useRef(false);   // letters mode was opened because a sign was not recognised
  const lastLetterAt = useRef(0);
  const [spellNote, setSpellNote] = useState("");
  // guided letter teaching with the chart pictures
  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const [guide, setGuide] = useState({ on: false, i: 0, per: 2 });
  const guideRef = useRef({ on: false, i: 0, per: 2, done: 0 });

  const refreshLabels = () => {
    setLabels(recRef.current.labels());
    try { localStorage.setItem(STORE, JSON.stringify(recRef.current.toJSON())); } catch { /* storage may be blocked */ }
  };
  useEffect(() => { teachRef.current = teachLabel; teachDone.current = 0; }, [teachLabel]);
  useEffect(() => { gateRef.current.pauseMs = pauseSec * 1000; if (!pauseSec) gateRef.current.until = 0; }, [pauseSec]);
  useEffect(() => { // countdown shown to the signer; runs on a timer so it does not depend on camera frames
    const id = setInterval(() => { const r = gateRef.current.remaining(performance.now()); setPauseLeft((p) => (r > 0 || p > 0 ? Math.ceil(r / 100) / 10 : p)); }, 100);
    return () => clearInterval(id);
  }, []);
  useEffect(() => { tokensRef.current = tokens; }, [tokens]);
  useEffect(() => { modeRef.current = mode; hold.current.reset(); }, [mode]);
  useEffect(() => { letterTeachRef.current = letterTeach.trim().toUpperCase(); hold.current.reset(); }, [letterTeach]);
  useEffect(() => { spellRef.current = spelling; }, [spelling]);
  useEffect(() => { spellUnknownRef.current = spellUnknown; }, [spellUnknown]);
  useEffect(() => { guideRef.current = { ...guideRef.current, on: guide.on, i: guide.i, per: guide.per }; }, [guide]);
  // a word spelled after an unknown sign is added by itself when the signer stops for a few seconds
  useEffect(() => {
    const id = setInterval(() => {
      if (unknownFlow.current && spellRef.current && performance.now() - lastLetterAt.current > SPELL_IDLE_MS && gateRef.current.open(performance.now())) commitSpelling();
    }, 300);
    return () => clearInterval(id);
  }, []);

  // built-in vocabulary: optional file made from a dataset with tools/npz_to_bank.py; absent = behaves as before
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        // several vocabulary files can be listed in recogniser/manifest.json ({"banks":["bank.json","emergency.json"]}); without it bank.json is used
        let files = ["bank.json"];
        try { const m = await fetch("/recogniser/manifest.json"); if (m.ok) { const mj = await m.json(); if (Array.isArray(mj.banks) && mj.banks.length) files = mj.banks.filter((f) => /^[\w.-]+\.json$/.test(f)); } } catch { /* no manifest */ }
        const loaded = [];
        for (const f of files) {
          try {
            const r = await fetch("/recogniser/" + f);
            if (!r.ok) continue;
            const j = await r.json();
            if (j?.format !== "isl-bridge-fewshot-v1") continue;
            const sj = SignRecognizer.fromJSON(j);
            recRef.current.addBank(sj);
            loaded.push({ file: f, words: [...sj.samples.keys()], sources: j.meta?.sources || [], created: j.meta?.created || "" });
          } catch { /* a missing or broken file must not stop the others */ }
        }
        if (!dead) { setBankN(recRef.current.bankLabels().length); setBanks(loaded); }
      } catch { /* no bank: fine */ }
    })();
    return () => { dead = true; };
  }, []);

  // reference letters (from the photos) + the user's own examples
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch("/letters/isl_letters_reference.json");
        if (!r.ok) throw new Error("reference letters file not found");
        const j = await r.json();
        const rec = LetterRecognizer.fromJSON(j);
        try {
          const raw = localStorage.getItem(LSTORE);
          if (raw) { const u = LetterRecognizer.fromJSON(JSON.parse(raw)); rec.refs.push(...u.refs); if (u.calibration) rec.calibrate(u.calibration); }
        } catch { /* ignore */ }
        letterRec.current = rec;
        setLetterMeta({ loaded: true, letters: rec.letters(), missing: j.meta?.letters_without_reference || [], error: "" });
      } catch (e) {
        setLetterMeta({ loaded: false, letters: [], missing: [], error: String(e.message || e) });
      }
    })();
  }, []);
  async function importLetters(e) {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const add = LetterRecognizer.fromJSON(JSON.parse(await file.text()));
      add.refs.forEach((r) => { r.source = "user"; }); // stored in this browser like your own examples
      letterRec.current.merge(add);
      saveUserLetters(); setLetterMeta((m) => ({ ...m, letters: letterRec.current.letters() })); setError("");
      setLast({ kind: "imported-letters", n: add.refs.length });
    } catch (err) { setError(t("sg.err.file") + " " + err.message); }
    e.target.value = "";
  }
  const saveUserLetters = () => {
    const only = new LetterRecognizer();
    only.refs = letterRec.current.refs.filter((r) => r.source === "user");
    only.calibration = letterRec.current.calibration;
    try { localStorage.setItem(LSTORE, JSON.stringify(only.toJSON())); } catch { /* ignore */ }
    setLetterMeta((m) => ({ ...m, letters: letterRec.current.letters() }));
  };

  // one video frame in letters mode: guess the letter; a letter is typed when the same guess is held steadily
  function onLetterFrame(hands) {
    lastHands.current = hands;
    const now = performance.now();
    if (!gateRef.current.open(now)) { hold.current.reset(); setLetterInfo(null); return; } // pause after each letter: ignore the camera
    if (qualityRef.current.blocking) { // hand too small or partly outside the picture: do not guess a letter and do not store a bad example
      hold.current.reset(); setLetterInfo({ accepted: false, reason: t(qualityRef.current.issue === "cut" ? "sg.hint.cut" : "sg.hint.small"), ranked: [] }); return;
    }
    const teach = letterTeachRef.current;
    if (teach) {
      const fired = hold.current.feed(hands.length ? teach : null);
      setLetterInfo(hands.length ? { teaching: teach } : null);
      if (fired) {
        letterRec.current.add(teach, hands, "user");
        saveUserLetters();
        setLast({ kind: "taught-letter", label: teach, n: letterRec.current.count(teach) });
        gateRef.current.trigger(now);
        const g = guideRef.current;
        if (g.on) { // guided teaching: next letter after enough examples
          g.done += 1;
          if (g.done >= g.per) {
            g.done = 0;
            const ni = g.i + 1;
            if (ni >= LETTERS.length) { guideRef.current = { ...g, on: false }; setGuide((x) => ({ ...x, on: false })); setLetterTeach(""); }
            else { guideRef.current = { ...g, i: ni }; setGuide((x) => ({ ...x, i: ni })); setLetterTeach(LETTERS[ni]); }
          }
        }
      }
      return;
    }
    const p = letterRec.current.predictStream(hands);
    setLetterInfo(hands.length ? p : null);
    const fired = hold.current.feed(p.accepted ? p.letter : null, hands.length > 0);
    if (fired && practiceRef.current.on) { judgePractice(fired); gateRef.current.trigger(now); return; }
    if (fired) { setSpelling((x) => x + fired); spellRef.current += fired; lastLetterAt.current = now; gateRef.current.trigger(now); }
  }

  // practice: the app shows a letter (chart picture); you make it; it says whether the camera read the same letter
  function nextPracticeLetter(prev) {
    const pool = letterRec.current.letters().filter((l) => l !== prev);
    return pool[Math.floor(Math.random() * pool.length)] || prev || "A";
  }
  function setPractice2(v) { practiceRef.current = v; setPractice(v); }
  function startPractice() {
    if (!letterRec.current.letters().length) return;
    stopGuide(); setLetterTeach("");
    setPractice2({ on: true, target: nextPracticeLetter(""), score: 0, tries: 0, msg: "" });
  }
  function stopPractice() { setPractice2({ ...practiceRef.current, on: false, msg: "" }); }
  function judgePractice(letter) {
    const pr = practiceRef.current, ok = letter === pr.target;
    setPractice2({ on: true, target: ok ? nextPracticeLetter(pr.target) : pr.target, score: pr.score + (ok ? 1 : 0), tries: pr.tries + 1,
      msg: ok ? "ok" : "no:" + letter });
  }

  // the spelled letters become one word in the sentence (and we go back to word mode if we came here for an unknown sign)
  function commitSpelling() {
    const w = spellRef.current.trim().toLowerCase();
    if (!w) return;
    tokensRef.current = [...tokensRef.current, w];
    setTokens((a) => [...a, w]); setSpelling(""); spellRef.current = "";
    if (unknownFlow.current) {
      unknownFlow.current = false; modeRef.current = "words"; setMode("words");
      setSpellNote(t("sg.note.spelled", { w: w.toUpperCase(), n: teachTarget }));
    }
    gateRef.current.trigger(performance.now());
  }
  function startGuide() {
    guideRef.current = { on: true, i: 0, per: guide.per, done: 0 };
    setGuide((g) => ({ ...g, on: true, i: 0 })); setLetterTeach(LETTERS[0]);
  }
  function stopGuide() { guideRef.current = { ...guideRef.current, on: false, done: 0 }; setGuide((g) => ({ ...g, on: false })); setLetterTeach(""); }
  function skipGuide(d) {
    const ni = Math.max(0, Math.min(LETTERS.length - 1, guideRef.current.i + d));
    guideRef.current = { ...guideRef.current, i: ni, done: 0 }; setGuide((g) => ({ ...g, i: ni })); setLetterTeach(LETTERS[ni]);
  }

  // the recognisers' answer for one sign: KNN/DTW alone, or combined with the trained sequence model when one is loaded
  function recognise(frames) {
    let p = recRef.current.predict(frames);
    if (seqRef.current && engineRef.current === "auto") {
      try { p = combine(seqRef.current.predict(resample(frames, 16)), p, new Set(recRef.current.labels())); } catch { /* keep the DTW answer */ }
    }
    return p;
  }

  // continuous mode: a word was confirmed by several agreeing windows in a row
  function onRollingWord(r) {
    const p = r.prediction;
    setLast({ kind: "predicted", frames: r.frames.length, ...p });
    lastSegRef.current = null;
    activityRef.current = performance.now();
    tokensRef.current = [...tokensRef.current, p.label]; setTokens((a) => [...a, p.label]); confAcc.current.push(p.confidence ?? 1); setSpellNote(""); setFlash((n) => n + 1);
    gateRef.current.trigger(performance.now() - 1500); // keeps the auto-finish timer going without freezing the camera
  }

  // one sign finished: either store it as an example (teach mode) or recognise it
  function onSegment(frames, info, pre) {
    const exp = testExpectRef.current.trim().toLowerCase();
    if (exp) { // v21 test lab: store this sign as a TEST recording of `exp` (never taught) together with its live timings
      const t0 = performance.now(), p = recRef.current.predict(frames), t1 = performance.now();
      const st = trackStatsRef.current || {};
      testsRef.current.push({ expected: exp, frames: resample(frames, 16), meta: { totalMs: info ? t1 - info.motionEndT : null, waitMs: info ? info.emitT - info.motionEndT : null, recMs: t1 - t0, fps: info?.fps, camFps: st.camFps, droppedFrames: st.dropped, inferMs: st.ms, liveAnswer: p.accepted ? p.label : null } });
      saveTests(testsRef.current);
      setLast({ kind: "predicted", frames: frames.length, ms: Math.round(t1 - t0), ...p });
      setFlash((n) => n + 1);
      return;
    }
    const lab = teachRef.current.trim().toLowerCase();
    if (lab) {
      recRef.current.addSample(lab, frames);
      refreshLabels();
      setLast({ kind: "taught", label: lab, frames: frames.length, n: recRef.current.count(lab) });
      gateRef.current.trigger(performance.now());
      teachDone.current += 1;
      if (teachTarget > 0 && teachDone.current >= teachTarget) setTeachLabel(""); // enough examples: back to recognising
      return;
    }
    const t0 = performance.now();
    const p = pre ?? recognise(frames);   // v24: an early (fast-accept) sign was already recognised on exactly these frames
    const t1 = performance.now();
    setLast({ kind: "predicted", frames: frames.length, ms: Math.round(t1 - t0), ...p });
    if (diag.enabled) {
      mark("recognition", t1 - t0); count("signs"); count(p.accepted ? "accepted" : "rejected");
      if (info) { mark("wait after hand stopped", info.emitT - info.motionEndT); mark("hand stopped → result", t1 - info.motionEndT); }
      let why = null; try { why = recRef.current.explain(frames); } catch { /* optional */ }
      setDiagLast({ ...(why || {}), accepted: p.accepted, label: p.label, frames: frames.length, recMs: t1 - t0, waitMs: info ? info.emitT - info.motionEndT : null, totalMs: info ? t1 - info.motionEndT : null, fps: info?.fps });
    }
    lastSegRef.current = p.accepted ? null : frames;
    activityRef.current = performance.now();
    if (p.accepted) { tokensRef.current = [...tokensRef.current, p.label]; setTokens((a) => [...a, p.label]); confAcc.current.push(p.confidence ?? 1); gateRef.current.trigger(performance.now()); setSpellNote(""); setFlash((n) => n + 1); }
    else if (spellUnknownRef.current) { // never ignore a sign it does not know: ask for the spelling
      unknownFlow.current = true; modeRef.current = "letters"; setMode("letters"); hold.current.reset();
      spellRef.current = ""; setSpelling(""); lastLetterAt.current = performance.now();
      setSpellNote(t("sg.note.newsign"));
      gateRef.current.trigger(performance.now());
    }
  }

  // v24 FAST ACCEPT: while a sign is still being made, look at what has been seen so far every ~120 ms.  When the same word is accepted twice in a row
  // (all the normal accept tests passed) with confidence >= the chosen level, it is given at once; the segmenter then waits for the hands to be still once.
  function maybeEarly(now) {
    const F = fastRef.current, seg = segRef.current, E = earlyRef.current;
    if (!F.on || !seg.active || teachRef.current.trim() || testExpectRef.current.trim() || now < E.next) return;
    if (seg.frames.length < 8 || now - seg.startT < 450) return;
    const t0 = performance.now();
    const p = recognise(seg.frames);
    E.next = now + Math.max(120, 3 * (performance.now() - t0));   // never spend more than ~1/4 of the time on checking
    if (p && p.accepted && p.label && (p.confidence ?? 0) >= F.conf) { E.n = E.label === p.label ? E.n + 1 : 1; E.label = p.label; } else { E.n = 0; E.label = null; }
    if (E.n >= 2) {
      E.n = 0; E.label = null;
      const fr = seg.emitNow(now);
      setSegState(seg.state);
      if (fr) onSegment(fr, seg.info, p);
    }
  }

  function onFrame({ hands, t: capT, captureT, doneT, inferMs }) {
    const D = diag.enabled;
    if (D) { count("frames"); if (hands.length) count("handFrames"); if (captureT != null) mark("capture→landmarks", doneT - captureT); if (inferMs != null) mark("MediaPipe inference", inferMs); }
    const tf0 = D ? performance.now() : 0;
    setHandsSeen(hands.length);
    const q = handQuality(hands); qualityRef.current = q;
    setHandIssue((prev) => (prev === q.issue ? prev : q.issue));
    if (hands.length) activityRef.current = performance.now();
    if (modeRef.current === "letters") { onLetterFrame(hands); drawHands(hands); return; }
    const now = capT ?? performance.now();   // v21: the picture's capture time (same clock as performance.now())
    if (rollingOn.current && !teachRef.current.trim()) {
      const r = rollRef.current.feed(frameFeatures(hands, slotsRef.current, faceArg()), now);
      if (r) onRollingWord(r);
      drawHands(hands);
      return;
    }
    if (!gateRef.current.open(now)) { // pause after a recognised sign: ignore the camera, show a countdown
      segRef.current.block(frameFeatures(hands, slotsRef.current, faceArg()));
      drawHands(hands);
      return;
    }
    const f = frameFeatures(hands, slotsRef.current, faceArg());
    if (D) mark("features", performance.now() - tf0);
    const ts0 = D ? performance.now() : 0;
    const seg = segRef.current.feed(f, now);
    if (D) { mark("segmentation (per frame)", performance.now() - ts0); diag.seg = { state: segRef.current.state, fps: segRef.current.fps }; }
    setSegState(segRef.current.state);
    if (seg) { earlyRef.current.n = 0; earlyRef.current.label = null; onSegment(seg, segRef.current.info); } else maybeEarly(now);
    drawHands(hands);
  }
  recogniseRef.current = recognise;
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  function drawHands(hands) {
    const c = canvasRef.current, v = videoRef.current;
    if (!c || !v) return;
    const W = v.videoWidth || 640, H = v.videoHeight || 480;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }   // v21: resizing a canvas every frame forces a reallocation
    const g = c.getContext("2d");
    g.clearRect(0, 0, c.width, c.height);
    const show = overlayRef.current;
    // face mesh (yellow net, cyan points): only SHOWN, not used to recognise signs
    const fl = show ? faceRef.current : null;
    if (fl && window.FACEMESH_TESSELATION) {
      g.lineWidth = 0.7; g.strokeStyle = "rgba(255,214,0,0.75)"; g.beginPath();
      for (const [a, b] of window.FACEMESH_TESSELATION) { g.moveTo(fl[a].x * c.width, fl[a].y * c.height); g.lineTo(fl[b].x * c.width, fl[b].y * c.height); }
      g.stroke();
      g.fillStyle = "#00e5ff";
      for (let i = 0; i < fl.length; i += 2) { g.beginPath(); g.arc(fl[i].x * c.width, fl[i].y * c.height, 1.3, 0, 6.3); g.fill(); }
    }
    // hands: green bones, red joints (numbered 0-20 when asked), like the MediaPipe hand picture
    for (const h of hands) {
      g.lineWidth = 3; g.strokeStyle = show ? "#22e03a" : (h.label === "Left" ? "#2a7de1" : "#e1572a");
      for (const [a, b] of HAND_CONNECTIONS) {
        g.beginPath();
        g.moveTo(h.landmarks[a].x * c.width, h.landmarks[a].y * c.height);
        g.lineTo(h.landmarks[b].x * c.width, h.landmarks[b].y * c.height);
        g.stroke();
      }
      if (show) {
        g.font = "bold 12px sans-serif"; g.textAlign = "left";
        h.landmarks.forEach((pt, i) => {
          g.fillStyle = "#e11d1d"; g.beginPath(); g.arc(pt.x * c.width, pt.y * c.height, 4.5, 0, 6.3); g.fill();
          g.strokeStyle = "#fff"; g.lineWidth = 1; g.stroke();
          if (numbersRef.current) { g.fillStyle = "#fff"; g.strokeStyle = "#000"; g.lineWidth = 3; g.strokeText(String(i), pt.x * c.width + 6, pt.y * c.height - 4); g.fillText(String(i), pt.x * c.width + 6, pt.y * c.height - 4); }
        });
      }
    }
  }

  async function cameraOn() {
    setError(""); setCamera("starting");
    try {
      segRef.current.reset();
      const stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId }, width: 640, height: 480 } : { width: 640, height: 480, facingMode: "user" }, audio: false });
      setCamProblem(""); setTrackStats(null);
      trackerRef.current = await startTracker(videoRef.current, (f) => onFrameRef.current(f), { stream, modelComplexity: fastModel ? 0 : 1, onStats: setTrackStats, onInterrupt: (why) => setCamProblem(why), onFace: (l) => { faceRef.current = l; const v = videoRef.current; faceAnchorRef.current = { a: faceAnchor(l, v && v.videoWidth ? v.videoWidth / v.videoHeight : 4 / 3), t: performance.now() }; setFaceSeen((p) => (p === !!l ? p : !!l)); }, faceEnabled: () => overlayRef.current || faceFeatRef.current });
      setCamera("on");
      try { const all = await navigator.mediaDevices.enumerateDevices(); setDevices(all.filter((d) => d.kind === "videoinput")); } catch { /* labels may be hidden */ }
    } catch (e) {
      setCamera("error");
      setError(e.name === "NotAllowedError" ? t("sg.err.camdenied") : friendlyMessage(e, t));
    }
  }
  function cameraOff() {
    trackerRef.current?.stop(); trackerRef.current = null; setCamera("off"); setHandsSeen(0);
  }
  useEffect(() => () => trackerRef.current?.stop(), []);

  // test hook: lets the automated test feed hand frames without a camera
  useEffect(() => {
    window.__sign2speech = {
      feed: (hands, tMs) => {
        if (rollingOn.current && !teachRef.current.trim()) { const r = rollRef.current.feed(frameFeatures(hands, slotsRef.current, faceArg()), tMs); if (r) onRollingWord(r); return; }
        if (!gateRef.current.open(performance.now())) { segRef.current.block(frameFeatures(hands, slotsRef.current, faceArg())); return; }
        const f = frameFeatures(hands, slotsRef.current, faceArg());
        const seg = segRef.current.feed(f, tMs);
        if (seg) { earlyRef.current.n = 0; earlyRef.current.label = null; onSegment(seg, segRef.current.info); } else maybeEarly(tMs);
      },
      feedLetters: (hands) => onLetterFrame(hands),
      setFace: (a) => { faceAnchorRef.current = a ? { a, t: performance.now() } : null; },   // v24 test hook: pretend a face anchor was found
      faceInfo: () => ({ on: faceFeatRef.current, anchor: faceAnchorRef.current?.a ?? null, ageMs: faceAnchorRef.current ? performance.now() - faceAnchorRef.current.t : null }),
      fast: () => ({ ...fastRef.current }),
      startGuide: () => startGuide(),
      guide: () => ({ ...guideRef.current, teach: letterTeachRef.current }),
      mode: () => modeRef.current,
      spelling: () => spellRef.current,
      tokens: () => tokensRef.current,
      addToken: (w) => { tokensRef.current = [...tokensRef.current, w]; setTokens((a) => [...a, w]); },   // test hook: add a recognised word without a camera
      startPractice: () => startPractice(),
      practice: () => practiceRef.current,
      history: () => history,
      labels: () => recRef.current.labels(),
    };
  });

  // "did you mean ...": the user taps the right word; it is added and the sign is learned as one more example of it
  function pickSuggestion(label) {
    const seg = lastSegRef.current;
    if (seg) { recRef.current.addSample(label, seg); lastSegRef.current = null; refreshLabels(); }
    tokensRef.current = [...tokensRef.current, label]; setTokens((a) => [...a, label]);
    setLast({ kind: "picked", label }); activityRef.current = performance.now();
  }

  // auto-finish: when the signer lowers their hands for a while the sentence is made (and spoken if auto-speak is on)
  useEffect(() => {
    if (!autoFinish) return undefined;
    const id = setInterval(() => {
      if (tokensRef.current.length && !busyRef.current && performance.now() - activityRef.current > autoFinish * 1000 && !madeFor.current.startsWith(tokensRef.current.join("|") + "#")) {
        makeSentenceRef.current?.();
      }
    }, 400);
    return () => clearInterval(id);
  }, [autoFinish]);

  async function makeSentence() {
    if (!tokens.length) return;
    setBusy("sentence"); setError(""); setSpeakMsg("");
    madeFor.current = tokens.join("|") + "#";
    try {
      const res = await postJson("/api/sign2speech", { tokens, language: outLang });
      const j = await res.json();
      setResult(j);
      const cs = confAcc.current; confAcc.current = [];
      setHistory((h) => { const n = addEntry(h, { tokens, english: j.english, kannada: j.translation || j.kannada, language: j.language || outLang,
        minConfidence: cs.length ? +Math.min(...cs).toFixed(2) : null, avgConfidence: cs.length ? +(cs.reduce((a, b) => a + b, 0) / cs.length).toFixed(2) : null }); saveHistory(n); return n; });
      onSentence?.({ tokens, english: j.english, kannada: j.translation || j.kannada });
      // a sentence that contains a low-confidence sign is never spoken automatically: the person checks and presses Speak
      if (autoSpeak && !cs.some((c) => c < CONF_LEVELS.tentative)) speak(j.translation || j.kannada);
      else if (autoSpeak) setSpeakMsg(t("sg.lowconf"));
    } catch (e) { setError(friendlyMessage(e, t)); setResult(null); }
    finally { setBusy(""); }
  }

  async function speak(text, language) {
    const txt = text || result?.translation || result?.kannada;
    const lang = language || result?.language || outLang;
    if (!txt) return;
    setBusy("speak"); setSpeakMsg("");
    try {
      const res = await postJson("/api/speak", { text: txt, language: lang });
      const url = URL.createObjectURL(await res.blob());
      if (audioRef.current) { audioRef.current.src = url; await audioRef.current.play(); }
      setSpeakMsg(t("sg.msg.playing"));
    } catch (e) {
      // fall back to the browser's own voices if the server voice is unavailable
      if ("speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(txt); u.lang = lang;
        const has = speechSynthesis.getVoices().some((v) => v.lang?.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
        speechSynthesis.speak(u);
        setSpeakMsg(t("sg.msg.fallback", { e: friendlyMessage(e, t) }) + (has ? "" : " " + t("sg.msg.novoice")));
      } else setSpeakMsg(t("sg.msg.fail", { e: friendlyMessage(e, t) }));
    } finally { setBusy(""); }
  }

  function exportModel() {
    const blob = new Blob([JSON.stringify(recRef.current.toJSON())], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "my-signs.json"; a.click();
  }
  async function importModel(e) {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const added = recRef.current.merge(SignRecognizer.fromJSON(JSON.parse(await file.text())));
      refreshLabels(); setError(""); setLast({ kind: "imported", n: added });
    }
    catch (err) { setError(t("sg.err.file") + " " + err.message); }
    e.target.value = "";
  }

  busyRef.current = busy;
  makeSentenceRef.current = makeSentence;
  const teaching = teachLabel.trim() !== "";
  const outName = t(`lang.${speechLangKey(result?.language || outLang)}`);
  return (
    <div className="workspace s2s-layout">
      <div className="stack">
        <section className="panel">
          <h2 className="panel-title"><span className="ico"><Camera size={18} /></span>{t("sg.camera")}<span className="spacer" />
            <span className={`pill ${camera === "on" ? "good" : "wait"}`}>{camera === "on" ? t("sg.cam.on") : t("sg.cam.off")}</span></h2>
          <p className="muted small">{t("sg.intro")}</p>
          <div className={`cam-wrap${fullPicture ? " contain" : ""}`} data-testid="cam-wrap">
            <video ref={videoRef} playsInline muted className="cam" data-testid="cam" />
            <canvas ref={canvasRef} className="cam-overlay" />
            {camera !== "on" && <div className="stage-msg">{camera === "starting" ? t("sg.cam.starting") : t("sg.cam.msgoff")}</div>}
          </div>
          <div className="controls">
            {camera === "on" ? <button className="btn" onClick={cameraOff}><CameraOff size={18} />{t("sg.cam.turnoff")}</button>
              : <button className="btn primary" onClick={cameraOn} disabled={camera === "starting"}><Camera size={18} />{t("sg.cam.turnon")}</button>}
            {devices.length > 1 && (
              <label>{t("sg.cam.device")} <select value={deviceId} onChange={(e) => setDeviceId(e.target.value)} disabled={camera === "on"}>
                {devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}</select></label>
            )}
          </div>
          <div className="overlay-ctl small" data-testid="overlay-ctl">
            <label><input type="checkbox" checked={overlay} data-testid="overlay-toggle" onChange={(e) => { setOverlay(e.target.checked); if (!e.target.checked) faceRef.current = null; try { localStorage.setItem("hastavani-overlay", e.target.checked ? "1" : "0"); } catch { /* ignore */ } }} /> {t("ov.show")}</label>
            <label><input type="checkbox" checked={numbers} disabled={!overlay} data-testid="numbers-toggle" onChange={(e) => setNumbers(e.target.checked)} /> {t("ov.numbers")}</label>
            {camera === "on" && overlay && <span className="muted" data-testid="face-status">{faceSeen ? t("ov.face.yes") : t("ov.face.no")}</span>}
          </div>
          <div className="overlay-ctl small" data-testid="v24-ctl">
            <label><input type="checkbox" checked={faceFeat} data-testid="face-feature" onChange={(e) => setFaceFeat(e.target.checked)} /> {t("sg.facedist")}</label>
            {camera === "on" && faceFeat && <span className={faceSeen ? "ok-note-inline" : "muted"} data-testid="face-feature-status">{faceSeen ? t("ov.face.yes") : t("sg.facedist.none")}</span>}
            <label><input type="checkbox" checked={fastOn} data-testid="fast-accept" onChange={(e) => setFastOn(e.target.checked)} /> {t("sg.fast")}</label>
            <select value={fastConf} disabled={!fastOn} data-testid="fast-conf" aria-label={t("sg.fast")} onChange={(e) => setFastConf(+e.target.value)}>
              {[0.6, 0.65, 0.7, 0.75, 0.8, 0.9].map((v) => <option key={v} value={v}>{Math.round(v * 100)}%</option>)}
            </select>
          </div>
          <label className="small" style={{ display: "block" }}><input type="checkbox" checked={fullPicture} data-testid="full-picture" onChange={(e) => setFullPicture(e.target.checked)} /> Show the whole camera picture (nothing cropped)</label>
          <label className="small" style={{ display: "block" }}><input type="checkbox" checked={fastModel} data-testid="fast-model" onChange={(e) => { setFastModel(e.target.checked); try { localStorage.setItem("hastavani-fast", e.target.checked ? "1" : "0"); } catch { /* ignore */ } if (camera === "on") setCamProblem(""); }} /> {t("ls.fast")} <span className="muted">{camera === "on" ? t("ls.fast.restart") : ""}</span></label>
          <CameraAssist videoRef={videoRef} camera={camera} handsSeen={handsSeen} handIssue={handIssue} />
          <SignDashboard last={last} />
          <span className="sr-only" data-testid="cam-status">{camera === "on" ? `${t("sg.hands", { n: handsSeen })} · ${segState}` : ""}</span>
          {error && <div className="error" role="alert">{error}</div>}
        </section>

        <section className="panel">
          <h2 className="panel-title"><span className="ico"><Hand size={18} /></span>{t("sg.recog")}</h2>
          <div className="modes" role="tablist">
            <button role="tab" aria-selected={mode === "words"} className={mode === "words" ? "on" : ""} onClick={() => setMode("words")}>{t("sg.mode.words")}</button>
            <button role="tab" aria-selected={mode === "letters"} className={mode === "letters" ? "on" : ""} onClick={() => setMode("letters")} data-testid="mode-letters">{t("sg.mode.letters")}</button>
          </div>
          <div className="controls">
            <label>{t("sg.pause")} <input type="range" min="0" max="5" step="0.5" value={pauseSec} onChange={(e) => setPauseSec(+e.target.value)} data-testid="pause-slider" /> {pauseSec}s</label>
            <label><input type="checkbox" checked={spellUnknown} onChange={(e) => setSpellUnknown(e.target.checked)} data-testid="spell-unknown" /> {t("sg.spellunk")}</label>
          </div>
          <div className={`status-pill ${pauseLeft > 0 ? "got" : ""}`} style={camera === "on" || pauseLeft > 0 ? undefined : { display: "none" }}>
            {pauseLeft > 0 && <span className="pring" style={{ "--p": Math.min(100, (pauseLeft / Math.max(pauseSec, 0.1)) * 100) }} />}
            <span className="pause-note" data-testid="pause-note" aria-live="polite">
              {pauseLeft > 0 ? t("sg.gotit", { s: pauseLeft.toFixed(1) }) : camera === "on" ? (mode === "letters" ? t("sg.readyletter") : t("sg.readysign")) : ""}
            </span>
          </div>
          {camera === "on" && (
            <div className={`live-status ${camProblem ? "bad" : ""}`} data-testid="live-status" role="status">
              <span key={flash} className={flash ? "flash-ok" : ""} data-testid="live-flash">{flash ? "OK" : "•"}</span>
              <span data-testid="live-state">{camProblem ? (camProblem === "ended" ? t("ls.cam.ended") : t("ls.cam.stalled")) : segState === "signing" ? t("ls.signing") : t("ls.waiting")}</span>
              {last?.kind === "predicted" && <span data-testid="live-last">{last.accepted ? <><b>{last.label}</b> {Math.round((last.confidence ?? 0) * 100)}%</> : <span className="muted">{t("ls.unsure")}{last.best ? ` (${last.best} ${Math.round((last.confidence ?? 0) * 100)}%)` : ""}</span>}</span>}
              {trackStats && <span className="muted small" data-testid="live-fps">{trackStats.fps} fps · {trackStats.ms} ms{trackStats.idle ? ` · ${t("ls.idle")}` : ""}</span>}
              {last?.ms != null && <span className="muted small" data-testid="live-ms">{t("ls.match", { ms: last.ms })}</span>}
            </div>
          )}
          {camera === "on" && handIssue && <p className="notice" data-testid="hand-hint" role="status">{handIssue === "cut" ? t("sg.hint.cut") : handIssue === "small" ? t("sg.hint.small") : t("sg.hint.weak")}</p>}
          {spellNote && <p className="notice" data-testid="spell-note">{spellNote}</p>}

          {mode === "letters" && (
            <div className="letters-panel" data-testid="letters-panel">
              {letterMeta.error && <p className="error">{letterMeta.error}</p>}
              <div className="live-letter" data-testid="live-letter">
                {letterInfo?.teaching ? t("sg.l.teaching", { l: letterInfo.teaching })
                  : letterInfo ? (letterInfo.accepted ? <>{t("sg.l.seeing")} <b>{letterInfo.letter}</b> <span className="muted small">({t("sg.distance")} {letterInfo.distance.toFixed(2)})</span> <ConfBadge result={letterInfo} t={t} /></>
                    : <span className="muted">{letterInfo.reason}{letterInfo.best ? `, ${t("sg.nearest")} ${letterInfo.best}` : ""}</span>)
                  : <span className="muted">{t("sg.l.show")}</span>}
                {letterInfo?.ranked?.length > 0 && <span className="muted small" data-testid="letter-candidates"> · {t("sg.closest")}: {letterInfo.ranked.slice(0, 3).map((x) => `${x.letter} ${x.distance.toFixed(2)}`).join(", ")}</span>}
              </div>
              <div className="controls">
                <span className="spelling" data-testid="spelling">{spelling || <span className="muted small">{t("sg.l.here")}</span>}</span>
                <button className="btn sm" onClick={() => setSpelling((x) => x.slice(0, -1))} disabled={!spelling} aria-label={t("sg.l.back")}><Delete size={16} /></button>
                <button className="btn sm primary" onClick={commitSpelling} disabled={!spelling} data-testid="add-word">{t("sg.l.add")}</button>
              </div>
              <div className="guide practice" data-testid="practice">
                <div className="controls">
                  <b>{t("sg.p.title")}</b>
                  {!practice.on ? <button className="btn sm primary" onClick={startPractice} disabled={camera !== "on"} data-testid="practice-start">{t("sg.p.start")}</button>
                    : <button className="btn sm" onClick={stopPractice} data-testid="practice-stop">{t("sg.p.stop")}</button>}
                  {camera !== "on" && !practice.on && <span className="muted small">{t("sg.g.camfirst")}</span>}
                </div>
                {practice.on && (
                  <div className="guide-card">
                    <img src={`/letters/chart/${practice.target}.png`} alt={`${t("sg.g.pic")} ${practice.target}`} width="160" />
                    <div><div className="big-letter" data-testid="practice-target">{practice.target}</div>
                      <p className="small">{t("sg.p.make")}</p>
                      <p className={`small ${practice.msg === "ok" ? "good-text" : ""}`} data-testid="practice-msg" aria-live="polite">
                        {practice.msg === "ok" ? t("sg.p.ok") : practice.msg.startsWith("no:") ? t("sg.p.no", { l: practice.msg.slice(3) }) : ""}</p>
                      <p className="muted small" data-testid="practice-score">{t("sg.p.score", { s: practice.score, n: practice.tries })}</p></div>
                  </div>
                )}
              </div>
              <div className="guide" data-testid="guide">
                <div className="controls">
                  <b>{t("sg.g.title")}</b>
                  {!guide.on ? (<>
                    <label>{t("sg.g.per")} <input type="number" min="1" max="5" value={guide.per} onChange={(e) => setGuide((g) => ({ ...g, per: Math.max(1, +e.target.value || 1) }))} style={{ width: 64 }} data-testid="guide-per" /></label>
                    <button className="btn sm primary" onClick={startGuide} disabled={camera !== "on"} data-testid="guide-start">{t("sg.g.start")}</button>
                    {camera !== "on" && <span className="muted small">{t("sg.g.camfirst")}</span>}
                  </>) : (<>
                    <button className="btn sm" onClick={() => skipGuide(-1)}>◀ {t("sg.g.back")}</button>
                    <button className="btn sm" onClick={() => skipGuide(1)} data-testid="guide-skip">{t("sg.g.skip")} ▶</button>
                    <button className="btn sm" onClick={stopGuide}>{t("av.stop")}</button>
                  </>)}
                </div>
                {guide.on && (
                  <div className="guide-card" data-testid="guide-card">
                    <img src={`/letters/chart/${LETTERS[guide.i]}.png`} alt={`${t("sg.g.pic")} ${LETTERS[guide.i]}`} width="200" />
                    <div><div className="big-letter">{LETTERS[guide.i]}</div>
                      <div className="muted small">{t("sg.g.how", { d: guideRef.current.done, p: guide.per, i: guide.i + 1 })}</div></div>
                  </div>
                )}
              </div>
              <div className="controls">
                <input value={letterTeach} onChange={(e) => setLetterTeach(e.target.value.slice(0, 1))} placeholder={t("sg.l.ph")} maxLength={1} style={{ width: 90 }} data-testid="letter-teach" aria-label={t("sg.l.ph")} />
                {letterTeach.trim() && <span className="muted small">{t("sg.l.teachon", { l: letterTeach.trim().toUpperCase() })}</span>}
              </div>
              <div className="controls">
                <label className="btn sm filebtn"><Upload size={16} />{t("sg.l.import")} <input type="file" accept="application/json" onChange={importLetters} hidden data-testid="import-letters" /></label>
                {last?.kind === "imported-letters" && <span className="muted small" data-testid="letters-imported">{t("sg.imported", { n: last.n })}</span>}
              </div>
              <div className="chips">
                {letterMeta.letters.map((l) => <span key={l} className="chip play-sign">{l}<span className="n">{letterRec.current.count(l)}×</span></span>)}
              </div>
              <button className="btn sm" onClick={() => { letterRec.current.refs = letterRec.current.refs.filter((r) => r.source !== "user"); saveUserLetters(); }}>{t("sg.l.remove")}</button>
            </div>
          )}

          {mode === "words" && (<div className="teach">
            <h3>{t("sg.w.title")}</h3>
            <div className="controls">
              <input list="s2s-labels" value={teachLabel} onChange={(e) => setTeachLabel(e.target.value)} placeholder={t("sg.w.ph")} data-testid="teach-input" aria-label={t("sg.w.ph")} style={{ maxWidth: "16rem" }} />
              <datalist id="s2s-labels">{labels.map((l) => <option key={l} value={l} />)}</datalist>
              <span className="muted small">{teaching ? t("sg.w.on", { w: teachLabel.trim().toLowerCase() }) : t("sg.w.off")}</span>
            </div>
            <div className="controls">
              <label>{t("sg.w.target")} <input type="number" min="0" max="10" value={teachTarget} onChange={(e) => setTeachTarget(+e.target.value)} style={{ width: 72 }} data-testid="teach-target" /> </label>
            </div>
            <div className="chips">
              {labels.length === 0 && <span className="muted small">{t("sg.w.none")}</span>}
              {labels.map((l) => (
                <span key={l} className="chip play-sign">{l} <span className="n">{recRef.current.count(l)}×</span>
                  <button type="button" className="x" aria-label={`${t("sg.delete")} ${l}`} onClick={() => { recRef.current.removeLabel(l); refreshLabels(); }}>×</button></span>
              ))}
            </div>
            {labels.length >= 2 && (
              <div className="small" data-testid="alike-box">
                <button type="button" className="btn sm" data-testid="alike-btn" onClick={() => setAlike(recRef.current.similarPairs())}>{t("al.btn")}</button>
                {alike && (alike.length === 0 ? <span className="muted"> {t("al.none")}</span>
                  : <ul data-testid="alike-list">{alike.map((p) => <li key={p.a + p.b}>{t("al.pair", { a: p.a, b: p.b })}</li>)}</ul>)}
              </div>
            )}
            <div className="controls">
              <button className="btn sm" onClick={exportModel} disabled={!labels.length}><Download size={16} />{t("sg.w.export")}</button>
              <label className="btn sm filebtn"><Upload size={16} />{t("sg.w.import")} <input type="file" accept="application/json" onChange={importModel} hidden /></label>
            </div>
            {last?.kind === "predicted" && !last.accepted && last.suggestions?.length > 0 && (
              <div className="chips" data-testid="suggestions" aria-label={t("sg.didyoumean")}>
                <span className="muted small">{t("sg.didyoumean")}</span>
                {last.suggestions.map((x) => (
                  <button key={x.label} type="button" className="chip" data-testid={`suggest-${x.label}`} onClick={() => pickSuggestion(x.label)}>{x.label} · {Math.round(x.confidence * 100)}%</button>
                ))}
              </div>
            )}
            {bankN > 0 && <p className="muted small" data-testid="bank-info">{t("sg.bank", { n: bankN })}</p>}
            {(bankN > 0 || labels.length > 0) && (
              <div className="vocab" data-testid="vocab">
                <h3>{t("sg.v.title")}</h3>
                {(() => {
                  const q = vocabQ.trim().toLowerCase();
                  const rows = new Map();
                  for (const l of labels) rows.set(l, { mine: recRef.current.count(l), from: [] });
                  for (const b of banks) for (const w of b.words) { const r = rows.get(w) || { mine: 0, from: [] }; r.from.push(b.sources[0]?.dataset || b.file); rows.set(w, r); }
                  const all = [...rows.entries()].sort((x, y) => x[0].localeCompare(y[0]));
                  const hit = all.filter(([w]) => !q || w.includes(q));
                  return (<>
                    <p className="muted small" data-testid="vocab-count">{t("sg.v.count", { n: all.length, m: labels.length, b: bankN })}</p>
                    <input value={vocabQ} onChange={(e) => setVocabQ(e.target.value)} placeholder={t("sg.v.search")} aria-label={t("sg.v.search")} data-testid="vocab-search" style={{ maxWidth: "16rem" }} />
                    <ul className="vocab-list" data-testid="vocab-list">
                      {hit.slice(0, 60).map(([w, r]) => (
                        <li key={w}><b>{w}</b>{r.mine > 0 && <span className="chip">{t("sg.v.mine")} · {r.mine}×</span>}
                          {[...new Set(r.from)].map((f) => <span key={f} className="chip muted">{f}</span>)}</li>
                      ))}
                      {hit.length === 0 && <li className="muted small">{t("sg.v.none")}</li>}
                    </ul>
                    {hit.length > 60 && <p className="muted small">{t("sg.v.more", { n: 60 })}</p>}
                  </>);
                })()}
                {banks.some((b) => b.sources.length) && (
                  <table className="vocab-sources" data-testid="vocab-sources"><thead><tr><th>{t("sg.v.dataset")}</th><th>{t("sg.v.licence")}</th><th>{t("sg.v.words")}</th></tr></thead>
                    <tbody>{banks.flatMap((b) => b.sources.map((so) => (
                      <tr key={b.file + so.file}><td>{so.url ? <a href={so.url} target="_blank" rel="noreferrer">{so.dataset}</a> : so.dataset}</td>
                        <td className={String(so.licence).startsWith("UNKNOWN") ? "warn-text" : ""}>{String(so.licence).startsWith("UNKNOWN") ? t("sg.v.unknownlic") : so.licence}</td><td>{so.words}</td></tr>)))}</tbody></table>
                )}
                <p className="muted small">{t("sg.v.unverified")}</p>
              </div>
            )}
            <div className="controls">
              <label className="check"><input type="checkbox" checked={rolling} onChange={(e) => setRolling(e.target.checked)} data-testid="rolling" /> {t("sg.rolling")}</label>
              <span className="muted small">{t("sg.rolling.hint")}</span>
            </div>
            {seqInfo && (
              <div className="controls" data-testid="seq-info">
                <span className="muted small">{t("sg.seq", { n: seqInfo.words })}{seqInfo.calibrated ? "" : " " + t("sg.seq.uncal")}</span>
                <label>{t("sg.engine")} <select value={engine} onChange={(e) => setEngine(e.target.value)} data-testid="engine">
                  <option value="auto">{seqInfo.type === "mopgru" ? t("sg.engine.auto.gru") : t("sg.engine.auto")}</option><option value="dtw">{t("sg.engine.dtw")}</option></select></label>
              </div>
            )}
            {last && (
              <p className="muted small" data-testid="last">
                {last.kind === "picked" ? t("sg.last.picked", { l: last.label })
                  : last.kind === "imported" ? t("sg.last.imported", { n: last.n })
                  : last.kind === "taught" ? t("sg.last.taught", { n: last.n, l: last.label, f: last.frames })
                  : last.accepted && last.engine === "seq" ? t("sg.last.okseq", { l: last.label, c: Math.round(last.confidence * 100) })
                  : last.accepted ? t("sg.last.ok", { l: last.label, d: (last.distance ?? 0).toFixed(2), th: (last.threshold ?? 0).toFixed(2) })
                  : `${t("sg.last.no")} ${last.reason}${last.best ? ` (${t("sg.nearest")} “${last.best}”, ${t("sg.distance")} ${last.distance?.toFixed(2)})` : ""}.`}{" "}
                {last.kind === "predicted" && <ConfBadge result={last} t={t} />}
              </p>
            )}
          </div>)}
        </section>
      </div>

      <div className="stack">
        <section className="panel">
          <h2 className="panel-title"><span className="ico"><MessageSquareText size={18} /></span>{t("sg.sentence")}</h2>
          <div className="chips" data-testid="tokens">
            {tokens.length === 0 && <span className="muted small">{t("sg.tokens.empty")}</span>}
            {tokens.map((tk, i) => (
              <span key={i} className="chip play-fingerspelled"><span className="n">{i + 1}</span>{tk}
                <button type="button" className="x" aria-label={`${t("sg.remove")} ${tk}`} onClick={() => setTokens((a) => a.filter((_, j) => j !== i))}>×</button></span>
            ))}
          </div>
          <CorrectionPanel tokens={tokens} confs={confAcc.current} labels={[...new Set([...labels, ...banks.flatMap((b) => b.words || [])])].sort()} modelVersion={seqInfo ? `${seqInfo.type}-${seqInfo.words}w` : "dtw-user"}
            onReplace={(i, l) => { tokensRef.current = tokensRef.current.map((x, j) => (j === i ? l : x)); setTokens((a) => a.map((x, j) => (j === i ? l : x))); }} />
          <div className="controls">
            <button className="btn primary" onClick={makeSentence} disabled={!tokens.length || busy === "sentence"}>{busy === "sentence" ? t("sg.working") : t("sg.make")}</button>
            <button className="btn" onClick={() => { setTokens([]); tokensRef.current = []; confAcc.current = []; setResult(null); setSpeakMsg(""); }} disabled={!tokens.length && !result}>{t("common.clear")}</button>
            <label><input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} /> {t("sg.auto")}</label>
            <label>{t("sg.autofinish")} <select value={autoFinish} onChange={(e) => setAutoFinish(+e.target.value)} data-testid="autofinish">
              <option value={0}>{t("sg.autofinish.off")}</option>
              <option value={2}>2 s</option><option value={3}>3 s</option><option value={5}>5 s</option>
            </select></label>
          </div>
          {result ? (
            <div className="row-block" data-testid="s2s-result">
              <p className="row"><span className="label">{t("res.english")}</span> {result.english}
                {result.method === "literal" && <span className="muted small">, {t("sg.literal")}</span>}</p>
              <p className="row" lang={speechLangKey(result.language || outLang)}><span className="label">{outName}</span> {editing
                ? <textarea className="transcript edit" lang={speechLangKey(result.language || outLang)} value={result.translation || result.kannada} data-testid="kannada-edit" aria-label={t("sg.edit")}
                    onChange={(e) => setResult((r) => ({ ...r, translation: e.target.value }))} />
                : <span className="kn-out" data-testid="kannada-out">{result.translation || result.kannada}</span>}
                <button type="button" className="btn sm" onClick={() => setEditing((v) => !v)} data-testid="edit-toggle">{editing ? t("sg.edit.done") : t("sg.edit")}</button></p>
            </div>
          ) : <div className="empty">{t("sg.noresult")}</div>}
        </section>

        <section className="panel" data-testid="history-panel">
          <h2 className="panel-title"><span className="ico"><MessageSquareText size={18} /></span>{t("sg.h.title")}</h2>
          {history.length === 0 && <div className="empty">{t("sg.h.empty")}</div>}
          <ul className="history" data-testid="history">
            {history.slice(0, 8).map((e) => (
              <li key={e.id}>
                <span className="muted small">{new Date(e.at).toLocaleTimeString()}{e.minConfidence != null ? ` · ${t("sg.h.conf", { p: Math.round(e.minConfidence * 100) })}` : ""}</span>
                <div><b>{e.english}</b></div><div lang={speechLangKey(e.language || "kn-IN")}>{e.kannada}</div>
                <div className="controls">
                  <button className="btn sm" onClick={() => speak(e.kannada, e.language)} disabled={busy === "speak"} data-testid="history-replay"><Volume2 size={14} />{t("sg.h.replay")}</button>
                  <button className="btn sm" onClick={() => setHistory((h) => { const n = h.filter((x) => x.id !== e.id); saveHistory(n); return n; })}>{t("sg.delete")}</button>
                </div>
              </li>
            ))}
          </ul>
          {history.length > 0 && (
            <div className="controls">
              <button className="btn sm" onClick={() => downloadText("isl-history.json", toJSONText(history), "application/json")}><Download size={16} />JSON</button>
              <button className="btn sm" onClick={() => downloadText("isl-history.csv", toCSV(history), "text/csv;charset=utf-8")}><Download size={16} />CSV</button>
              <button className="btn sm" onClick={() => { setHistory([]); saveHistory([]); }} data-testid="history-clear">{t("sg.h.clearall")}</button>
            </div>
          )}
        </section>

        <section className="panel">
          <h2 className="panel-title"><span className="ico"><Volume2 size={18} /></span>{t("sg.speech")}<span className="spacer" /><VoiceLangSelect value={outLang} onChange={setOutLang} disabled={busy === "speak" || busy === "sentence"} langs={SPEECH_LANGS} /></h2>
          <div className="btn-row">
            <button className="btn gold speak-big" data-testid="speak" onClick={() => speak()} disabled={!result || busy === "speak"}><Volume2 size={20} />{busy === "speak" ? t("sg.playing") : t("sg.speak", { lang: outName })}</button>
            <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(result?.translation || result?.kannada || ""); } catch { /* blocked */ } }} disabled={!result}><Copy size={18} />{t("common.copy")}</button>
          </div>
          <div className={`wave ${busy === "speak" ? "anim" : ""}`} aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <i key={i} />)}</div>
          {speakMsg && <p className="muted small" data-testid="speak-msg">{speakMsg}</p>}
          <audio ref={audioRef} />
        </section>
        <LabPanel recRef={recRef} trackStats={trackStats} handsSeen={handsSeen} segState={segState} diagLast={diagLast} testsRef={testsRef} testExpect={testExpect} setTestExpect={setTestExpect} labels={labels} />
      </div>
    </div>
  );
}
