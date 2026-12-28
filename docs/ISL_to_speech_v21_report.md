# ISL → Speech v21: real-webcam latency and taught-sign recognition

**Read this first.** I could not run your webcam, your laptop or your signing. Everything measured below is from (a) real MediaPipe landmarks of the *avatar* signing and (b) a headless sandbox browser on 2 slow CPU cores. Those numbers show that code changes behave as intended. They are **not** your accuracy and not your frame rate. The v21 package therefore adds tools so that *you* can measure on your own webcam (Diagnostics panel, Test Lab, `eval_real.mjs`) – please run them and send me the exported files.

## 1. Root causes found in the code (and how sure I am)

| # | Cause | Evidence | Status |
|---|---|---|---|
| 1 | **Hand slot decided by MediaPipe's Left/Right label.** The label is a per-frame guess. A flip moved the whole 60-number hand shape into the other slot in the middle of a sign, so an example taught with mostly "Right" frames matched a repetition with a few "Left" frames badly. | Measured on real MediaPipe output of the avatar clips: 6.5 % of single-hand frames carried the minority label; in 21 % of two-hand frames both hands had the *same* label. Unit test: flickering labels no longer change the features. | **Fixed** (lone hand → slot 0; two hands → picture order). Old saved examples are migrated automatically. |
| 2 | **Segmenter counted frames, not time** (6-frame window, 6-frame minimum, 150-frame limit assume 30 fps). On a laptop that delivers 10–15 fps the window was 0.4–0.6 s: signs ended late and short signs were dropped; at 60 fps noise looked like movement. | Benchmark with `--fps 10/15/30`; v19 waits 1.9–2.0 s after the hand stops, v21 0.6–0.9 s. | **Fixed** (time-based, measured fps). |
| 3 | **Tracker loop was `requestAnimationFrame` (screen rate), results stamped with finish time.** It could send the same camera picture twice and a slow frame looked like a time jump. The face model was loaded and run (every 4th frame) whenever the overlay callback existed. | Code reading; the new tracker logs camera fps vs processed fps vs dropped frames so you can see it. | **Fixed** (`requestVideoFrameCallback`, newest frame only, capture timestamps, face model loaded lazily only when the overlay is on). |
| 4 | **Per-frame page overhead**: canvas was resized every frame; React state set every frame. | Code reading. | Canvas fix done; the state setters already bail out when the value is unchanged. |
| 5 | **Wait after the hand stops** is the largest controllable delay: the sign is only finished after the hand has been still for `stillMs` (450 ms) plus the window. Your "slow even when correct" is mostly this + MediaPipe time, not recognition. | Recognition (DTW) costs ~5 ms per sign, features 3 µs per frame, segmentation ~µs per frame (bench). MediaPipe inference is tens of ms per frame on CPU (stage27 sandbox: ~240 ms/frame on 2 slow cores – not your machine). | Reduced earlier in v20 (1818→~630 ms); now shown live per sign. |
| 6 | **Rejection reasons are opaque.** A correct sign is rejected when (a) distance > the label's own threshold (1.6 × spread of its examples – examples recorded back-to-back are too alike, so a later repetition looks "too far"), (b) margin to the second-best < 0.25 (similar signs), or (c) confidence < 0.5. | On avatar test clips: raising the distance threshold ×4 recovered only 3 of 65 rejected signs; most rejections were the **margin** test (similar signs). So "just lower the threshold" would not have helped. | Not changed blindly. `explain()` now reports which test failed; the Test Lab sweeps the settings on **your** recordings. |
| 7 | v20 shortlist (8 labels) can drop the correct sign before DTW. | Design review; `explain()` reports `inShortlist`. | Shortlist now 16 and only used for larger vocabularies. |

DTW was **not** replaced. Reason: nothing I measured shows DTW as the bottleneck (5 ms), and I have no real training data for an LSTM/TCN; training one on avatar data would be fabrication of evidence. If the Test Lab shows the correct sign is *not* the nearest sign even with enough examples ("nearest sign correct" low), that would be the evidence for a learned model, and the project already contains the BiLSTM path (`seqmodel.js`) for it.

## 2. Files changed
- `features.js` – stable slot assignment (`SLOT_MODE`, `"label"` still available).
- `recognizer.js` – `mirrorSeq` lone-hand fix, `canonicalizeSeq` migration (on load/merge/add), `REC_PRESETS` v19/v20/v21, `setOptions()`, `explain()`, shortlist 16.
- `segmenter.js` – time-based windows from measured fps, `info` {startT, motionEndT, emitT, fps}.
- `tracker.js` – video-frame-callback loop, latest-frame-only, capture timestamps, stats (camera fps, processed fps, inference mean/p95, dropped, long tasks), lazy face model, camera size options.
- `SignToSpeech.jsx` – uses capture time, stage timing hooks, canvas resize only on change, test-recording mode, Lab panel.
- New: `diag.js`, `LabPanel.jsx`, `testlab.js`, `tools/benchmark/eval_real.mjs`, `--fps` and `--debugseg` options in `bench_pipeline.mjs`, tests `v21_realtime.test.mjs`, `e2e_stage28.py`.
- Saved taught examples: format unchanged (`isl-bridge-fewshot-v1`). Old files load; single-hand examples taught in the "Right" slot are moved to slot 0 (nothing deleted).

## 3. Architecture after v21
Camera → `requestVideoFrameCallback` (one callback per new picture; dropped if MediaPipe still busy – never queued) → MediaPipe Hands (legacy browser build, main thread) with capture timestamp → `frameFeatures` (picture-order slots) → time-based `Segmenter` (window ≈200 ms, still ≈450 ms) → `SignRecognizer.predict` (resample 16 → DTW with mirror/derived/augment/shortlist → distance, margin, confidence tests) → sentence → Kannada translation → TTS. Optional: Diagnostics panel, Test Lab.
Not done: a Web Worker / `@mediapipe/tasks-vision` HandLandmarker. The legacy package cannot run in a worker and the new one needs a `.task` model file that I cannot download in the sandbox. It is the next step *if* your panel shows long browser stalls (the "stalls > 50 ms" row) or inference p95 much above your frame interval.

## 4. Tests (all run in the sandbox)
- Unit: 150 / 150 pass (139 from v20 + 11 new: slot stability, migration, time-based segmentation at 10/15/30/60 fps, held pose not repeated, flickering labels, explain, presets, Test Lab metrics/sweep/CSV/import, diag off-by-default). One v20 test was *intentionally changed* because it asserted the old "Right → slot 1" rule.
- E2E (real Chromium + real MediaPipe + mock Sarvam): sign2speech (all), stage24 (30), letters, fingerspell, stage26, stage27, new stage28 – all pass. They need `mock_sarvam.py` (see README); without it two of them fail at the translation step because the sandbox has no key.

## 5. Avatar benchmark, held-out set B (avatar only – NOT real-signer accuracy)
| fps | build | correct | wrong | rejected | precision | open-set false accept | wait after movement |
|---|---|---|---|---|---|---|---|
| 30 | v19 | 76 | 16 | 88 | 82.6 % | 8.6 % | 1818 ms |
| 30 | v20 (earlier) | 74 | 9 | 97 | 89.2 % | 2.9 % | 635 ms |
| 30 | **v21** | **77** | **6** | 97 | **92.8 %** | 2.9 % | 629 ms |
| 15 | v19 | 76 | 10 | 94 | 88.4 % | 18.8 % | 2006 ms |
| 15 | v21 | 75 | 5 | 100 | 93.8 % | 6.3 % | 796 ms |
| 10 | v19 | 74 | 9 | 97 | 89.2 % | 18.8 % | 1942 ms |
| 10 | v21 | 76 | 3 | 101 | 96.2 % | 6.3 % | 895 ms |
Accuracy (correct out of 180) is about the same in every build – 77/180 is **43 %**, far below your 90 % target; v21 mainly makes wrong answers rarer and delays shorter. 26 clips give no segment at 10/15 fps in *both* builds because the benchmark's clips contain only 1–2 frames with a detected hand at those rates (benchmark artefact, not a segmenter result). Presets on the same recordings (`eval_real.mjs`, static key-pose clips): v19 49 correct/7 wrong, v20 51/6, v21 49/6 – within noise.
Recogniser CPU per sign (bench, 30 signs × 3 examples): v19 11.2 ms, v21 5.3 ms. Everything after MediaPipe costs ~ms; the camera-to-result time is dominated by MediaPipe and by the stillness wait.

## 6. What I could NOT measure
Your webcam FPS, MediaPipe time on your device, real-signer accuracy, real latency, effect of lighting/distance, GPU vs CPU. **No claim of 90 % is made.** The ≥15 fps, ≈500 ms and ≥90 % targets are untested on your hardware.

## 7. What you should do (≈30 minutes)
1. Unzip, `cd frontend && npm install && npm run dev`, backend as in README. Open ISL→Speech. Your taught signs are loaded from the browser storage as before (or import your exported file).
2. Click **Show diagnostics & test lab**, turn the camera on, hold a hand up for 10 s. Write down: camera fps / processed fps, inference ms avg/p95, dropped, stalls. Try the *lite model* checkbox and note the numbers again.
3. Teach at least 20 signs × 3 examples (or import). Then in the Test Lab choose a sign, sign it normally; repeat 5 times per sign at different speeds/distances, plus some signs in a row. Include a few signs you did **not** teach (type the name in the "not taught" box) to measure false-accepts.
4. **Evaluate**. Read "blocked by" for each failed test – it tells you whether the nearest sign was wrong (teach more/different examples), the distance was too far, or similar signs blocked it.
5. Export recordings + your model and run `node tools/benchmark/eval_real.mjs --model my-signs.json --tests test-recordings.json --csv results.csv`, or send me the files. I will then tune using your data, and decide on a learned model only if the data says DTW is the limit.
6. If "stalls" are frequent or p95 inference ≫ 66 ms, send me those numbers: the evidence-based next step is the worker/tasks-vision move.
Do not apply the "suggested settings" from fewer than ~100 test recordings; use the sweep table to see the trade-off.
