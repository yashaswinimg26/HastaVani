# ISL → Speech: speed and reliability work (v20)

## 0. Read this first
- The project has **no real-signer dataset and no trained word model**. The word recogniser is a few-shot matcher (DTW) that learns the signs the user teaches (3 examples each); letters use reference photos. So "retrain the model" and "confusion matrix of the existing dataset" were not possible as written.
- Instead I built a benchmark from **real MediaPipe landmarks of the avatar signing 30 signs** (26 letters + HOME, PERSON, TIME, YOU) under 6 camera conditions, and ran the **frozen v19 code and the new code on the same clips**. One avatar body is a stand-in for different signers. **Every accuracy number below is for this avatar test set, not for real people.** A real-signer test is still needed.
- Settings were chosen on set A and the final comparison was run once on set B (180 new clips, different random seed, never used for choosing). Tracker noise is not in the clips, so the harness adds landmark jitter (0.0012 ≈ 0.8 px on a 640 px picture; 0.0024 as a harsher case). That jitter level is my assumption.

## 1. Problems found (and where the time went)
| # | Finding | Evidence |
|---|---|---|
| 1 | **Signs only ended when the hands were lowered.** The "hand is still" test compared neighbouring frames; tracker jitter on a held hand is as large as a slow movement (measured: held hand 0.026 vs slow glide 0.035 at 0.0012 jitter). So the 0.8 s stillness rule almost never fired and the user waited for the end gap. It also barely counted wrist travel (2 of 128 numbers). | wait after movement: **1818 ms** (v19) |
| 2 | **2 s dead time after every recognised sign** (pause gate), which swallowed the next sign if the hands were down for less than 2 s. Shorter pauses were not usable because a held pose was reported again (segmenter re-armed during the pause). | stream test, 0.8 s gap: 58% word errors with 2 s pause |
| 3 | The recogniser compared the query with every example twice (mirror) with allocation per comparison. | 11–14 ms per prediction (30 signs × 3 examples) |
| 4 | Tracker: every frame sent as fast as possible, face model on every 3rd frame, nothing measured. | no fps/ms anywhere |
| 5 | Accepted words had no minimum confidence; no way to see which taught signs resemble each other. | – |

## 2. What changed
Files: `segmenter.js` (window motion test, wrist travel, `block()`), `pausegate.js` (default 0.5 s), `recognizer.js` (fast DTW + early stop + 8-label shortlist, derived finger descriptors, grouped augmentation, `minConfidence`, `similarPairs()`), `tracker.js` (no queue, idle throttle, stats, face every 4th frame only when overlay on, camera-stopped detection, `modelComplexity`), `SignToSpeech.jsx` (live status line, ✓ flash, fast-mode box, "which signs look alike" button), `en.js`/`kn.js` (Kannada strings are drafts), `theme.css`; new `tests/v20_speed.test.mjs`, `tests-e2e/e2e_stage27.py`, `tools/benchmark/`.
Not changed: the model type (still DTW few-shot, so taught/exported signs keep working), vocabulary, speech/translation, letters, avatar.

## 3. Results (set B, 180 test clips, taught from 3 clips per sign; tracker noise 0.0012)
| Measure | v19 | v20 |
|---|---|---|
| Wait from end of movement to result | **1818 ms** (p95 2367) | **635 ms** (p95 833) |
| …with harsher noise 0.0024 | 1825 ms | 1181 ms (p95 2167) |
| Prediction time (bank 30×3) | 11–14 ms | **≈6 ms** (p95 ≈ 11) |
| Rolling-mode CPU per second of video | 17–29 ms | 9–14 ms |
| Accepted and correct (of 180) | 76 (42.2%) | 74 (41.1%) |
| Accepted but WRONG | 16 (8.9%) | **9 (5.0%)** |
| Precision of accepted words | 82.6% | **89.2%** |
| Best-guess accuracy ignoring the threshold | 60.0% | 63.9% |
| Rejected as UNKNOWN | 88 | 97 |
| Macro F1 | 0.512 | 0.514 |
| Signs never taught that were still accepted (open-set false accept) | 8.6% | **2.9%** |
| Sentence word-error rate, hands down 0.8 s between signs | 0.583 | **0.469** |
| …hands down 2.5 s | 0.427 | 0.469 |
| Rolling mode word-error rate | 0.469 | 0.479 |
Reading it honestly: **faster and safer, not more accurate.** The same number of signs is read correctly (74 vs 76 is inside the ±4 point uncertainty of 180 clips); the change is that fewer wrong words enter the sentence and the answer comes ~3× sooner. With a long (2.5 s) gap between signs the v20 sentence error is slightly worse than v19. Accuracy is limited by the clips themselves: "far" camera distance (scale 0.6) gives 17% for both versions because MediaPipe's landmarks are poor there, and 3 taught examples per sign is very little.
Set A (used to choose settings): accepted-correct 78 → 72, wrong 14 → 9, wait 1839 → 639 ms; same picture.

Tracker speed (headless Chromium, software graphics, 2 CPU cores in my sandbox, so **absolute fps are meaningless for your PC**): about 2 s per frame with the full hand model, about 1 s with the lighter one ("Fast mode", ≈1.8× faster, same machine). Idle throttling lowers the load while no hand is visible. Accuracy with the lighter model was **not** tested.

## 4. Similar signs
Confusions on set B (v20): D~P (4 clips), then F~J, I~K, J~M, J~R, K~T once each. v19 also confused K with O/S/Z/P. Letters that v20 never got right on B (F1 0): D, G, J, N, R (not checked per letter for v19). These are handshapes MediaPipe reads almost identically on the avatar; I did **not** declare them identical, and the descriptors I added (finger-joint angles, thumb-to-fingertip distances) only raised best-guess accuracy from 60.0% to 63.9%. The page now has a "Which of my signs look alike?" button that lists taught pairs that are closer to each other than to themselves.

## 5. Stability logic (checked)
Existing: sliding window and 3-vote agreement (rolling), a held pose reported once, new gesture after the hand leaves or moves, UNKNOWN when too far or too close to another sign, only accepted words enter the sentence. Added: low-confidence (<0.5) never accepted; `block()` so a pose held through the pause is not reported again; camera-stopped / no-picture message; live status (state, last sign, confidence %, fps, match time, ✓ flash). Tests: repeat signs, consecutive signs, hands-down gaps of 0.8 s and 2.5 s (benchmark streams), held-pose, pause, speech output text (e2e).

## 6. Test status
Unit tests 139/139. Browser tests on v20: sign-to-speech (13 checks incl. Kannada text/audio), letters (8), fingerspelling (6), pages without sideways scroll (6), overlay (5), new live-status/speed (7), all pass. Lighting and distance were tested on the avatar set only (dim/bright/far/near/shift in the table above: B accuracy by condition v20: std 0.50, far 0.17, near 0.50, shift 0.53, dim 0.37, bright 0.40; v19: 0.53, 0.17, 0.40, 0.43, 0.53, 0.47 — dim is worse, near and shift better).

## 7. Remaining limits
- No real-signer data; avatar results may not transfer. Kannada UI strings are drafts; no ISL signer has reviewed any pose.
- Very few examples per sign; accuracy under "far" and "dim" is weak; the window threshold is tuned for tracker noise ≤ 0.0024.
- Face and body posture are not used for recognition (no data to support it).
- No GPU/real-webcam fps was measured.

## 8. Recommendations
1. Record a real test set: 3–5 signers × 20 signs × 10 repetitions with the camera you will use, and run `tools/benchmark/bench_pipeline.mjs` on it (same format as the benchmark landmark files).
2. Teach 5+ examples per sign, from different distances; use the "look alike" button and add examples for the pairs it names.
3. If you get a trained model (INCLUDE features / BiLSTM), plug it into the same segmenter and gate; the new tracker and status line do not depend on the matcher.
4. Check "Fast mode" on slower laptops and compare accuracy on your own signs.
