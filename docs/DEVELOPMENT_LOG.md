# Development log (old README)

This is the stage-by-stage notes file that used to be the project README. It is kept unchanged below for history. The current README is in the project root.

---

# ISL Bridge

Bidirectional Kannada voice ↔ Indian Sign Language system for public service terminals.

## Stage 1 — Kannada voice input

Browser mic → FastAPI → **Sarvam Saaras** (`kn-IN`) → Kannada text on screen.
Sarvam is the engine behind sarvam.ai's Kannada speech-to-text page, so accuracy
(code-mixed Kannada-English, numbers, names) matches what you see there.
Local Whisper is kept as an optional offline fallback.

```
isl-bridge/
├── backend/    FastAPI (Sarvam API client, optional Whisper fallback)
└── frontend/   React (Vite) mic recorder UI
```

### 1. Get a Sarvam API key
Sign up at https://dashboard.sarvam.ai (free tier, no card). Then:

```bash
cd backend
cp .env.example .env      # Windows: copy .env.example .env
# edit .env and set SARVAM_API_KEY=your_key
```
Never commit `.env` (it is in `.gitignore`).

### 2. Run the backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 3. Run the frontend

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The badge should read "Sarvam saaras:v4 · ready". Tap the mic
and speak Kannada (e.g. "ನಿಮ್ಮ ಹೆಸರು ಏನು?").

### Settings (`backend/.env`)

| Variable | Default | Notes |
|---|---|---|
| `SARVAM_API_KEY` | — | required for Sarvam |
| `SARVAM_MODEL` | `saaras:v4` | or `saaras:v3` |
| `SARVAM_LANGUAGE` | `kn-IN` | |
| `SARVAM_MODE` | blank | `transcribe`, `verbatim`, `codemix` |
| `STT_PROVIDER` | `sarvam` if a key is set, else `whisper` | |

### Notes

- Sarvam's REST endpoint accepts up to **30 seconds** per request; the UI auto-stops at 29 s.
  Longer audio needs Sarvam's Batch or WebSocket streaming API (a later upgrade for kiosks).
- Free tier has usage limits; after that it is billed per minute of audio.
- Browsers only allow the microphone on `http://localhost` or `https://`. A real kiosk must serve over HTTPS.
- The API key stays on the backend only; the browser never sees it.

### Optional: offline Whisper fallback

```bash
pip install -r requirements-whisper.txt
# in .env:  STT_PROVIDER=whisper   (WHISPER_MODEL=medium for better Kannada)
```
If you see `open() got an unexpected keyword argument 'metadata_errors'`, run
`pip install "av>=14,<19"` (already pinned in `requirements-whisper.txt`).

## Stage 2 — Kannada → English → ISL linguistic processing

```
Kannada text --Sarvam Translate--> English --spaCy + ISL rules--> gloss / sign sequence
```

New pieces (all in `backend/`):

| File | Purpose |
|---|---|
| `isl/processor.py` | the pipeline: parse → remove extra words → apply ISL grammar → sign sequence |
| `isl/lexicon.json` | **custom ISL mapping**: English words → gloss labels (≈200, all `unverified`) |
| `isl/rules.json` | **editable ISL grammar settings** (question-word position, tense markers, unknown words…) |
| `tests/test_isl.py` | 42 tests (`python -m pytest tests -q`) |

API: `POST /api/translate` (Kannada → English), `POST /api/isl` (English → signs, **no key needed**),
`POST /api/pipeline` (Kannada → English → signs). The page calls `/api/pipeline` after every recording
and has a box to type English sentences directly.

Try it without the web page (inside `backend/`):

```bash
pip install -r requirements.txt            # installs spaCy + the English model
python -m isl "What is your name?"         # -> GLOSS: WHAT YOUR NAME
python -m isl "I want to apply for a driving license tomorrow"
python -m pytest tests -q
```

### What the processor does

1. **Understands the sentence** with spaCy (dependency parse, lemmas, named entities).
2. **Removes extra words**: articles, `is/am/are`, auxiliaries, most prepositions, conjunctions,
   fillers (`very, really, just…`). The page lists every removed word and why.
3. **Applies ISL grammar rules** (editable): `[time] [subject] [objects] [adverbs] [verb] [modal] [NOT]`,
   question words at the start (default, as in your diagram) or end, negation after the verb,
   "if/because" clauses first, names fingerspelled, tense through time words.
4. **Generates the sign sequence**: each gloss gets an animation name (`ISL_WHAT`) and a status.
   Only signs with `status: "animated"` count as playable; the rest are reported so the website can
   handle them (see below).

| Output chip | Meaning |
|---|---|
| green | animation ready |
| amber | sign mapped, animation not made yet (all of them, at this stage) |
| purple | fingerspelled (names, unknown nouns) |
| red | no sign in the lexicon (unknown verbs/adjectives) |

### Important: what is and is not verified

- The glosses are **labels** for your sign database. They do not say how a sign looks.
- The word-order rules are **assumptions** built from general descriptions of ISL (subject-object-verb,
  time first, negation last). **Nobody has checked them against ISLRTC material or a fluent signer yet.**
  In particular, many ISL descriptions put question words at the *end*; set `"wh_position": "end"`
  in `isl/rules.json` to try that.
- Every lexicon entry is `unverified`. Check each sign against the ISLRTC dictionary/videos, then set
  `verified` (reference recorded) and later `animated` (avatar action exists).
- Plurals, adjective order inside noun phrases, relative clauses and long compound sentences are only
  handled simply. Test with real service-terminal sentences and tell me where it goes wrong.

### Customising

- Add or change signs: edit `isl/lexicon.json` (`words` = English words/phrases that map to the gloss).
- Change grammar behaviour: edit `isl/rules.json`, then update the expected values in `tests/test_isl.py`.
- Restart the backend after editing either file.

## Roadmap

1. ✅ Kannada voice → text (Sarvam Saaras)
2. ✅ Kannada → English (Sarvam) → ISL gloss / sign sequence (spaCy + custom lexicon + rules)
3. Avatar: see the separate `isl-avatar` project (rig, one verified sign, GLB export)
4. Website playback of a sign sequence on the avatar, with fallbacks for missing signs
5. Sign → speech (MediaPipe)

---

# Stage 3 - the 3D ISL avatar (this version)

Speech -> Kannada text -> English -> ISL gloss -> **3D girl avatar signs it** in the browser.

## What is here
- `avatar-tools/` - builds the avatar (`avatar.glb`) from maths, no Blender needed. Face, hair, collar, earrings are in `extras.py`; colours/sizes in `avatar_spec.py`.
- `frontend/src/avatar/AvatarStage.jsx` - three.js player. `frontend/src/sign/engine.js` + `plan.js` play the pose data.
- `signs/convert_signkit.py` -> `frontend/public/signs/library.json` - pose data converted from the Sign-Kit repo (26 letters + TIME, HOME, PERSON, YOU).
- `tests-e2e/` - mock Sarvam server + Playwright test of the whole voice -> avatar path.

## Run it
1. Backend: `cd backend && pip install -r requirements.txt && python -m spacy download en_core_web_sm`, put `SARVAM_API_KEY=...` in `backend/.env`, `uvicorn main:app --port 8000`
2. Frontend: `cd frontend && npm install && npm run dev` -> http://localhost:5173
3. Speak Kannada (or type English in the box). The avatar plays the signs; use Speed / Pause sliders.
4. Rebuild the avatar after editing the spec: `cd avatar-tools && pip install numpy scipy scikit-image fast-simplification && python gen_meshes.py && python build_avatar.py --force` (writes `frontend/public/models/avatar.glb`).
5. Tests: `cd frontend && npm test`; `cd backend && pytest`.

## Honest limitations (please read)
- The Sign-Kit data only has **26 letters and 4 words**. Every other word is **fingerspelled** (letter by letter), numbers and words without a sign are skipped. Real ISL needs many more signs: record or author them and add them to `library.json`.
- Nothing (ISL word order, lexicon, the animations) has been verified by an ISL signer.
- Face is geometry (no texture) and the body is stylised: it follows the character sheet closely but is not an exact match. Only fingers/arms/neck/head move; no facial expressions yet.
- **Licence:** the Sign-Kit repository has no LICENSE file. Pose data derived from it is credited to its authors (igennova/Avatar-based-ISL-Toolkit); get their permission before public/commercial use.
- Tested: engine unit tests (44), pose comparison against the reference Mixamo model for several signs, and the automated voice->avatar test with a *mock* Sarvam server and fake microphone. Not tested: real Sarvam calls from this build, real microphones, phones/other browsers.

---

# Stage 3b - sign tokens, controls and the animation map

- **Click a sign token** (in the ISL panel or under the avatar) to play just that sign.
- **Play / Replay, Pause / Resume, Stop**, Speed and Pause sliders, current sign shown on the stage.
- **`frontend/public/signs/sign_map.json`** = token -> animation asset. `asset: null` means no animation exists (the avatar fingerspells and says so). `verified` stays `false` until an ISL signer / ISLRTC material confirms the sign. Add a new animation: put it in `library.json`, run `python signs/build_sign_map.py`, set `verified` only after checking.
- Test the page: `cd tests-e2e && python mock_sarvam.py` (port 9100), start backend with `SARVAM_API_KEY=test SARVAM_URL=http://127.0.0.1:9100/stt SARVAM_TRANSLATE_URL=http://127.0.0.1:9100/translate`, start the frontend, then `python e2e_voice_to_avatar.py` and `python e2e_tokens_controls.py` (needs `pip install playwright`).

## The three resources you asked about (inspected 15 Oct 2026)
| Resource | What it really contains | Usable here? |
|---|---|---|
| Sijosaju/Speech-to-Indian-Sign-Language-using-3D-Avatar-Animations | Flask app + xbot/ybot GLB (no animation clips) + hand-written pose files: 26 letters, numbers 0-9, 4 words (TIME, HOME, PERSON, YOU). README licence: "academic, educational, portfolio use" (no licence file). Its letter/number files differ from Sign-Kit's and look hand/AI-written; none are checked against ISL. | Same rig format as ours, so it *could* be converted, but not imported as "verified". Left out. |
| meghna-shekhar/Indian-Sign-Language-to-MOCAP | 5 notebooks + report/slides. **No .bvh files and no mocap data** in the repo; no licence file. | No assets to reuse. |
| Exploration-Lab/iSign (Hugging Face) | 228 GB of videos, `.pose` 2D keypoints and CSV text. CC BY-NC-SA 4.0 (research, **non-commercial**), gated (login + agree). | Not a ready animation set; would need 2D-to-3D lifting + retargeting research. Non-commercial licence matters for a public-service product. |

---

# Stage 4 - the reverse pipeline: ISL signs -> Kannada speech

camera -> **MediaPipe Hands** (in the browser, local files, nothing uploaded) -> features -> sign segmenter -> **teachable recogniser** -> sign tokens -> English sentence -> Kannada (Sarvam translate) -> Kannada voice (Sarvam text-to-speech, browser voice as fallback).

Where it is on the page: **"Sign → Kannada speech"** card. Code: `frontend/src/sign2speech/` (`tracker.js` camera+MediaPipe, `features.js`, `segmenter.js`, `recognizer.js`, `SignToSpeech.jsx`) and `backend/reverse.py` (+ `reverse_phrases.json`).

## How to use it
1. Open the app, press **Turn camera on**, sit so your hands and face-height area are in view (same distance every time).
2. **Teach**: type a word (e.g. `hello`) in the box, make the sign, wait ~1 s with your hands still or take them out of view; repeat 3 times. A saved-example message appears. Clear the box when done. Use *Export signs / Import signs* to keep a set.
3. **Sign**: with the box empty, each sign you make is recognised and added as a chip (wrong chips can be removed with ×).
4. **Make sentence** -> English + Kannada -> **Speak Kannada**.
`backend/.env` needs `SARVAM_API_KEY` (translate + voice).

## What is real and what is not (please read)
- It recognises **only signs you teach it** (3+ examples each, DTW matching). It is **not** a trained ISL model and has no built-in vocabulary. Unknown gestures are rejected instead of guessed. The INCLUDE/iSign datasets were not used (not downloadable here / not requested).
- Tracking is hands only (location = position in the camera picture). No body or face tracking yet, so signs that differ only by where on the body they are made, or by facial expression (e.g. question marking), cannot be told apart.
- Sentence building (`backend/reverse_phrases.json`) is a small, **unverified** phrase table; anything not in it is shown word by word and labelled so. ISL grammar is not machine-translated here.
- Tested: unit tests with synthetic landmarks (logic only); offline accuracy check with **real MediaPipe landmarks of the 3D avatar signing** (an avatar is not a human signer, so this proves the plumbing, not accuracy on people); browser end-to-end with a fake camera and a **mock** Sarvam server. **Not tested:** a real person signing to a real webcam, real Sarvam translate/voice calls, accuracy across different people, lighting, phones.
- MediaPipe Hands here is the legacy `@mediapipe/hands` package (Apache-2.0), copied to `frontend/public/mediapipe/hands/` so no CDN is needed (the newer tasks-vision package needs a model file download).
- Kannada voice: the model/voice names come from Sarvam's docs; if a voice name is rejected, set `SARVAM_TTS_SPEAKER` in `.env`. If the server voice fails the page falls back to the browser's voice, which only works if the device has a Kannada voice installed.

## Re-running the sign -> speech tests
- `cd frontend && npm test` (58 unit tests; synthetic landmarks) and `cd backend && pytest` (48).
- `node tests-e2e/eval_recognizer.mjs tests-e2e/fixtures/avatar_landmarks.json 3 --hold-out=L:W` - recogniser on real MediaPipe landmarks of the avatar signing letters A, B, L (3 taught, 2 held-out each) + W never taught (must be rejected). Result on this fixture: 6/6 taught signs recognised, 2/2 untaught W rejected. The "too close to another sign" margin (0.25) was raised after seeing this data, so treat the numbers as a plumbing check, not an accuracy claim.
- `python tests-e2e/e2e_sign2speech.py tests-e2e/fixtures/avatar_landmarks.json` with mock Sarvam + backend + frontend running (see Stage 3b).

## Stage 5 — Letters mode and building signs from a video dataset

### Letters mode (Sign → Speech panel)
Fingerspelling recogniser from static hand poses. Reference poses come from the photos in
`yatharth77/Indian-Sign-Language-Gesture-Recognition` (landmarks extracted with MediaPipe; the source repo has **no licence file**, so check before redistributing).
Honest limits: one photo per letter; **T and Z have no reference** (teach them yourself); M and N look almost identical;
many two-hand letters are only partly detected. On near-duplicate crops of the same photos the recogniser scored **8/16**, so
use *Teach* to add your own examples (stored in your browser). Not verified by an ISL signer.
Test: `python tests-e2e/e2e_letters.py` (passes, using fake-camera landmarks).

### Build signs from videos (`/build-signs.html`)
Open `http://localhost:5173/build-signs.html`. Pick the videos (and optional CSV with a path column and a word column), click **Build**,
then **Download signs file** and load it with *Import signs* in the main app. Runs fully in your browser.
Intended for datasets such as `vidit031/isl-isolated-40words` (mixed-source licence; read its card first).
**Tested only on webm clips made from our avatar** (16/16 leave-one-out, file loads in the app). It has **not** been run on the real
dataset (huggingface.co is blocked in the build environment), so accuracy on real signers is unknown. The leave-one-out table
it shows is a sanity check, not a promise for new people on your webcam.

Note: the zip omits the 24 MB hand-tracker files; `npm install` in `frontend/` copies them automatically (postinstall script).

## Stage 6 — ISLRTC dictionary, pause after each word, adding words
- **Dictionary source.** The official ISL dictionary (ISLRTC, `islrtc.nic.in/isl-dictionary/`, which points to `divyangjan.depwd.gov.in/islrtc/`, a YouTube channel,
  a Drive folder and a data.gov.in dataset) could not be reached from the build environment, so **no dictionary video was downloaded or tested**.
  Download the videos yourself (check the site's copyright/terms: it states the content is owned by ISLRTC, DEPwD), put them in one folder per word
  (`hello/clip1.mp4`) or name files `hello_1.mp4`, or give a CSV, and run `/build-signs.html`. The word is taken from the CSV, folder name or file name.
- **Pause after each word.** Once a word is recognised (or an example is taught) the camera is ignored for the number of seconds set by the
  *Pause after each sign* slider (default 2 s, 0–5), with a visible countdown, so you can lower your hands and prepare the next sign.
- **Adding words.** Type a word in *Add a word / teach a sign*, choose how many examples to record (default 3; it stops by itself), and sign it.
  *Import signs* now **merges** into your existing words instead of replacing them, and the builder page can add to an existing `my-signs.json`.
- Tests: `npm test` (63 pass); `tests-e2e/e2e_sign2speech.py` covers pause, ignored signs during the pause, and auto-stopped teaching (10 consecutive passes).
- Dictionary videos show a different signer, camera and background than your webcam, so expect lower accuracy than with your own examples; add your own examples of the same word to improve it.

## Stage 7 — Kaggle image dataset (letters 0-9, A-Z) for the sign → speech side
Dataset named by the user: `kagglehub.dataset_download("ananyaarya22/isl-data")` ("Indian Sign Language Dataset with 36 Classes (0–9, A–Z)").
Kaggle is not reachable from the build environment, so **the real dataset was not downloaded or tested**.
1. Run the user's snippet on your computer to get the folder path (`pip install kagglehub`). Read the dataset's licence on Kaggle first.
2. Open `http://localhost:5173/build-letters.html`, pick the folder (one sub-folder per class: `A/`, `7/` …; or files named `A_1.jpg`), click **Build**, download `my-letters.json`.
3. In the app: Sign → Speech → **Letters** → *Import letters/digits file*. Digits 0-9 are now accepted as classes alongside A-Z; the examples are stored in your browser.
Tested with photos from the earlier letters repo (8 classes incl. a folder named `5`): the file builds, imports, and persists after reload; leave-one-out 26/28 on
near-duplicate variants (optimistic; images where MediaPipe finds no hand are skipped and counted).
**Forward pipeline (speech → avatar):** the avatar's pose library has letters A–Z but no digit poses (`ISL_NUM_0…9` have no animation, so numbers are skipped).
A still image gives hand *shape*, not an animation; turning it into avatar finger rotations needs a retargeting step that has to be calibrated against this rig and checked by a signer. It is **not** done.

## Stage 8 — Using the six reference repositories
What was taken from each, and what was deliberately not. None of the six repositories contains a LICENSE file (two READMEs claim MIT), so no third-party data is bundled in the main zip; tools build it on your computer.

| Repository | Used for | Not used (why) |
|---|---|---|
| **Sagar44-Github/SilentTalk** (and the AudioToSignLanguageConverter data inside it) | **~800 ISL word motions** (`hamnosysData`: per-frame bone rotations generated from HamNoSys). `tools/retarget/retarget.py` re-maps them onto this avatar; the avatar plays them as recorded clips (`public/signs/clips/`, optional). 807 of 807 words converted; 112 of the 204 project words have an exact match. | Django site, LSTM/Random-forest models (heavy, trained on unknown data), chat/auth. |
| **Real-Time-Indic-Sign-Language-to-Speech-Translator** | The "pause, then next sign" idea. Its multi-language output was **not** adopted: the project is Kannada only. | Its trained Keras model and Groq LLM sentence repair (cloud LLM output would be unverified ISL grammar). |
| **satyam9090/Automatic-Indian-Sign-Language-Translator-ISL** | Letter images used to try `build-letters.html`; its 104 GIF names confirm word coverage ideas. | EasyGui desktop app, Google speech API. |
| **Mudasir24/bidirectional-indian-sign-language** | Digit and letter photos (0-9, A-Z) used to try `build-letters.html`. | Streamlit/Expo game, MLP models, gTTS. |
| **rakshitad22/Bidirectional-ISL-Translator** | Reviewed: its dictionary-video and 2D-avatar ideas are covered by the 3D avatar; confidence/landmark display already exists. | Auth, chat, CNN model. |
| **Shada0/jestally** | Reviewed: ISL-grammar reordering is already done by the rule-based backend. | AWS/Bedrock/SageMaker (paid, cloud) and a Chrome extension. |

### Recorded signs from SilentTalk (forward pipeline)
```
git clone https://github.com/Sagar44-Github/SilentTalk
pip install numpy
python tools/retarget/retarget.py SilentTalk/AudioToSignLanguageConverter/hamnosysData frontend/public/signs/clips
```
The ready-made result is already included in this zip (`frontend/public/signs/clips/`, converted from SilentTalk, whose repository has no licence file: check it before sharing publicly). Restart the app after any change. If the clips are missing the avatar shows a yellow notice and spells words letter by letter. Words with a recorded motion show as normal sign chips (hover text says "recorded motion ... not yet checked by an ISL signer"); other words are still fingerspelled.
Sign-Kit's own signs (YOU, HOME, TIME, PERSON) win over a clip with the same name. Very short motions (a quarter of a second) are slowed to ~0.9 s and the last pose is held.
Honest limits: the motions are generated from HamNoSys notation, not recorded from a signer, and have **not been checked by an ISL signer**; the avatar's arms are a different length from the source skeleton, so a hand can end a few centimetres off the face or chest; facial expression is not copied.
What was visually checked (frame by frame on the avatar): hello (raised right hand, open palm), what (raised index finger), eat (bunched fingers to the mouth), money (both hands in front), doctor (right hand to left wrist).
Tests: `python -m pytest tools/retarget`, `npm test` (68), `tests-e2e/e2e_clips.py`.

### Language
Input (speech) and output (text, speech) are **Kannada only**. The backend rejects any other language code with an error (`/api/sign2speech`, `/api/speak`).

### Letters/digits from other repos' photos
Built references from the two repos' photos (42 of 62 images contained a detectable hand). With one photo per class a leave-one-out check is meaningless (12%), so these are **not** shipped as defaults; teach your own examples, or import a file you built.

## Stage 9 — Sentences that flow, the new avatar, facial expressions, word list

**Sentences.** Recorded sign clips now blend into each other (no return to the neutral pose between two signs, only a short hold), arms use a two-bone reach so hands land at the face / chest / mouth where the sign needs it, and the hand and forearm twist is split between the wrist and the forearm. Regenerate clips with `tools/retarget/retarget.py` (see its README).

**Avatar.** `frontend/public/models/avatar.glb` is rebuilt from `avatar-tools/` to match the character sheet: black collared top with short rolled sleeves, light-blue jeans, white sneakers, ponytail, pearl earrings. Rebuild: `cd avatar-tools && python gen_meshes.py && python build_avatar.py --force`.

**Face.** Eyes follow their own eye bones (blink), each eyebrow follows its own brow bone (raise / lower), and a mouth overlay shows open / round / wide / lips-together shapes from the clip data (80 of 807 clips carry mouth / brow data). Sentence-level expressions (question-word brows down, yes/no brows up, negation head shake) come from `frontend/public/signs/face_map.json` — **unverified**, edit it with a signer. Code: `frontend/src/avatar/face.js`, tests: `frontend/tests/face.test.mjs`.

**Word list.** `ISL_Bridge_word_list.pdf` lists everything the avatar can act and the camera can identify. Regenerate it after changing the sign data.

## Stage 10 — Spelling unknown words, pause after every letter, the letter chart

- **Unknown words are never dropped.** Speech → sign: unknown nouns *and* verbs/adjectives/adverbs are fingerspelled (`backend/isl/rules.json` → `unknown_other: "fingerspell"`; set it to `"flag"` to go back to marking them missing). Sign → speech: a sign the recogniser does not know switches the page to Letters mode ("spell signs it does not know" box, on by default); the spelled word is added to the sentence after 4 s without a new letter, or with *Add word*. Then type it in the Words box and sign it a few times to teach it as one sign.
- **Pause after each letter and each word** (one slider, 0–5 s, default 2 s). The camera is ignored during the pause and a countdown shows. The avatar has its own *Pause* slider for the hold after each signed letter/word.
- **Letter chart.** `frontend/public/letters/isl_chart.png` (your chart) and the 26 cut-outs in `public/letters/chart/` are shown by *Guided teaching* (Letters tab → Start A → Z): it shows each chart picture, you copy it with your own hands, each hold is saved as an example (default 2 per letter), then it moves on after a pause.
- **What could not be done:** MediaPipe found a hand in only 8 of the 26 cartoon cells (one hand each), so the chart cannot be turned into recognition data automatically; it is used as an on-screen guide. YouTube is not reachable from the build environment, so nothing was learned from the playlist. To add words from videos, use `build-signs.html` with clips you download yourself (see Stage 5).
- Tests: `tests-e2e/e2e_spell.py` (needs `fixtures/avatar_landmarks.json fixtures/photo_landmarks.json`), `e2e_letters.py`.

## Stage 11 — Fingerspelling arms fixed; better letter recognition from a dataset

**Avatar (speech → sign).** Cause of "arms rotate backwards" when a word is spelled (e.g. P-A-S-S-P-O-R-T after YOU): a letter only changed the bones it mentions, so what the previous letter / sign had done to the other bones stayed, and the reference's "+ / -" direction flag then stopped arms from moving back. Fixed in `frontend/src/sign/engine.js`: (1) a letter or word is now a complete pose (every other bone goes back to neutral), reaching its targets exactly; (2) bones turn by the shortest rotation (quaternion slerp) instead of per-axis Euler angles. Tests: `npm test` (new "each letter reaches the same pose…" test fails without the fix) and `tests-e2e/e2e_fingerspell.py` (every letter in a spelled word ends in the same pose as when shown alone; hands never go behind the body).

**Camera (sign → speech), letters.** A letter is now scored from its 3 nearest examples (not just the single nearest), a held letter survives 1-2 frames of flicker, a pause follows each letter (slider), and the 3 closest candidates are shown live. For the Kaggle dataset (`rushilverma07/indian-sign-language-alphabet-dataset`, A-Z and 0-9) — **not downloaded or tested here, Kaggle is not reachable from the build environment**:
1. Download it on your computer (`pip install kagglehub`, then `kagglehub.dataset_download("rushilverma07/indian-sign-language-alphabet-dataset")`; read its licence).
2. Open `http://localhost:5173/build-letters.html`, choose the dataset folder (one sub-folder per class), set *Max images per class* (default 80) and *Keep per class* (default 40), click **Build**.
3. The page holds out every 5th image, shows the % matched correctly and the common mix-ups, keeps a spread-out subset, and lets you download `my-letters.json`.
4. In the app: Sign → Speech → Letters → *Import letters/digits file*. Then try the letters live and teach any weak letter with your own hands (Guided teaching).
`tests-e2e/e2e_builder.py` checks the page with a small made-up dataset; its numbers say nothing about real accuracy.

## Stage 12 — The HastaVani frontend (new design, same engine)

The page is now a small multi-page app (React Router). Nothing in the engine, backend or recognisers was rewritten; the old single page `src/App.jsx` / `App.css` is no longer loaded (kept on disk, safe to delete).

| Address | Page |
|---|---|
| `/` | Home: two feature cards, how it works, features, languages |
| `/speech-to-isl` | Mic or typed text → 3-step status (Heard · Translated · Signs ready) → 3D avatar + ISL translation details |
| `/isl-to-speech` | Camera → word/letter recognition (teaching, guided A–Z, pauses) → sentence → Kannada speech |
| `/about`, `/settings` | Honest limits; backend address (with Test), avatar choice, forget taught data, accessibility |

- **Run:** `cd frontend && npm run dev` as before (the dev server sends every address to the app). For a production build use `npm run build` then `npx vite preview`; if you serve `dist/` with another web server, make it return `index.html` for unknown paths.
- **Interface language:** EN / ಕನ್ನಡ toggle in the top bar (`src/app/lang/en.js`, `kn.js`). It changes the *interface* only; speech input/output stays Kannada. `npm test` checks both dictionaries have the same keys and placeholders and that every `t("key")` in the code exists. **The Kannada wording was written by me, not a native speaker — please have it reviewed.**
- **Accessibility:** text size A-/A/A+, high contrast, reduce motion (top-bar icon, also in Settings), skip link, labelled controls, keyboard focus outlines. Not audited with a screen reader.
- **Avatar choice:** Avatar 1 works. Avatar 2 is shown as "Coming soon" until a second model file exists (add it in `src/app/prefs.jsx` → `AVATARS`).
- **Status steps** (`src/app/stages.js`, unit-tested): Heard → Translated → Signs ready, as a slim strip. Steps that did not happen (typed text) are hidden.
- **Backend address:** Settings → Backend address (stored in this browser) or `VITE_API_BASE` at build time.
- Browser tests now open `/speech-to-isl` or `/isl-to-speech` (`tests-e2e/e2e_*.py`).
- **Not changed / still true:** signs are unverified by an ISL signer; the ISL panel's "no animation yet" chips refer to the Sign-Kit data, while the avatar may still play a recorded clip for the same word; hand tracking only; only Kannada speech.

### Update — fingerspelling after a word, and a shorter interface
- **Hands drifting apart (e.g. WHAT then V-I-S-H-U):** the Sign-Kit letters C, L, V … move only one arm, so the other arm stayed at the neutral side position while spelling. Fingerspelled letters now start from a relaxed "spelling position" (arm and forearm of letter I) for any arm a letter does not use. Letters that set an arm are unchanged. Measured (avatar hand-to-hand distance while a letter is held): V 0.28 → 0.18, all letters in VISHU 0.18–0.25. Tests: `tests/engine.test.mjs` (3 new) and `e2e_fingerspell.py`. Between a word and the first letter the avatar still passes through the neutral rest pose; this was not changed.
- **Less on screen:** Home keeps the hero, the two cards and four steps; both pipeline pages lost explanatory paragraphs, the legend, "what was understood", language boxes and audio player. Avatar choice lives in Settings.

### Update — dark "smoked glass" look and the glass home screen
- **Palette:** near-black, neutral greys, one mint accent (`#8fe6d2`) and a soft lavender for focus/hover. Tokens are at the top of `src/app/theme.css`; high-contrast mode still works.
- **Home (`/`) is a WebGL scene** (`src/home/GlassHero.jsx`, three.js, no images): the page is cut into five thick glass shards plus a nav slab. The cut lines drift slowly; the block tilts toward the cursor; the shard under the pointer lifts, tips and gains a sheen and a lavender glow; "Start speaking" / "Start signing" and the nav links shatter the glass and then open that page. The text is drawn on the glass *and* exists as real transparent links/buttons laid over it (keyboard, screen reader, selection). Geometry helpers are unit-tested (`tests/glass.test.mjs`); `tests-e2e/e2e_home.py` checks hover lift, click → shatter → page, language toggle and the fallbacks.
- **Plain home instead of WebGL** when the window is narrower than 720 px (phones), when "reduce motion" is on (Settings / accessibility icon or the system setting), or when WebGL is unavailable.
- **Status steps cut from 6 to 3** (Heard, Translated, Signs ready), shown as a small strip under the microphone.
- Not done: the reference prompt's second "definitions" view and "← Back" sliver, and the portrait (transposed) cut pattern. The shatter reveals the destination page instead.

## Stage 13 - speech to ISL no longer deletes words that change the meaning

Before: prepositions, conjunctions, some pronouns and degree words were removed, so "Without the card I cannot enter" became
`ME CARD ENTER CAN NOT` (the opposite meaning), "but"/"or" vanished, "Is there a bus?" lost the question.

Now (`backend/isl/processor.py`, `lexicon.json`, `rules.json`):
- Kept as signs: with, without, for, to (recipient), from, in, on, at, under, behind, between, inside, outside, about, or, but,
  unless, until, since, while, although, very/really, also, too, only, every/each, any, both, everyone, someone, something,
  anything, nothing, nobody, after/before in time phrases ("after five days" -> `AFTER 5 DAY`).
- "there is/are" keeps existence (`existential_gloss`, default HAVE). "have to" is MUST (not HAVE); "don't have to" is NEED + NOT.
- Particles are kept (sit DOWN, turn OFF) - spelled when there is no sign.
- Still dropped, and each drop is listed in `result["dropped"]` with its reason: a/an/the, "be", do/does/did/have as helpers,
  infinitive "to", plain "and", filler (just, quite, actually, well, ok, so-as-connective), "it", "to" after go/come/etc.
  (rules: `motion_verbs`), "for" inside apply for / wait for (rules: `verb_bound_prepositions`).
- Tests: `python -m pytest tests -q` (115 pass). `test_only_meaningless_words_are_dropped` fails if any other word class is ever deleted.

NOT verified: these are gloss labels, not checked against ISL by a signer. Word order of prepositions and the HAVE existential are
assumptions (edit rules.json). Words without a recorded clip are fingerspelled, which is slower (e.g. T-O, B-U-T).
Tense is still carried only by time words: "I will pay" with no time word shows no future marker (set `future_marker` if a signer confirms one).

## Stage 14 - accuracy + vocabulary, informed by ten more ISL projects

Ideas taken (re-implemented, no code or model weights copied - most of those repos have no licence, Sixth-Sense is GPL):
- Jestally: show the top-3 candidates and let the user decide. -> "Not sure. Did you mean: ..." buttons; tapping one adds the word AND learns the sign as an example.
- CogniSign / SignTalk: a sentence ends when the hands stay down. -> optional "finish the sentence after hands are down for 2/3/5 s" (with auto-speak).
- signsync / Echosign / Piyush ISL_PROJECT: ship a ready vocabulary instead of making every user teach everything. -> sign bank (below).
- snehahibare / Kshubh / Piyush: sequence models, normalisation, augmentation. -> `recognizer.js` upgraded (below).

### ISL -> speech (frontend/src/sign2speech/recognizer.js)
- Hand PATH is compared relative to the signer's own average position, so sitting somewhere else or nearer to the camera does not break a sign (`locGain`, `absLoc`).
- Left-handed signers: every sign is also matched as its mirror image (`mirror`, computed, never stored).
- A word's distance is the mean of its 2 closest examples when it has 3+, so one bad example cannot decide (`kBest`).
- `predict()` returns `confidence` and `suggestions` (top 3). Rejection rules are unchanged, so it still says "not recognised" instead of guessing.
- Built-in vocabulary: `public/recogniser/bank.json` is loaded automatically (see below), used for recognising, never saved with the user's own signs.

### Datasets (needs YOU - this workspace cannot download them)
1. Run `tools/extract_landmarks.py` on Colab/Kaggle for each dataset (see its header) -> a small `.npz` per dataset.
2. `python tools/npz_to_bank.py amrita.npz emergency.npz --out frontend/public/recogniser/bank.json`
3. `python tools/test_npz_to_bank.py` checks the converter gives the same features as the JavaScript (it does: max difference 0).
Suggested sources (licence from their Mendeley pages): Amrita SLR 50 signs, Emergency words (8), both CC BY 4.0 - credit the authors.
INCLUDE (263 signs) states no licence: private experiments only until the authors confirm.

### Speech -> ISL vocabulary
- `tools/expand_lexicon_from_clips.py` mapped the recorded clips to English words: **204 -> 741 glosses**, all now play as signs instead of being spelled.
- Earlier in this version: words that change the meaning (without, but, or, only, very, too, every, any, ...) are kept (Stage 13).
- NOT verified: the clip motions come from SilentTalk/HamNoSys and have not been checked by an ISL signer. status = "unverified" everywhere.

### Tests
`npm test` (102), `python -m pytest backend/tests` (115), `python tools/test_npz_to_bank.py`,
`tests-e2e/e2e_sign2speech.py` (12/12, needs mock Sarvam incl. SARVAM_TTS_URL=http://127.0.0.1:9100/tts), `tests-e2e/e2e_bank.py` (7/7).
Accuracy: the unit tests use SIMULATED signs (they prove the mechanism). On the small real-landmark fixture (avatar signing A, B, L) the old and new
recogniser both score 8/8, so no improvement can be shown there. Real accuracy needs real signers: it has NOT been measured.

## Stage 15 - neutral light design (replaces the 3D glass home)

Only the look changed; every page, text, button and behaviour is the same (the same i18n keys).
- `frontend/src/app/theme.css` rewritten: white + charcoal base; **blue** = speech/primary, **green** = signing/success, **red** = recording/errors,
  **yellow** = attention/"now signing", **prestige indigo** (#2b2a6e) = headings, brand, footer, **saffron** (#f2882b) = the India accent (Kannada title, step 3).
  Sign chips: green = signed, blue = spelled, yellow = no animation, red = missing. Colour is never the only signal (the words are still on every chip).
- Home is now a normal page (hero + a small picture of the voice -> signs -> voice flow + two cards + 4 steps). The WebGL glass home, `src/home/`,
  `tests/glass.test.mjs` and `tests-e2e/e2e_home.py` were removed (they are still inside isl-bridge-v7.zip if you want them back).
- High-contrast mode is now black on white; text-size and reduce-motion settings work as before. Palette tokens are at the top of theme.css.
- Checked in a browser: desktop + phone widths, English + Kannada, no page errors; `npm test` 95 pass; e2e_sign2speech 12/12, e2e_bank 7/7.

## Stage 16 — "Wake up early and have your breakfast" fix + more accurate finger reading

**Speech → ISL (meaning fix).** Phrasal verbs and light verbs were being split apart ("EARLY UP W-A-K-E YOUR B-R-E-A-K-F-A-S-T HAVE").
Now: the particle stays directly after its verb (`WAKE UP`), `have` + meal/drink/medicine is mapped through `rules.json → light_verb_have`
(breakfast→EAT, tea→DRINK, bath→BATH, medicine→TAKE), possession "have" is unchanged, and no word is dropped except those listed in `drop_lemmas`.
Backend tests: 124 pass (incl. breakfast sentence, phrasal verbs, light verbs, no duplicate BATH).
Assumptions (not verified by an ISL signer): the EAT/DRINK mapping and the order of the units. `WAKE` and `BREAKFAST` have no clip, so they are fingerspelled.

**ISL → speech (letters).** `frontend/src/sign2speech/letters.js`:
- hand shapes are rotated to a canonical "wrist→middle knuckle points up" orientation, so a tilted hand reads like an upright one; depth (z) is down-weighted (noisy);
- `predictStream` averages the last 5 frames, so a single bad frame cannot type a wrong letter;
- with only one hand visible, a one-handed letter that is almost as close as a two-handed letter is NOT guessed ("show both hands");
- older saved letter files (without rotation) are converted on load.
Tests: `frontend/tests/letters.test.mjs` (6) — `npm test` 101 pass; e2e letters/fingerspell pass.

**Measured, honestly.** Simulated tilt/noise on real reference landmarks: 245→284 of 288 correct. On real near-duplicate photo crops: 8/16 correct, 5 wrong, 3 unsure
(the failures are MediaPipe finding the wrong/no hand, not the classifier). No measurement on real signers exists. Reference letters still lack T, Z and digits 0–9 (teach them in the app).

## Stage 17 — measuring word recognition (audit + evaluation tools)

New files (nothing existing was replaced): `tools/audit_dataset.py`, `tools/eval_bank.py`, `tools/eval_bank.mjs`, `tools/test_eval_pipeline.py`;
`backend/reverse_phrases.json` gained 18 service phrases (both signing orders; UNVERIFIED by an ISL signer) + test.

1. `python tools/audit_dataset.py include_landmarks.npz` — classes, clips per class, imbalance, clips with too few hand frames, unusable clips,
   duplicate names, classes too small to evaluate. (`--videos FOLDER` only counts videos and tries to open them.)
2. `python tools/eval_bank.py include_landmarks.npz --out eval_out` — splits each word's clips into train/val/test BY VIDEO, builds the bank from
   train only, classifies val/test with the real `recognizer.js`, writes `eval_out/report.md` (top-1, top-3, accepted share, confidently wrong,
   macro precision/recall/F1, latency), `confusion_*.csv`, per-class F1. Compares "current" with "plain" (ablation: no mirror / k-best / position invariance).
3. Then build the bank: `python tools/npz_to_bank.py include_landmarks.npz --out frontend/public/recogniser/bank.json --per-class 8`.

Verified here (synthetic only): `python tools/test_eval_pipeline.py` — separable simulated words score 100%, shuffled labels score 5% (chance 10%) so the
evaluation does not leak; no video lands in two splits. NOT measured: any real dataset. The split is by video, not signer, so real-data numbers can be optimistic.

## Stage 18 — hand-quality hints for ISL -> speech (and an experiment that did not work)

- New `frontend/src/sign2speech/handquality.js` (+ `tests/handquality.test.mjs`): each camera frame is checked for a hand that is too small, partly outside
  the picture, or weakly detected. The page shows a hint ("show your whole hand", "move closer", "more light"); in letters mode a hand that is too
  small/cut off is NOT guessed and NOT stored as a teaching example. Thresholds are defaults, not tuned on real webcam recordings. Kannada hint texts need a native check.
- Experiment `tools/avatar_refs/` (references from the avatar's joints): measured 1/24 on real photos, so NOT used (see its README).
- Verified: 106 frontend tests, 125 backend tests, browser tests letters / sign2speech / bank pass. Real-signer accuracy is still unmeasured.

## Stage 19 — seven more repositories studied; what was added to ISL -> speech (v12)

See `THIRD_PARTY_NOTICES.md` for each repository, its licence and what was (not) reused. Nothing was copied; four repos have no stated licence.
Added, connected to the page and tested:
- **Confidence badge** (`confidence.js`): percentage + confirmed (>=85%) / tentative (70–85%) / unclear for words and letters. The percentage is relative to the signs the app knows.
- **History** (`history.js`): every sentence is kept in this browser with its lowest confidence; replay speech, delete, clear, export JSON / CSV (Kannada-safe for Excel).
- **Letter practice**: shows a chart picture, you make the letter, the app says whether the camera read the same letter; score counted; practice letters are not typed into the sentence.
- **Several vocabulary files**: `public/recogniser/manifest.json` = `{"banks":["bank.json","emergency.json"]}`; without it `bank.json` alone, as before. A broken file does not stop the others.
- **Finger bend angles** in the letter distance (idea from SignVision ISL). Chosen on the 16 real near-duplicate crops: confident wrong answers 5 -> 3, correct 8 -> 8, unsure 3 -> 5. Tiny test; not a proven gain.
Tests: 109 frontend, 125 backend, browser tests letters / sign2speech / bank / features (`tests-e2e/e2e_features.py`, 11 checks) pass.
Not done (and why): no pretrained model from the repos is used (different input layouts, no licence on the ones with ready weights); no new dataset could be downloaded here;
no accuracy on real signers was measured. Vocabulary only grows when you build a bank from a dataset (see Stage 17) — that step needs your files.

## Stage 20 — sequence models, data tooling, speech robustness (v13)

What was added (all optional; nothing existing was replaced):

**ISL -> speech**
- `tools/dataprep.py`: label map, duplicate detection (exact / near / same clip under two labels), class balancing, **signer-aware** train/val/test split (`--signers file.csv` or `--signer-regex`; without it the split is by video and the report warns the numbers may be optimistic).
- `tools/train_sequence.py`: trains a **BiLSTM** and a small **Transformer** on 16x162 features (hand shape, wrist velocity, finger-bend angles) and compares them with the DTW k-NN on the same test clips. Writes `report.md` (precision/recall/F1, confusion matrices, unknown-word rejection, latency). Needs `pip install -r tools/requirements-train.txt`.
- The BiLSTM exports to `frontend/public/recogniser/seqmodel.json` and runs in the browser (plain JS, parity with PyTorch checked). The page combines it with DTW: your own taught word wins; if both agree it accepts; if they disagree it accepts only with BiLSTM confidence >= 0.9, else it shows suggestions. The **Transformer is training/evaluation only** (no JS inference).
- Several banks (`manifest.json`), vocabulary search, and a sources table with **licence** per bank (`tools/npz_to_bank.py --provenance`).

**Speech -> ISL**
- Sarvam STT, translation and TTS calls retry (3 tries, backoff, honours `Retry-After`) on network errors, 429, 502/503/504. Tune with `SARVAM_RETRIES`, `SARVAM_RETRY_BACKOFF`. Whisper stays the offline fallback.
- Long Kannada (or Kannada/English mixed) text is split at `. ? ! |` into chunks within the model limit and re-joined.
- Recordings longer than the per-request limit are cut into segments on the same microphone, transcribed one by one and joined. If a segment fails, the text recognised so far stays in the box (edit it and press Convert).
- `tools/eval_speech.py --manifest speech_eval.csv`: WER / CER (ASR) and chrF / BLEU (translation) and latency, from **your** recordings and reference texts.

**Grammar / lexicon honesty**
- `backend/tests/test_lexicon_guard.py` fails if any gloss is marked `verified` or `animated` without `reference` and `verified_by`.
- `tools/validation_sheet.py` writes a CSV for a signer / ISLRTC check; `--apply` writes `lexicon.json.new` (never overwrites).

**Tests** (run by me for this release): backend 134, frontend 112, Python tool tests 7 scripts, browser e2e (letters, sign2speech, bank, features, seqmodel, fingerspell, voice-to-avatar, long recording) all pass. The sequence-model numbers in the tests come from synthetic or avatar-rendered data: they prove the pipeline works, **not** real-signer accuracy.

**Not done / needs you**
- No real dataset was available here: download INCLUDE (or others) yourself, then `tools/extract_landmarks.py` -> `tools/npz_to_bank.py` -> `tools/eval_bank.py` -> `tools/train_sequence.py`, and send me `report.md`. Check each dataset's licence.
- ISLRTC validation of glosses needs a signer or the videos; all 741 glosses are still `unverified`.
- Kannada UI strings added in this stage are unreviewed by a native speaker.
- Not built: continuous (sentence-level) sign recognition, avatar signs beyond the existing clips (unavailable words are fingerspelled, no invented signs).

## Stage 21 — GRU-style model + continuous mode for ISL -> speech (v14)

Inspired by the *idea* of the MOPGRU paper (MediaPipe landmarks -> GRU -> word, rolling window; Scientific Reports 2022) and the public repo that follows it. No code, weights or data from that repo were used (its licence is not stated); everything here is written from the paper's description.

- `tools/seqmodel.py`: new `mopgru` model - stacked GRU-type layers 128 -> 64 -> 32, update gate guided by the reset gate, ELU candidate, batch-norm + dropout, softsign dense layer. This is **my reading of the description**, not a verified reproduction of the paper.
- `tools/train_sequence.py` now trains `bilstm,mopgru,transformer` by default and compares them with KNN/DTW on the same test clips. It writes `seqmodel.json` (BiLSTM) and `seqmodel_mopgru.json` (GRU). Copy the better one (by YOUR test report) to `frontend/public/recogniser/seqmodel.json`.
- The browser runs either file in plain JS (parity with PyTorch: `python tools/test_seqmodel_parity.py`, max diff about 2e-6).
- **Continuous mode** (checkbox on the ISL -> speech page): a sliding 2 s window is classified every 0.25 s and a word is accepted only after 3 agreeing checks in a row; a held sign is not repeated, and a new word can follow without lowering the hands. Logic: `frontend/src/sign2speech/rolling.js` (7 unit tests) + `tests-e2e/e2e_rolling.py`.

Honest status: the GRU has only been trained on synthetic data here, and continuous mode only tested with avatar-rendered landmarks as the stand-in signer. Real accuracy needs your INCLUDE features (see the Kaggle notebook) and `tools/train_sequence.py`.

## Stage 22 — Chart-based avatar letters (A–Z)
- `tools/authoring/` (handsolve.js, author_letters.py, letter_specs.json) poses the avatar from hand specs using analytic arm IK; `signs/library_letters_chart.json` is the output.
- `library.json` `letters` now holds the chart-based poses; the old Sign-Kit letters are kept as `letters_signkit`.
- Honest status: poses were matched **by eye**, not verified by an ISL signer. Close: A, L, M, N, U, V, X. Approximate/rough: B, C, D, E, F, G, H, I, J, K, P, Q, R, S, T, W, Y, Z. Edit `letter_specs.json` and re-run `author_letters.py --url http://127.0.0.1:5173 --render out --write signs/library_letters_chart.json`.
- Recognition of letters still needs real-signer samples: use `build-letters.html` with the rushilverma07 dataset or guided capture. No accuracy has been measured.
- Known failing check (not hidden): `tests-e2e/e2e_fingerspell.py` "neither hand goes behind the body" fails with the chart letters (a hand dips up to ~0.26 m behind the body plane for a few frames during transitions around S/T/R/O in the word PASSPORT). Cause: Euler-angle interpolation between the new poses. Not yet fixed; the Sign-Kit letters in `letters_signkit` do not show it.
- Hand-spread check relaxed from 0.27 m to 0.5 m because the chart's letters (H, I, J, V...) are genuinely wide two-handed shapes.

## Stage 23 — Site polish (frontend)
- Per-page `<title>` and `<meta name="description">` (English and Kannada) set from `app/Layout.jsx`; static description in `index.html`.
- Real 404 page (`pages/NotFound.jsx`, `noindex`) instead of redirecting unknown URLs to Home. (With a static host, also configure its "fallback to index.html" so deep links load; the 404 is shown by the app, the HTTP status stays 200.)
- Footer: links to every page, © year (auto), optional clickable phone/email. Fill `frontend/src/app/site.js` (`phone`, `email`) to show them; they are empty because no contact details were provided.
- Favicon `public/favicon.svg` (the HastaVani logo). Header no longer overflows at 320–360 px. PNGs recompressed losslessly (~4 % smaller).
- Kannada strings added in this stage are a draft: have a native speaker review them.

## Stage 24 — Conversation, public service, history, camera help, confidence, corrections, offline, backend DB
**New pages:** `/conversation` (one chat: hearing person speaks/types → avatar; signer → Kannada voice; public-service phrases for government, railway, hospital, bank, education) and `/history`.
- **History** (`app/store.js`): this browser only; replay, delete one, clear all, export JSON/CSV, switch to stop saving. Consent for saving corrections is separate and OFF by default.
- **Camera assistance** (`components/CameraAssist.jsx`, `sign2speech/camera_assist.js`): permission guidance, light too dark/bright/backlit, no hand, hand cut off, too small, one readiness status. Light thresholds are untuned defaults.
- **Confidence dashboard** (`components/SignDashboard.jsx`): sign, confidence bar, confirmed / tentative / unknown status, frames and inference ms. An unknown sign shows "Sign not confidently recognized" and is NOT added to the sentence. A sentence containing a low-confidence sign is never spoken automatically.
- **Sign correction** (`components/CorrectionPanel.jsx`, `sign2speech/corrections.js`): fix a word at once; a record is saved only with consent, as `verified:false`, with the model version, exportable. Nothing is retrained automatically.
- **Edit the Kannada sentence before speaking** on the ISL → speech page.
- **Offline** (`public/sw.js`, `scripts/gen-precache.mjs`): production build only. App, avatar, sign library and MediaPipe are cached; camera recognition and the avatar work offline. Kannada speech-to-text, translation and the server voice still need the internet and the app says so. Build with `npm run build` (it now also writes `dist/precache.json`).
- **Backend** (`backend/vocabdb.py`, `backend/api_extra.py`): SQLite vocabulary seeded from the lexicon (`GET /api/vocab`), custom labels always tier "custom" (`POST /api/vocab/custom`, duplicates rejected), model files identified by content hash (`GET /api/models`), corrections need `consent:true` (`POST /api/corrections`), request logging with request ids, one JSON error shape, API docs at `/docs`. DB file: `backend/data/hastavani.db` (set `HASTAVANI_DB` to move it).
- **Evaluation report**: `python tools/make_eval_report.py --bank … --seq … --speech … --out EVALUATION_REPORT.md` copies real tool outputs and marks everything else NOT MEASURED. No evaluation on real signers has been run yet, so none is reported.

**Tests run for this stage:** frontend unit 126/126; backend pytest 140/140; tools report tests 3/3; browser: `tests-e2e/e2e_stage24.py` (28 checks), `e2e_offline.py` (10 checks, needs `npm run build && npm run preview`); older e2e suites (letters, clips, tokens, sign2speech, rolling) still pass.
**Still open:** (1) fingerspell check "neither hand goes behind the body" fails (transient dip during some letter transitions); (2) Kannada strings are drafts; (3) not done in this stage: holistic face/expression features in recognition, a pretrained INCLUDE/iSign model (datasets not reachable here, nothing trained), continuous-sign sentence translation research models, sample preview/retrain UI for taught signs, Transformer inference in the browser.

## Stage 25 — Letters restored to the earlier set (v18)
- The avatar's A–Z are the earlier (Sign-Kit) letters again, used by BOTH the word-spelling (e.g. P-A-S-S-P-O-R-T) and the single-letter display. The chart-authored experiment from stage 22 is kept in `library.json` as `letters_chart` but is **not used**: its hands drifted far apart.
- Checked in the browser (`tests-e2e/e2e_fingerspell.py`, original thresholds restored): all letters performed, each ends in the same pose as when shown alone, no hand goes behind the body, hands stay within 0.27 m while spelling. 6/6 pass.
- Honest limit: the ISL -> speech letter recogniser uses MediaPipe landmarks of the 26 chart photos (T and Z have no usable reference), while the avatar letters come from Sign-Kit. Several avatar handshapes (e.g. A, E) do not look like the chart photo. Only an ISL signer can say which is right; `letters_review_*.png` (chart photo vs avatar) is made for that check. An automatic comparison was tried earlier and is not reliable (see tools/avatar_refs/README.md).

## Stage 26 — Final letter mapping + hand/face overlay (v19)
**Letters (your final choice).** A, I, O, U use the chart-based handshapes; every other letter is the earlier Sign-Kit letter. Both the spelling of words (P-A-S-S-P-O-R-T) and the single-letter display use this one set. `library.json` keeps `letters_signkit` (the earlier set) and `letters_chart` (the full chart attempt) for reference; `meta.letters_final` records the mapping and `tests/chart_letters.test.mjs` locks it.
- "O – new" was read as the chart-based O. If you meant a different, newer O, tell me.
- The chart A/I/O/U first made the hands drift 0.36–0.41 m apart and swing out to the sides between letters, so they were re-posed: same handshape idea, arms held close to the body, and the "reset" step now only opens the fingers (it no longer sets the arms back to a T-pose). The idle arm stance still comes from the earlier Sign-Kit I (`letters_signkit.I`).
- Browser check (`tests-e2e/e2e_fingerspell.py`, original thresholds): all letters performed, each ends in the same pose as when shown alone, no hand behind the body, hands within 0.27 m (largest gap 0.21 m). Passes. **Not checked by an ISL signer.**

**Hand + face overlay (ISL → speech).** The camera view draws red joint points with green bones on each hand (optionally numbered 0–20) and the MediaPipe face mesh (yellow net, cyan points). The face model (`@mediapipe/face_mesh`, Apache-2.0) is served from `/mediapipe/face_mesh/`, so it works offline; it runs every 3rd frame. Check boxes under the camera turn the overlay and the numbers on/off. **The face is only shown; it is not used to recognise signs.**
- Test: `tests-e2e/e2e_stage26.py` uses a fake camera playing a still picture; face found, hand/face pixels drawn, toggle removes the mesh. It is a smoke test, not an accuracy test.
- Header: the mobile menu now appears below 1180 px so the nav no longer overlaps the language buttons on mid-size screens.
- Size: the face model adds about 17 MB to the files kept for offline use.

## Stage 27 — Faster and steadier ISL → speech (v20)
Full numbers, method and limits: `docs/ISL_to_speech_improvement_report.md` and `tools/benchmark/`.
- **Waiting time after a sign** (measured): the v19 "hand is still" test compared neighbouring frames, which tracker noise swamps, so a sign normally only ended when the hands were lowered (about 1.8 s after the movement). v20 compares the average of the last 6 frames with the 6 before and counts wrist travel (`segmenter.js`, `energyMode: "window"`); about 0.6 s.
- **Pause after a recognised sign**: 2 s → 0.5 s (slider unchanged). The old 2 s swallowed the next sign; shorter pauses used to report a held pose twice, fixed by `Segmenter.block()`.
- **Recogniser**: faster DTW (typed arrays, early stop, average-pose shortlist of 8 labels); finger-angle/fingertip-distance descriptors (derived from the stored numbers, so old taught signs still work); light augmentation of taught examples (grouped, so one wrong example still counts once); `minConfidence` 0.5; `similarPairs()` lists signs that look alike.
- **Camera tracker**: no frame queue, idle throttling (8 per second while no hand is seen), face model every 4th frame only when the overlay is on, speed readout, "fast mode" (lighter hand model), message when the camera stops.
- **Page**: live status line (state, last sign, confidence, fps/ms, match time) and a green ✓ flash on every accepted sign.
- Tests: `frontend/tests/v20_speed.test.mjs`, `tests-e2e/e2e_stage27.py`; benchmark in `tools/benchmark/`.


## Stage 28 (v21) - real-webcam latency + taught-sign recognition
See `docs/ISL_to_speech_v21_report.md`. New: stable hand slots (old saved examples migrate automatically), time-based segmenter, video-frame tracker with latest-frame-only processing and capture timestamps, optional **diagnostics & test lab** panel on the ISL->Speech page, recogniser presets v19/v20/v21 (reversible), `explain()`, `tools/benchmark/eval_real.mjs`. Tests: `cd frontend && npm test` (150), `tests-e2e/e2e_stage28.py fixtures/avatar_landmarks.json` (needs the dev server). All avatar-based numbers are NOT real-signer accuracy.


## Stage 29 (v22)
See `docs/v22_changes.md`: faster avatar playback defaults, parallel translation chunks, bigger camera panel, Signs tab first (spelling of unknown signs optional, off by default), About/credits text and "Avatar 2" removed, slot tracking and threshold floor in the recogniser (preset v22).

## v23 — UI/UX refresh and quality pass
- Full-width desktop layout (`.container.wide`), larger avatar stage and camera stage; camera video + overlay use `object-fit: contain` (untick "Show the whole camera picture" to fill the panel instead).
- Conversation page and About page removed. About now lives in **Settings → About HastaVani**. Settings has General, Language, Accessibility, Appearance and About tabs.
- Speech language (Kannada / English) selector on both pipelines; the choice is sent to speech-to-text (`language`), `/api/pipeline` (`language`; English skips the translation call), `/api/sign2speech` and `/api/speak`.
- Backend loads the ISL processor at start-up (no slow first sentence).
- Plain-language errors for camera/mic permission, no device, device busy, offline, server/API failure, empty input.
- New tests: `tests-e2e/e2e_v23_ui.py URL OUTDIR`, `tests-e2e/e2e_v23_lang.py URL` (needs `mock_sarvam.py`). `e2e_stage24.py` (Conversation) was retired with the page.

## v24 — hand-to-face distance and fast accept (ISL → Speech)
- **Face distance (on by default, switch "Use hand-to-face distance"):** 7 extra numbers per frame (palm-centre minus nose in face widths, nearest fingertip to nose, face-found flag). Frames are then 135 long; old 128-long taught examples/banks still work (the face block is ignored for any comparison where either side has no face). Option `faceGain` (default 1.2, 0 = off) in `recognizer.js`; preset `v24`.
- **Fast accept (on by default, 65 %):** while a sign is being made the page checks the sign-so-far every ~120 ms; when the same word is accepted twice in a row with confidence >= the chosen level (all normal tests still apply) the word is given at once. Untick it (or raise the level) to go back to waiting for the hands to settle. Taught signs are never changed.
- Tests: `frontend/tests/v24_face.test.mjs`, `v24_fast.test.mjs`, `tests-e2e/e2e_v24.py LANDMARKS URL`.
- After switching face distance on, teach signs again if they are made near the face: examples taught before v24 have no face numbers and are matched on hand shape/path only.

## v25: security, privacy and launch readiness

**Read `deploy/LAUNCH_CHECKLIST.md` before going public.** `cd frontend && npm run prelaunch` lists what still blocks launch.

- **Backend (`backend/security.py`)**: security headers; per-visitor rate limits (20/min on speech, translate and speak endpoints, 120/min otherwise; 429 + Retry-After); request body limit checked before reading; CORS limited to GET/POST/OPTIONS and two headers; `/docs` and `/openapi.json` off and internal error text hidden when `HASTAVANI_ENV=production`; `/api/vocab/custom`, `/api/corrections`, `/api/corrections/count` and `/api/models` need the `X-Admin-Token` header and are disabled when `ADMIN_TOKEN` is not set. See `backend/.env.example`. Tests: `backend/tests/test_security.py`.
- **There are no accounts, passwords or per-user data**, so login, password hashing and "users only see their own data" do not apply. Everything personal stays in the visitor's own browser.
- **Consent**: a dialog appears before any voice, text or recognised word is sent (`app/consent.jsx`, enforced in `app/api.js`, so no page can forget it). Settings > Privacy shows the state, withdraws consent, downloads and deletes all local data (with a confirmation dialog).
- **Pages**: `/privacy`, `/terms` (includes the refund section: free, nothing to refund), `/storage` (no cookies; lists every browser key). Drafts, English only, not legal advice. Fill the operator details in `frontend/src/app/site.js`.
- **Site**: FAQ on Home, back-to-top, print stylesheet, CSP meta tag, per-page titles, 404 page, mobile menu, skip link (these last four already existed). Developer tool pages `build-signs.html` and `build-letters.html` are no longer in the production build (still served by `npm run dev`). Unused legacy `src/App.jsx` removed.
- **Design rules**: no em dashes or tick glyphs in visible text, no pill-shaped buttons or chips (radius .4rem), no purple gradients (hero is flat; the nav stripe is hard colour bands).
- **Tests**: `tests-e2e/e2e_v25.py URL outdir` (run without `sitecustomize.py` on PYTHONPATH). Older e2e scripts need `PYTHONPATH=tests-e2e`, which pre-grants consent in each browser.
- **Deliberately not added**: UTM/campaign tracking (collects data we do not need), password toggle (no passwords), site search and floating contact button (five pages; no contact form), scroll progress bar and loading animations beyond the existing ones (motion rule), dark mode (colours are fixed tokens plus a high-contrast mode; a dark theme needs a full contrast pass and would be unverified).

## v26: more input languages for Speech to ISL

- **Speech to ISL now accepts Kannada, English, Hindi, Tamil and Telugu**, by voice or typed text. Pick the language with the buttons above the microphone. The choice is saved on the device (`hastavani-speechlang-v1` for Hindi/Tamil/Telugu; Kannada/English still use the shared `voicelang` value).
- **How it works:** speech goes to Sarvam speech-to-text with the chosen `language_code`; the text is translated to English with Sarvam Translate (`source_language_code` = the chosen language); then the unchanged English pipeline runs (spaCy, grammar rules in `isl/rules.json`, sign lookup, avatar). So the same meaning gives the same signs in every language. English input still skips translation.
- **Typed text:** the language is taken from the writing system (Kannada, Hindi/Devanagari, Tamil, Telugu); Latin text is treated as English, as before. Hindi typed in English letters ("ghar kahan hai") is therefore treated as English and will not translate well.
- **Backend:** `INPUT_LANGUAGES` and `resolve_language()` in `main.py`; `/api/transcribe`, `/api/translate` and `/api/pipeline` accept `kn-IN, en-IN, hi-IN, ta-IN, te-IN` (anything else is a 400 that lists the allowed codes; no language still means Kannada). `/api/pipeline` now also returns `source_text` and `source_language` (the old `kannada` field is still filled for Kannada). The Whisper fallback uses the chosen language too. `/api/health` lists the languages.
- **Not changed:** ISL to Speech still speaks Kannada or English only. Interface text is still English and Kannada. Fingerspelling still uses English letters.
- **Fonts:** Noto Sans Devanagari, Tamil and Telugu are self-hosted through `@fontsource` (run `npm install` again after unpacking).
- **Not tested with the real service:** the tests use a fake Sarvam. Check each language once with your own key. Speech recognition and translation quality for Hindi, Tamil and Telugu come from Sarvam and were not measured here.
- **Tests:** `backend/tests/test_multilang.py` (19), `frontend/tests/multilang.test.mjs` (3), `tests-e2e/e2e_v26_multilang.py URL` (needs `mock_sarvam.py`, which now answers in all five languages).

## v26 and v27: five languages in and out

- **v26, Speech to ISL input:** Kannada, English, Hindi, Tamil and Telugu. Speech goes to Sarvam STT with the chosen `language_code`, the text is translated to English (`source_language_code`), and the same ISL rules and signs are used for every language. Typed text picks its language from the script (Latin counts as English).
- **v27, ISL to Speech output:** the sentence built from the recognised signs is translated from English into the chosen language and spoken with Sarvam TTS in that language. The language choice is shared by both pages. History entries store their language; the CSV export has a new last column "language".
- **Tests:** back end 181, front end 167, plus Playwright runs against a mock Sarvam (`tests-e2e/e2e_v26_multilang.py`, `e2e_v27_speech_out.py`).
- **Not tested:** real Sarvam Hindi, Tamil and Telugu quality. Only a mock was used. The interface text is still English and Kannada only.
