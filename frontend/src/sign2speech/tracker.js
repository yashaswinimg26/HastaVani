/**
 * tracker.js - camera + MediaPipe Hands (runs entirely in the browser; no video leaves the computer).
 * The MediaPipe files are served from /mediapipe/hands/ (copied from the npm package @mediapipe/hands, Apache-2.0),
 * so nothing is fetched from a CDN.  hands.js is loaded as a classic script because it is a UMD file.
 */
const BASE = "/mediapipe/hands/";
const FACE_BASE = "/mediapipe/face_mesh/";

export function loadScript(src, ready = () => window.Hands) {
  return new Promise((resolve, reject) => {
    if (ready()) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("could not load " + src));
    document.head.appendChild(s);
  });
}

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

/**
 * @param video     <video> element that shows the camera
 * @param onFrame   ({t, hands:[{landmarks,label,score}]}) called for every processed frame
 * @param onFace    optional: (landmarks[468]|null) called after each face-mesh run (every 3rd frame). The face is only SHOWN
 *                  (overlay); it is not used to recognise signs.
 * @returns {stop()}  turn the camera and the tracker off
 */
export async function startTracker(video, onFrame, { stream: given, modelComplexity = 1, onFace = null, faceEnabled = null, onStats = null, onInterrupt = null, idleFps = 8, cameraWidth = 640, cameraHeight = 480 } = {}) {
  await loadScript(BASE + "hands.js");
  const hands = new window.Hands({ locateFile: (f) => BASE + f });
  hands.setOptions({ maxNumHands: 2, modelComplexity, minDetectionConfidence: 0.6, minTrackingConfidence: 0.5 });
  let lastHandAt = 0;                                   // v20: when a hand was last seen (idle throttling)
  let capT = performance.now();                         // v21: CAPTURE time of the frame being processed (see below)
  let lastT = 0;
  let inferStart = 0, inferMs = 0;
  hands.onResults((res) => {
    if (res.multiHandLandmarks?.length) lastHandAt = performance.now();
    const list = (res.multiHandLandmarks || []).map((lm, i) => ({
      landmarks: lm,
      label: res.multiHandedness?.[i]?.label || "Right",
      score: res.multiHandedness?.[i]?.score ?? 1,
    }));
    inferMs = performance.now() - inferStart;
    // v21: the timestamp is when the camera captured the picture, not when MediaPipe finished.  v20 stamped results with the finishing time, so a
    // slow frame made the segmenter think time had jumped; always strictly increasing so time-based windows never see dt <= 0.
    lastT = Math.max(lastT + 0.001, capT);
    onFrame({ t: lastT, hands: list, inferMs, captureT: capT, doneT: performance.now() });
  });
  // v21: the face model is loaded the first time it is actually wanted (faceEnabled() true), not at start.  v20 loaded it and ran it on every
  // 4th frame whenever an onFace callback existed, a large part of the per-frame cost on a laptop.
  let face = null, faceTried = false;
  const ensureFace = async () => {
    if (faceTried || !onFace) return;
    faceTried = true;
    try {
      await loadScript(FACE_BASE + "face_mesh.js", () => window.FaceMesh);
      face = new window.FaceMesh({ locateFile: (f) => FACE_BASE + f });
      face.setOptions({ maxNumFaces: 1, refineLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
      face.onResults((res) => onFace(res.multiFaceLandmarks?.[0] || null));
    } catch (e) { console.warn("face mesh unavailable (hand tracking continues)", e); face = null; }
  };
  const stream = given || (await navigator.mediaDevices.getUserMedia({ video: { width: cameraWidth, height: cameraHeight, facingMode: "user" }, audio: false }));
  video.srcObject = stream;
  await video.play();
  let alive = true;
  let busy = false, n = 0;
  // v21 real-time design (reads: MediaPipe Hand Landmarker "live stream" mode - frames that arrive while the model is busy are DROPPED, not queued):
  //  * one callback per NEW camera frame (requestVideoFrameCallback); the v20 requestAnimationFrame loop ran at screen rate (60 Hz) and could send the
  //    same camera picture twice;
  //  * if MediaPipe is still busy with the previous frame the new one is dropped and counted - there is never a backlog, so the result is always about
  //    the newest picture;
  //  * every frame carries its capture time; every stage is timed so the page can show where the time goes.
  const st = { processed: 0, camFrames: 0, dropped: 0, idleSkipped: 0, since: performance.now(), lastSend: 0, lastFrameAt: performance.now(), inf: [], long: 0 };
  let observer = null;
  try { observer = new PerformanceObserver((l) => { st.long += l.getEntries().length; }); observer.observe({ entryTypes: ["longtask"] }); } catch { /* not supported */ }
  const [vt] = stream.getVideoTracks();
  if (vt) vt.addEventListener("ended", () => { if (alive) onInterrupt?.("ended"); });
  const watchdog = setInterval(() => { if (alive && performance.now() - st.lastFrameAt > 3000) { st.lastFrameAt = performance.now(); onInterrupt?.("stalled"); } }, 1000);
  const pct = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const report = (idle) => {
    const el = performance.now() - st.since;
    if (el < 1000) return;
    const avg = st.inf.length ? st.inf.reduce((x, y) => x + y, 0) / st.inf.length : 0;
    onStats?.({
      fps: Math.round((st.processed * 1000) / el), camFps: Math.round((st.camFrames * 1000) / el), ms: Math.round(avg), p95ms: Math.round(pct(st.inf, 0.95)),
      dropped: st.dropped, idleSkipped: st.idleSkipped, longTasks: st.long, idle, width: video.videoWidth, height: video.videoHeight,
    });
    st.processed = 0; st.camFrames = 0; st.dropped = 0; st.idleSkipped = 0; st.long = 0; st.inf = []; st.since = performance.now();
  };
  const handle = async (now, captureT) => {
    st.camFrames++;
    const idle = now - lastHandAt > 1500 && idleFps > 0;
    if (busy) { st.dropped++; return; }
    if (idle && now - st.lastSend < 1000 / idleFps) { st.idleSkipped++; report(idle); return; }
    busy = true; st.lastSend = now; capT = captureT; inferStart = performance.now();
    try {
      await hands.send({ image: video });
      st.inf.push(inferMs); if (st.inf.length > 300) st.inf.shift();
      st.processed++; st.lastFrameAt = performance.now();
      if (!face && onFace && (!faceEnabled || faceEnabled())) await ensureFace();
      if (face && (!faceEnabled || faceEnabled()) && n++ % 4 === 0) await face.send({ image: video });
    } catch (e) {
      console.error("hands.send failed", e);
    }
    busy = false;
    report(idle);
  };
  const hasRVFC = typeof video.requestVideoFrameCallback === "function";
  let handle1 = 0;
  const tick = (now, meta) => {
    if (!alive) return;
    if (hasRVFC) handle1 = video.requestVideoFrameCallback(tick); else handle1 = requestAnimationFrame((t) => tick(t, null));
    if (video.readyState < 2) return;
    if (!hasRVFC && video.currentTime === st.lastMediaTime) return;   // fallback: still never process the same picture twice
    st.lastMediaTime = video.currentTime;
    handle(performance.now(), meta?.captureTime ?? meta?.expectedDisplayTime ?? performance.now());
  };
  handle1 = hasRVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame((t) => tick(t, null));
  return {
    usesVideoFrameCallback: hasRVFC,
    stop() {
      alive = false; clearInterval(watchdog);
      try { observer?.disconnect(); } catch { /* ignore */ }
      try { if (hasRVFC) video.cancelVideoFrameCallback(handle1); else cancelAnimationFrame(handle1); } catch { /* ignore */ }
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      try { hands.close(); } catch { /* ignore */ }
      try { face?.close(); } catch { /* ignore */ }
    },
  };
}
