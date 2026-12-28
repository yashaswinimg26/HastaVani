"""Tests for include_extract.py with a fake INCLUDE tree and a STUB detector (no MediaPipe needed).
Proves: label parsing (Extra / Ex. / numbering), unique ids, temporal arrays, resume cache, compatibility with npz_to_bank.
It does NOT prove MediaPipe quality - run `include_extract.py --test` in Kaggle for that."""
import sys, tempfile, json
from pathlib import Path
import numpy as np, cv2
sys.path.insert(0, str(Path(__file__).parent))
import include_extract as E

def mkvideo(p, n=40, fps=25, w=160, h=120):
    p.parent.mkdir(parents=True, exist_ok=True)
    vw = cv2.VideoWriter(str(p), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(n):
        f = np.full((h, w, 3), 30, np.uint8); cv2.circle(f, (20 + i * 3, 60), 10, (255, 255, 255), -1); vw.write(f)
    vw.release()

class FakeRes:  # mimics the MediaPipe result objects
    def __init__(s, hands=None, pose=None): s.multi_hand_landmarks, s.multi_handedness, s.pose_landmarks = None, None, None
class LM:
    def __init__(s, x, y, z=0., v=1.): s.x, s.y, s.z, s.visibility = x, y, z, v
class LMs:
    def __init__(s, pts): s.landmark = pts
class HD:
    def __init__(s, label, score): s.classification = [type("C", (), {"label": label, "score": score})()]
class StubHands:   # right hand ("Right") only from frame 10 on; two "Left" hands at frame 20 (checks slot rule)
    def __init__(s): s.i = 0
    def process(s, rgb):
        r = FakeRes(); i = s.i; s.i += 1
        if i >= 10:
            r.multi_hand_landmarks = [LMs([LM(.5 + i / 400, .5 + k / 100) for k in range(21)])]; r.multi_handedness = [HD("Right", .9)]
        if i == 20:
            r.multi_hand_landmarks = [LMs([LM(.3, .3 + k / 100) for k in range(21)]), LMs([LM(.7, .3 + k / 100) for k in range(21)])]
            r.multi_handedness = [HD("Left", .8), HD("Left", .6)]
        return r
class StubPose:
    def process(s, rgb):
        r = FakeRes(); r.pose_landmarks = LMs([LM(.5, .5 + k / 100, 0., .9) for k in range(33)]); return r

with tempfile.TemporaryDirectory() as td:
    root = Path(td) / "include"; out = Path(td) / "out"
    tree = ["Adjectives_1of8/Adjectives/1. loud/MVI_5177.MOV", "Adjectives_1of8/Adjectives/1. loud/MVI_5178.MOV",
            "Adjectives_1of8/Adjectives/5. Beautiful/Extra/MVI_9573.MOV",   # Extra subfolder -> label Beautiful
            "Animals_1of2/Animals/1. Dog/MVI_5177.MOV",                      # same file name, other label
            "Seasons_1of1/Seasons/Ex. Monsoon/MVI_4671.MOV"]
    for t in tree: mkvideo(root / t)
    (root / "README.md").write_text("x"); mkvideo(root / "stray" / "x.MOV")
    rows, probs = E.build_manifest(root)
    rep = E.structure_report(rows, probs)
    assert rep["videos"] == 5 and rep["labels"] == 4 and rep["videos_in_Extra_subfolders"] == 1, rep
    assert rep["duplicate_file_names_across_folders"] == 1 and rep["layout_problem_count"] == 1
    by = {r["src"]: r for r in rows}
    e = by["Adjectives_1of8/Adjectives/5. Beautiful/Extra/MVI_9573.MOV"]
    assert e["label"] == "Beautiful" and e["is_extra"] and e["mvi_number"] == 9573
    assert by["Seasons_1of1/Seasons/Ex. Monsoon/MVI_4671.MOV"]["label"] == "Monsoon"
    assert len({r["src"] for r in rows}) == 5
    # per-video extraction with the stub
    r = E.extract_video(root / tree[0], 1, StubHands(), StubPose(), 720)
    assert r["hands"].shape == (40, 126) and r["n_frames"] == 40 and abs(r["fps"] - 25) < 1e-6
    assert (r["score"][:10] == 0).all() and (r["score"][10:, 1] > 0).all()           # Right hand from frame 10
    assert (r["score"][20] > 0).all() and r["hands"][20, :63].any() and r["hands"][20, 63:].any()  # two "Left" -> both slots used
    assert (r["hands"][:10] == 0).all()                                               # missing stays zero, not interpolated
    assert (np.diff(r["frame_idx"]) == 1).all()
    r2 = E.extract_video(root / tree[0], 2, StubHands(), StubPose(), 720)
    assert len(r2["frame_idx"]) == 20 and r2["frame_idx"][1] == 2
    # assemble from a cache (resume path)
    cache = Path(td) / "cache"; cache.mkdir()
    for row in rows:
        res = E.extract_video(root / row["src"], 1, StubHands(), StubPose(), 720)
        np.savez_compressed(cache / E._cache_name(row["src"]), **res)
    main, full, failed, meta = E.assemble(rows, cache, out, {"dataset_root": str(root)})
    probs, info = E.verify(str(main))
    assert not probs, probs
    d = np.load(main, allow_pickle=False)
    assert d["X"].shape == (5, 30, 126) and d["pose"].shape == (5, 30, 132) and len(d["labels"]) == 4
    assert abs(d["timestamps"][0, -1] - 39 / 25) < 1e-4 and (np.diff(d["frame_idx"], axis=1) >= 0).all()
    assert (d["hand_mask"] == (np.abs(d["X"].astype(np.float32)).reshape(5, 30, 2, 63).sum(-1) > 0)).all()
    assert abs(d["hand_frac"][0] - 30 / 40) < 1e-6 and d["quality_ok"].all()
    lab = {str(d["src"][i]): str(d["labels"][d["y"][i]]) for i in range(5)}
    assert lab["Animals_1of2/Animals/1. Dog/MVI_5177.MOV"] == "Dog" and lab["Seasons_1of1/Seasons/Ex. Monsoon/MVI_4671.MOV"] == "Monsoon"
    f = np.load(full, allow_pickle=False)
    assert f["offsets"][-1] == len(f["hands"]) == 200 and len(f["offsets"]) == 6
    assert json.loads(str(d["meta"]))["conventions"]["no_signer_info"]
    assert info["usable_by_npz_to_bank_first200"] == 5, info
    # a failed video is reported, not hidden
    (cache / E._cache_name(rows[0]["src"])).unlink()
    Path(str(cache / E._cache_name(rows[0]["src"])) + ".err").write_text("cannot open video")
    _, _, failed, meta = E.assemble(rows, cache, out, {}, "again")
    assert len(failed) == 1 and failed[0]["reason"] == "cannot open video" and meta["videos_extracted"] == 4
print("include_extract tests passed")
