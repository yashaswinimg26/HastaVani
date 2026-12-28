# EXPERIMENT (not used by the app): references taken from the 3D avatar

Idea: the avatar on the SPEECH -> ISL page knows every letter pose and 800+ word clips, so read its 21 hand joints per hand
(`extract_avatar_landmarks.py`) and use them (`avatar_to_refs.py`, virtual webcam) as references for ISL -> SPEECH.

MEASURED RESULT (so it is NOT wired into the app):
- Avatar-derived letter references vs MediaPipe landmarks of 24 REAL letter photos: 1/24 nearest = same letter (2/24 with depth ignored). Chance is ~4%.
- Avatar-derived references vs MediaPipe run on the avatar's OWN render of the same pose: 0/17.
So the avatar's joint geometry does not line up with what MediaPipe reports for hands (and the avatar's letters may also differ from the photo set's
convention - only an ISL signer can say which is right). Using these references would have lowered accuracy, so they were not shipped.
What works instead: teach the letters/words from your own camera (guided A-Z teaching with the chart pictures), or build a bank from a real dataset
(`tools/extract_landmarks.py` + `tools/npz_to_bank.py`, then `tools/eval_bank.py` to measure it).
