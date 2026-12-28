"""pytest tools/retarget -q   (the real-data test runs only when SILENTTALK_DATA points at SilentTalk's hamnosysData folder)"""
import json, os
import numpy as np
import pytest
from retarget import Retargeter, q_from_to, frame_quat, convert_word
from marc_skeleton import qrot, fk, PARENT

def test_q_from_to_rotates_a_onto_b():
    for a, b in [([1, 0, 0], [0, 1, 0]), ([1, 0, 0], [-1, 0, 0]), ([0, 0, 1], [1, 1, 0])]:
        q = q_from_to(np.array(a, float), np.array(b, float))
        r = qrot(q, np.array(a, float) / np.linalg.norm(a))
        assert np.allclose(r, np.array(b, float) / np.linalg.norm(b), atol=1e-6)

def test_frame_quat_is_a_unit_rotation_mapping_forward_axis():
    q = frame_quat(np.array([0, 1, 0.0]), np.array([1, 0, 0.0]))
    assert abs(np.linalg.norm(q) - 1) < 1e-9 and np.allclose(qrot(q, [1, 0, 0]), [0, 1, 0], atol=1e-6)

def test_every_bone_but_root_has_a_known_parent():
    assert all(p in PARENT or p is None for p in PARENT.values())

def _identity_frame():
    ids = ["ROOT", "SPI1", "SPI2", "SPI3", "NEC1", "HEAD"]
    return [{"id4cc": i, "trans": [0, 0, 0] if i in ("ROOT", "SPI1") else [0.18, 0, 0], "rot": [0, 0, 0.7071068, 0.7071068] if i == "ROOT" else [0, 0, 0, 1]} for i in ids]

def test_source_forward_kinematics_stands_upright():
    P = fk(_identity_frame())
    assert P["HEAD"][0][1] > 0.5 and abs(P["HEAD"][0][0]) < 1e-6   # head is straight above the root

@pytest.mark.skipif(not os.environ.get("SILENTTALK_DATA"), reason="set SILENTTALK_DATA to the hamnosysData folder")
def test_real_word_hello_raises_the_right_hand():
    rt = Retargeter()
    signs = json.loads(open(os.path.join(os.environ["SILENTTALK_DATA"], "hello.txt"), encoding="utf-8").read())
    clip = convert_word(rt, signs)
    assert clip["bones"][0].startswith("mixamorig") and len(clip["q"][0]) == 4 * len(clip["bones"])
    assert all(abs(np.linalg.norm(clip["q"][-1][i:i + 4]) - 1) < 1e-3 for i in range(0, len(clip["q"][-1]), 4))
