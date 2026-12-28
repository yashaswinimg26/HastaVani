# Repositories studied for the ISL -> speech upgrade (v12), their licences, and what was actually used

No source code, model weights or data files from any of these repositories were copied into this project. Ideas were re-implemented
from the READMEs and a read-through of the code. Licences were read from each repository (11 Nov 2026 snapshot).

| Repository | Licence found | What it offered | What this project took |
|---|---|---|---|
| AI4Bharat/INCLUDE | MIT | MediaPipe keypoint extraction, BiLSTM/Transformer training, 263/50-word label maps, pretrained links (134-dim input) | Pipeline idea for `tools/extract_landmarks.py`; its dataset is the intended word source (no weights used: different input layout) |
| Uni-Creator/signBridge | MIT | earlier study (v6) | ideas only |
| Dev-2604/ISL-Interpreter | MIT | static (A–Z, 1–9) + dynamic (6 words) models; no weights in the repo | static/dynamic split idea (letters mode vs words mode already existed) |
| shivanjay36/ISL_Translator | README says MIT, no LICENSE file | LSTM on 83 signs, prediction smoothing + 70% threshold, own data collection scripts | confidence threshold + smoothing ideas (already present, now shown to the user) |
| chitralekha-ghadge/SignVoice-AI | none stated (all rights reserved by default) | 75-D geometric features (angles, fingertip distances), confidence state machine (85% / 70%), session history, learn/practice quiz, analytics | **ideas only**: bend-angle term for letters, confirmed/tentative/unclear badge, history with export, letter practice. Its weights and training data were NOT used |
| Sainava/Sign-Language-to-Speech | none stated | MediaPipe Holistic + CNN-LSTM, landmark masks, rolling buffer, browser TTS | ideas only (missing-hand flags already in the features) |
| Keerthanarajch/Indian-sign-language-recognition | none stated | single/double-hand models | ideas only (two-hand support already present) |

Datasets: INCLUDE (Zenodo 4010759) and the Mendeley sets are not bundled; use `tools/extract_landmarks.py` + `tools/npz_to_bank.py` on your own copy
and respect each dataset's licence (CC BY 4.0 needs credit). Weights from repositories without a licence must not be reused.

## Fonts (v26)
Noto Sans Devanagari, Noto Sans Tamil and Noto Sans Telugu (with Noto Sans Kannada, Inter and Sora already used) are served from the app itself through the `@fontsource` npm packages. Noto fonts are licensed under the SIL Open Font License 1.1.
