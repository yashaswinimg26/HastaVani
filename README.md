# HastaVani (ಹಸ್ತವಾಣಿ)

**Two-way communication between spoken language and Indian Sign Language (ISL), in Kannada, English, Hindi, Tamil and Telugu.**
Speak or type, and a 3D avatar signs it. Sign to your camera, and hear it spoken.

Built as a B.E. mini project (to be extended into a major project) at Maharaja Institute of Technology Mysore, for public service terminals such as counters and help desks.

> **Status: working prototype, not a finished product.** Signs are machine-generated and have **not been verified by an ISL signer**. Recognition accuracy on real signers has **not been measured**. Real Sarvam AI speech for Hindi, Tamil and Telugu has not been tested by the authors. Read [Honest limitations](#honest-limitations) before relying on it.

![Speech to ISL page, Hindi input](docs/images/speech-to-isl.png)

## Contents
- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Languages](#languages)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Using ISL to Speech](#using-isl-to-speech-teach-by-showing)
- [Tests](#tests)
- [Privacy and security](#privacy-and-security)
- [Honest limitations](#honest-limitations)
- [Before you put it online](#before-you-put-it-online)
- [Credits and licences](#credits-and-licences)
- [Authors](#authors)

## What it does

| Direction | Input | Output |
|---|---|---|
| **Speech to ISL** | Voice or typed text in Kannada, English, Hindi, Tamil or Telugu | The ISL gloss sequence (with the words that were dropped), played by a 3D avatar. Words with no stored sign are fingerspelled. |
| **ISL to Speech** | Signs made in front of the webcam | Recognised words, a sentence, and that sentence spoken in Kannada, English, Hindi, Tamil or Telugu |

Also included: history of sentences, speed and pause controls, English and Kannada interface, camera help (light, distance, hand position), confidence display with correction, offline use of the app shell, a consent dialog, and legal pages (drafts).

## Screenshots

| Home | ISL to Speech (Tamil output) |
|---|---|
| ![Home](docs/images/home.png) | ![ISL to Speech page](docs/images/isl-to-speech.png) |

Screenshots were taken with a test setup: a fake speech service (so the Hindi and Tamil text is sample text, not real Sarvam output) and no live signer.

## How it works

### Speech to ISL

```mermaid
flowchart LR
  A[Voice or text<br/>kn / en / hi / ta / te] --> B[Sarvam speech-to-text]
  B --> C[Sarvam Translate<br/>to English]
  C --> D[spaCy parse]
  D --> E[ISL grammar rules<br/>rules.json]
  E --> F[Sign lookup<br/>sign map + fingerspelling]
  F --> G[3D avatar<br/>three.js]
```

1. The browser records audio (or takes typed text). The language is chosen with the picker; typed text is detected from its script.
2. The server sends audio to Sarvam speech-to-text with the chosen `language_code`, then translates the text to English. English input skips translation.
3. `backend/isl/processor.py` parses the English with spaCy, removes words ISL usually omits (articles, auxiliaries, copulas, prepositions), reports every removed word with its reason, and reorders the rest using the editable rules in `backend/isl/rules.json` (time first, question words last, and so on).
4. Each gloss is matched to a stored sign (pose library or retargeted clip). Unknown words are fingerspelled letter by letter, and the page shows which method was used.
5. The browser plays the result on the avatar.

Because everything after translation runs on English, **the same meaning gives the same signs in every input language**.

### ISL to Speech

```mermaid
flowchart LR
  A[Webcam] --> B[MediaPipe Hands + Face Mesh<br/>in the browser]
  B --> C[135-number feature vector<br/>per frame]
  C --> D[Segmenter<br/>start / end of a sign]
  D --> E[Few-shot recogniser<br/>DTW on taught signs]
  E --> F[Accept or say unknown]
  F --> G[Words to sentence<br/>reverse phrases]
  G --> H[Sarvam Translate]
  H --> I[Sarvam text-to-speech<br/>kn / en / hi / ta / te]
```

- **All camera processing happens in the browser.** Video is never uploaded.
- The recogniser is **teach-by-showing**: you show a sign two or three times and it matches new attempts with dynamic time warping (DTW). There is no pretrained neural model in use. An optional BiLSTM pipeline exists in `tools/` and `frontend/src/sign2speech/seqmodel.js` but ships without trained weights.
- A sign is accepted only if it is close enough to a taught example, clearly closer than the second-best sign, and confident enough. Otherwise the answer is "unknown".
- A hand-to-face distance feature separates signs made at the face from the same hand shape made elsewhere. A fast-accept rule gives the word as soon as it has been confidently recognised twice in a row.
- The sentence is built from the words (`backend/reverse.py`, `reverse_phrases.json`), translated from English into the chosen language and spoken.

### The avatar

The avatar is **generated by code, not modelled by hand**: `avatar-tools/` defines the body as signed-distance shapes, meshes them with marching cubes, adds a Mixamo-named skeleton and automatic skin weights, and writes `frontend/public/models/avatar.glb`. Change the spec and rebuild:

```bash
cd avatar-tools
pip install numpy scipy scikit-image fast-simplification
python gen_meshes.py && python build_avatar.py --force
```

## Languages

| Language | Code | Speech to ISL input (voice / text) | ISL to Speech output (voice) |
|---|---|---|---|
| Kannada | `kn-IN` | yes | yes |
| English | `en-IN` | yes | yes |
| Hindi | `hi-IN` | yes | yes |
| Tamil | `ta-IN` | yes | yes |
| Telugu | `te-IN` | yes | yes |

- One language picker is shared by both pages; the choice is saved in the browser.
- The interface text is English and Kannada only.
- Hindi typed in English letters is treated as English. Typed text is detected from its writing system (Devanagari is treated as Hindi).
- Fingerspelling uses English letters.
- The quality of recognition and translation for each language comes from [Sarvam AI](https://www.sarvam.ai); it has not been measured here.

## Tech stack

| Part | Tools |
|---|---|
| Front end | React 18, Vite 5, three.js, MediaPipe Hands and Face Mesh (self-hosted, no CDN), service worker, i18n (English / Kannada) |
| Back end | Python, FastAPI, httpx, spaCy 3.8 (`en_core_web_sm`), SQLite |
| Speech and translation | Sarvam AI: speech-to-text (`saaras:v4`), translate (`mayura:v1`), text-to-speech (`bulbul:v3`). Optional offline fallback for speech-to-text: faster-whisper |
| Avatar | NumPy, SciPy, scikit-image, custom glTF writer |
| Fonts | Inter, Sora, Noto Sans Kannada, Devanagari, Tamil and Telugu (all self-hosted) |

Free and open-source tools only, except the Sarvam AI web service (free tier, needs a key).

## Project structure

```
.
├── backend/            FastAPI app: main.py (speech, translate, ISL), reverse.py (sentence and speech),
│   ├── isl/            ISL grammar processor, rules.json, lexicon.json
│   └── tests/          pytest tests
├── frontend/           React app
│   ├── src/pages/      Home, Speech to ISL, ISL to Speech, History, Settings, legal pages
│   ├── src/sign2speech/  tracker, features, segmenter, recogniser, sentence logic
│   ├── src/avatar/     three.js avatar player
│   ├── public/signs/   sign library, sign map, retargeted clips
│   └── tests/          unit tests (node --test)
├── avatar-tools/       scripts that generate the avatar .glb
├── signs/              scripts that build the sign map
├── tools/              dataset, benchmark and (optional) sequence-model tools
├── tests-e2e/          browser tests (Playwright) and a mock speech service
├── deploy/             nginx example and LAUNCH_CHECKLIST.md
├── docs/               reports and the old stage-by-stage notes (DEVELOPMENT_LOG.md)
└── THIRD_PARTY_NOTICES.md
```

## Getting started

**You need:** Python 3.10 to 3.13, Node.js 18 or newer, and a free Sarvam AI key from <https://dashboard.sarvam.ai>.

```bash
git clone <your-repository-url>
cd <repository-folder>
```

### 1. Back end

```bash
cd backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt    # includes the spaCy English model
cp .env.example .env               # Windows: copy .env.example .env
# edit .env and set SARVAM_API_KEY=your_key
uvicorn main:app --reload --port 8000
```

Check it: open <http://localhost:8000/api/health>. It lists the languages and whether the key is set.

### 2. Front end (second terminal)

```bash
cd frontend
npm install        # also copies the MediaPipe files into public/mediapipe
npm run dev
```

Open <http://localhost:5173>. The dev server forwards `/api` to the back end on port 8000. Allow the microphone for Speech to ISL and the camera for ISL to Speech. A consent dialog appears before anything is sent to the cloud.

### 3. Production build

```bash
cd frontend && npm run build && npm run preview     # preview on http://localhost:4173
```

For a real deployment see `deploy/nginx.conf.example` and `deploy/LAUNCH_CHECKLIST.md`.

### Without a Sarvam key

Typing English text works without a key (it skips translation). Everything that needs speech or translation (voice input, other languages, spoken output) needs the key. For speech-to-text only, an offline fallback exists: `pip install -r requirements-whisper.txt` and set `STT_PROVIDER=whisper` in `.env`.

## Configuration

Set in `backend/.env` (copy of `.env.example`). Nothing here should ever be committed.

| Variable | Meaning | Default |
|---|---|---|
| `SARVAM_API_KEY` | Your Sarvam AI key (required for voice, translation and spoken output) | empty |
| `SARVAM_MODEL` | Speech-to-text model | `saaras:v4` |
| `SARVAM_TRANSLATE_MODEL` | Translation model | `mayura:v1` |
| `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER` | Text-to-speech model and voice (blank voice = default) | `bulbul:v3` |
| `STT_PROVIDER` | `sarvam` or `whisper` (offline fallback) | `sarvam` |
| `HASTAVANI_ENV` | `production` turns off `/docs` and hides internal error text | unset |
| `CORS_ORIGINS` | Comma-separated site addresses allowed to call the API | local only |
| `ADMIN_TOKEN` | Enables the admin endpoints (vocabulary edits, corrections, models). Unset means those are disabled | unset |
| `RATE_LIMIT_PER_MIN`, `RATE_LIMIT_HEAVY_PER_MIN` | Per-visitor limits (all endpoints, and speech/translate/speak endpoints) | 120, 20 |
| `TRUSTED_PROXY` | Set to `1` only behind a reverse proxy you control | unset |
| `MAX_BODY_MB` | Request size limit | 26 |

## Using ISL to Speech (teach by showing)

1. Open **ISL to Speech** and turn the camera on. Stand so your hands and face are visible with good light (the camera helper tells you if not).
2. Type a word in the teach box, then show that sign. Repeat two or three times. Letters have their own mode and a letter chart.
3. Sign normally. Recognised words appear as chips. Uncertain signs are shown as suggestions ("did you mean ...") and are never added or spoken automatically.
4. Press **Make sentence**, optionally edit the text, choose the output language, then **Speak**.
5. Your taught signs stay in this browser and can be exported and imported as a JSON file.

Taught signs must be shown again if you change the hand-to-face setting, because older examples have no face numbers.

## Tests

```bash
# back end (the speech service is replaced by a fake; no key needed)
cd backend && pip install -r requirements-dev.txt && python -m pytest -q

# front end unit tests
cd frontend && npm test

# browser tests: start tests-e2e/mock_sarvam.py, the back end (pointing at the mock, see docs/DEVELOPMENT_LOG.md),
# and the front end, then for example:
pip install playwright && python tests-e2e/e2e_v26_multilang.py http://localhost:4173
python tests-e2e/e2e_v27_speech_out.py http://localhost:4173
```

At the last full run: back end 181 passed, front end 167 passed, browser tests for the multilingual input and output passed, accessibility check (axe-core) found 0 violations on all 10 pages. One older browser test (`e2e_tokens_controls.py`) has a known timing failure that is not caused by recent changes.

`frontend/package.json` also has `npm run prelaunch`, which lists what still blocks a public launch.

## Privacy and security

- **Camera video never leaves the device.** Hand and face tracking run in the browser.
- Voice and text are sent to the server and on to Sarvam AI **only after the visitor agrees** in a consent dialog. Withdrawing consent, exporting and deleting the stored data are in Settings > Privacy.
- No accounts, no cookies, no tracking. History, taught signs and settings stay in the browser's local storage.
- The server sets security headers, limits request size and rate, allows only listed origins, and keeps the Sarvam key on the server only.
- The privacy policy, terms and storage pages are **drafts** written from what the software does. They are not legal advice and must be reviewed before public use.

## Honest limitations

- **Signs are unverified.** All 741 vocabulary glosses are marked `unverified`. The word signs come from the Sign-Kit pose library (4 words, 26 letters) and from retargeted recorded clips (807); none has been checked by an ISL signer. An ISL signer who saw the prototype said informally that the signing looked correct; that was not a formal evaluation.
- **The grammar rules are working assumptions** (they are in an editable file so an expert can correct them).
- **Recognition accuracy on real signers is unknown.** Benchmarks used recordings of the project's own avatar: on 180 held-out clips, about 43% were recognised correctly, and when the system did answer, 92.8% of answers were right (at 30 fps). These numbers show the mechanics work; they are not a claim about real people.
- **The recogniser only knows the signs it was taught**, one sign at a time. It does not read facial expressions, only hand-to-face distance.
- **No trained neural model is shipped.** Nothing here was "trained" on real signer data.
- **Real Sarvam output for Hindi, Tamil and Telugu is untested** by the authors; tests use a fake service.
- Interface text is English and Kannada only.

## Before you put it online

Read `deploy/LAUNCH_CHECKLIST.md`. The main open items: operator details and domain in `frontend/src/app/site.js` are empty on purpose, the legal pages need a lawyer's review, and **the sign data from third parties has no licence on file** (Sign-Kit, the SilentTalk-derived clips, the letter chart). Confirm permission or remove them before any public or commercial use.

**Add a `LICENSE` file** for your own code before publishing the repository. None is chosen yet, and without one, others have no right to reuse it.

## Credits and licences

See `THIRD_PARTY_NOTICES.md`. In short:
[Sarvam AI](https://www.sarvam.ai) (speech, translation, text-to-speech), [MediaPipe](https://developers.google.com/mediapipe) (hand and face tracking), [three.js](https://threejs.org), [spaCy](https://spacy.io), [FastAPI](https://fastapi.tiangolo.com), [React](https://react.dev), [Vite](https://vitejs.dev), [Noto fonts](https://fonts.google.com/noto) (SIL OFL), the [Sign-Kit](https://github.com/spectre900/Sign-Kit-An-Avatar-based-ISL-Toolkit) avatar toolkit, the [INCLUDE](https://zenodo.org/records/4010759) dataset (used for study), and the ISLRTC ISL dictionary as a reference for signs.

## Author

- Yashaswini M G

