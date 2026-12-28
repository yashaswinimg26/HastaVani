// v21 optional "Diagnostics & Test Lab" panel.  Closed by default: while it is closed nothing is measured and nothing is re-rendered.
import { useEffect, useRef, useState } from "react";
import { diag, setDiag, summary } from "./diag.js";
import * as TL from "./testlab.js";
import { REC_PRESETS } from "./recognizer.js";

const f = (v, d = 2) => (v == null || Number.isNaN(v) ? "–" : Number(v).toFixed(d));
const pc = (v) => (v == null ? "–" : (100 * v).toFixed(1) + " %");
const download = (name, text, type = "application/json") => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
const KEY_OPTS = "hastavani-recopts", KEY_TESTS = "hastavani-testrecs";

export function loadSavedOptions() { try { return JSON.parse(localStorage.getItem(KEY_OPTS) || "null"); } catch { return null; } }
export function loadSavedTests() { try { const j = JSON.parse(localStorage.getItem(KEY_TESTS) || "null"); return j ? TL.fromJSON(j) : []; } catch { return []; } }
export function saveTests(tests) { try { localStorage.setItem(KEY_TESTS, JSON.stringify(TL.toJSON(tests))); } catch { /* storage full: use Export */ } }

export default function LabPanel({ recRef, trackStats, handsSeen, segState, diagLast, testsRef, testExpect, setTestExpect, labels }) {
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);
  const [preset, setPreset] = useState(() => loadSavedOptions()?.preset || "v22");
  const [evalOut, setEvalOut] = useState(null);
  const [msg, setMsg] = useState("");
  const [custom, setCustom] = useState("");
  const fileRef = useRef(null);

  useEffect(() => { setDiag(open); if (!open) return undefined; const id = setInterval(() => tick((n) => n + 1), 500); return () => { clearInterval(id); setDiag(false); }; }, [open]);

  function applyPreset(name, extra = {}) {
    const o = { ...REC_PRESETS[name], ...extra };
    recRef.current.setOptions(o); setPreset(name);
    try { localStorage.setItem(KEY_OPTS, JSON.stringify({ preset: name, extra })); } catch { /* ignore */ }
    setMsg(`Recogniser settings: ${name}${Object.keys(extra).length ? " + " + JSON.stringify(extra) : ""}. Your taught signs were not changed.`);
  }
  function evaluate() {
    const tests = testsRef.current; if (!tests.length) { setMsg("Record some test signs first."); return; }
    const res = TL.run(recRef.current, tests), m = TL.metrics(res);
    const sw = TL.sweep(recRef.current, tests), sug = TL.suggest(sw, m.taughtTests);
    const rows = res.map((r, i) => ({ ...r, why: r.taught ? recRef.current.explain(tests[i].frames, r.expected)?.expected?.blockedBy : "not taught" }));
    setEvalOut({ res: rows, m, sw, sug });
  }
  const S = summary(), t = trackStats, L = diagLast;
  const box = { border: "1px solid var(--line, #ddd)", borderRadius: 8, padding: 10, marginTop: 8 };
  const th = { textAlign: "left", padding: "2px 8px 2px 0", fontWeight: 600 }, td = { padding: "2px 8px 2px 0" };

  return (
    <div className="card" data-testid="lab-panel" style={{ marginTop: 12 }}>
      <button className="btn" data-testid="lab-toggle" onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"} diagnostics &amp; test lab</button>
      {open && (
        <div>
          <div style={box} data-testid="diag-live">
            <b>Live diagnostics</b> <span className="muted small">(only measured while this panel is open)</span>
            <table className="small"><tbody>
              <tr><th style={th}>Webcam FPS (camera / processed)</th><td style={td}>{t ? `${t.camFps} / ${t.fps}` : "–"}{t?.idle ? " (idle: no hand)" : ""}</td></tr>
              <tr><th style={th}>MediaPipe inference per frame</th><td style={td}>{t ? `${t.ms} ms avg, ${t.p95ms} ms p95` : "–"}</td></tr>
              <tr><th style={th}>Dropped frames (last second)</th><td style={td}>{t ? t.dropped : "–"} <span className="muted">(MediaPipe was busy; never queued)</span></td></tr>
              <tr><th style={th}>Browser stalls &gt; 50 ms (last second)</th><td style={td}>{t ? t.longTasks : "–"}</td></tr>
              <tr><th style={th}>Camera picture</th><td style={td}>{t ? `${t.width}×${t.height}` : "–"}</td></tr>
              <tr><th style={th}>Hands detected</th><td style={td}>{handsSeen}</td></tr>
              <tr><th style={th}>Segmentation state</th><td style={td}>{segState}{diag.seg ? ` (measured ${f(diag.seg.fps, 0)} fps)` : ""}</td></tr>
              <tr><th style={th}>Signs seen / accepted / rejected</th><td style={td}>{diag.counters.signs} / {diag.counters.accepted} / {diag.counters.rejected}</td></tr>
            </tbody></table>
            <table className="small" data-testid="diag-stages"><thead><tr><th style={th}>Stage (ms)</th><th style={th}>mean</th><th style={th}>p95</th><th style={th}>last</th><th style={th}>n</th></tr></thead><tbody>
              {Object.entries(S).map(([k, v]) => <tr key={k}><td style={td}>{k}</td><td style={td}>{f(v.mean, 1)}</td><td style={td}>{f(v.p95, 1)}</td><td style={td}>{f(v.last, 1)}</td><td style={td}>{v.n}</td></tr>)}
            </tbody></table>
            {L && !L.empty && (
              <div data-testid="diag-last" className="small" style={{ marginTop: 6 }}>
                <b>Last sign:</b> {L.accepted ? <>accepted <b>{L.label}</b></> : <>rejected ({L.app?.reason})</>} · best <b>{L.best}</b> ({f(L.ranked?.[0]?.distance)}), second <b>{L.second ?? "–"}</b> ({f(L.ranked?.[1]?.distance)}) · distance {f(L.app?.distance)} / limit {f(L.app?.threshold)} · margin {f(L.app?.margin)} (needs {f(L.checks?.margin.limit)}) · confidence {f(L.app?.confidence)} (needs {f(L.checks?.confidence.limit)}) · {L.frames} frames · wait after hand stopped {f(L.waitMs, 0)} ms · recognition {f(L.recMs, 1)} ms · <b>hand stopped → result {f(L.totalMs, 0)} ms</b>
              </div>
            )}
          </div>

          <div style={box} data-testid="lab-settings">
            <b>Recogniser settings</b> (reversible; taught signs are never changed)
            <div className="small">
              {Object.keys(REC_PRESETS).map((p) => <label key={p} style={{ marginRight: 12 }}><input type="radio" name="preset" checked={preset === p} onChange={() => applyPreset(p)} /> {p}</label>)}
              <span className="muted"> v19 = original · v20 = faster/safer · v21 = v20 with a larger shortlist · v22 = v21 + threshold floor tied to the distance to the nearest other sign (default)</span>
            </div>
          </div>

          <div style={box} data-testid="test-lab">
            <b>Test lab (real webcam)</b>
            <p className="small muted">1) Teach your signs as usual. 2) Pick a sign below, press Record, then sign it normally; each sign you make is stored as a TEST recording (not taught). Repeat, at different speeds and distances, also several signs in a row. 3) Press Evaluate. Test recordings are kept apart from taught examples.</p>
            <div className="small">
              <select value={testExpect} onChange={(e) => setTestExpect(e.target.value)} data-testid="test-expect">
                <option value="">not recording</option>
                {labels.map((l) => <option key={l} value={l}>{l}</option>)}
                {custom && <option value={custom}>{custom} (not taught)</option>}
              </select>{" "}
              <input placeholder="or a sign you did NOT teach" value={custom} onChange={(e) => setCustom(e.target.value.trim().toLowerCase())} style={{ width: 190 }} />{" "}
              <span data-testid="test-count">{testsRef.current.length} test recordings</span>{testExpect ? <b> · recording “{testExpect}”, sign now</b> : null}
            </div>
            <div style={{ marginTop: 6 }}>
              <button className="btn" onClick={evaluate} data-testid="test-eval">Evaluate</button>{" "}
              <button className="btn" onClick={() => download("test-recordings.json", JSON.stringify(TL.toJSON(testsRef.current)))}>Export recordings</button>{" "}
              <button className="btn" onClick={() => fileRef.current?.click()}>Import recordings</button>{" "}
              <button className="btn" onClick={() => { if (confirm("Delete all test recordings (taught signs are kept)?")) { testsRef.current.length = 0; saveTests([]); setEvalOut(null); tick((n) => n + 1); } }}>Clear tests</button>
              <input ref={fileRef} type="file" accept=".json" hidden onChange={async (e) => { try { const arr = TL.fromJSON(JSON.parse(await e.target.files[0].text())); testsRef.current.push(...arr); saveTests(testsRef.current); setMsg(`Imported ${arr.length} test recordings.`); } catch (er) { setMsg("Could not import: " + er.message); } e.target.value = ""; tick((n) => n + 1); }} />
            </div>
            {evalOut && (
              <div data-testid="test-results" className="small" style={{ marginTop: 8 }}>
                <div><b>{evalOut.m.taughtTests}</b> tests of taught signs: correct <b>{evalOut.m.correct}</b>, wrong-accepted <b>{evalOut.m.wrong}</b>, rejected <b>{evalOut.m.rejected}</b></div>
                <div>accuracy {pc(evalOut.m.accuracy)} · precision {pc(evalOut.m.precision)} · coverage {pc(evalOut.m.coverage)} · nearest sign correct (ignoring thresholds) {pc(evalOut.m.top1IgnoringThresholds)} · false-accept of untaught signs {pc(evalOut.m.falseAcceptRate)} ({evalOut.m.notTaughtTests} tests)</div>
                <div>recognition {f(evalOut.m.recognitionMsMean, 1)} ms mean · hand stopped → result {f(evalOut.m.stoppedToResultMsMean, 0)} ms mean / {f(evalOut.m.stoppedToResultMsP95, 0)} ms p95</div>
                <table><thead><tr><th style={th}>sign</th><th style={th}>tests</th><th style={th}>correct</th><th style={th}>wrong</th><th style={th}>rejected</th><th style={th}>confused with</th></tr></thead><tbody>
                  {Object.entries(evalOut.m.perSign).map(([k, p]) => <tr key={k}><td style={td}>{k}</td><td style={td}>{p.n}</td><td style={td}>{p.correct}</td><td style={td}>{p.wrong}</td><td style={td}>{p.rejected}</td><td style={td}>{Object.entries(p.confusedWith).map(([a, n]) => `${a}×${n}`).join(", ")}</td></tr>)}
                </tbody></table>
                <details><summary>Every test: why it was accepted or rejected</summary>
                  <table><thead><tr><th style={th}>expected</th><th style={th}>answer</th><th style={th}>nearest / 2nd</th><th style={th}>dist / limit</th><th style={th}>margin</th><th style={th}>blocked by</th></tr></thead><tbody>
                    {evalOut.res.map((r) => <tr key={r.idx}><td style={td}>{r.expected}</td><td style={td}>{r.predicted ?? "(rejected)"}</td><td style={td}>{r.best} / {r.second}</td><td style={td}>{f(r.distance)} / {f(r.threshold)}</td><td style={td}>{f(r.margin)}</td><td style={td}>{r.why}</td></tr>)}
                  </tbody></table>
                </details>
                <details><summary>What if the settings were different? (same recordings)</summary>
                  <table><thead><tr><th style={th}>threshold ×</th><th style={th}>min margin</th><th style={th}>correct</th><th style={th}>wrong</th><th style={th}>rejected</th></tr></thead><tbody>
                    {evalOut.sw.map((r, i) => <tr key={i}><td style={td}>{r.thresholdScale}</td><td style={td}>{r.minMargin}</td><td style={td}>{r.correct}</td><td style={td}>{r.wrong}</td><td style={td}>{r.rejected}</td></tr>)}
                  </tbody></table>
                  {evalOut.sug && <div>Best with at most 5 % wrong-accepted: threshold × {evalOut.sug.thresholdScale}, margin {evalOut.sug.minMargin} → correct {evalOut.sug.correct}, wrong {evalOut.sug.wrong}. <button className="btn" onClick={() => applyPreset(preset, { thresholdScale: evalOut.sug.thresholdScale, minMargin: evalOut.sug.minMargin })}>Apply</button> <span className="muted">(more test recordings make this more trustworthy)</span></div>}
                </details>
                <button className="btn" style={{ marginTop: 6 }} onClick={() => download("test-results.csv", TL.toCSV(evalOut.res), "text/csv")}>Download results (CSV)</button>
              </div>
            )}
          </div>
          {msg && <div className="small" data-testid="lab-msg" style={{ marginTop: 6 }}>{msg}</div>}
        </div>
      )}
    </div>
  );
}
