# ISL → speech recognition benchmark (v20)

Measures the chain  **landmarks → features → segmenter → recogniser → rolling / pause gate**  and compares the frozen v19 code
(`baseline_v19/`) with the code the app runs now (`frontend/src/sign2speech/`) on the SAME clips.

**What the data is.** There is no real-signer dataset and no trained word model in this project (the recogniser learns the signs the user
teaches, 3 examples each). So the clips are real **MediaPipe Hands landmarks of the avatar** signing 30 signs (26 letters + HOME, PERSON, TIME, YOU),
one avatar body, finger noise of 0.07 rad per clip, and six camera conditions: std, far (0.6x), near (1.35x), shift, dim (0.45 brightness), bright (1.7).
Set A (`data/tuning_set_A…gz`): 3 taught + 6 test clips per sign; used to choose settings.
Set B (`data/heldout_set_B…gz`): 6 new clips per sign (another seed), never used for choosing; the numbers in the report come from B (taught from A's 3 clips/sign).
**Numbers describe this avatar set only, not real people.** Tracker noise is not in the clips, so the harness adds jitter to the landmarks (`--jitter`, default 0.0012 = about 0.8 px on a 640 px picture).

```bash
# reproduce (no rendering needed, the landmark files are included)
cd isl-bridge-v20
zcat tools/benchmark/data/tuning_set_A.landmarks.json.gz > /tmp/A.json
zcat tools/benchmark/data/heldout_set_B.landmarks.json.gz > /tmp/B.json
node tools/benchmark/bench_pipeline.mjs --landmarks /tmp/B.json --train /tmp/A.json --impl baseline --jitter 0.0012
node tools/benchmark/bench_pipeline.mjs --landmarks /tmp/B.json --train /tmp/A.json --impl current  --jitter 0.0012
# try other options:  --opts '{"augment":0}'  --seg '{"energyMode":"frame"}'  --roll '{"stepMs":150}'  --pause 1000  --loo 1
```
To make new clips: `render_avatar_clips.py` (needs the dev server and Playwright) then `extract_avatar_landmarks.py` (runs the real MediaPipe files).
`results/` holds the JSON of every run quoted in the report (with confusion matrices).
