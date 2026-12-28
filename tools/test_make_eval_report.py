import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import make_eval_report as m

def test_nothing_measured_says_so(tmp_path):
    out, st = m.main(["--out", str(tmp_path / "r.md")])
    txt = Path(out).read_text(encoding="utf-8")
    assert txt.count("NOT MEASURED") >= 7 and not any(st.values())
    assert "Training accuracy is never reported" in txt

def test_real_numbers_copied_and_statuses_follow_the_files(tmp_path):
    d = tmp_path / "e"; d.mkdir()
    (d / "results.json").write_text(json.dumps({"current": {"top1": 0.5, "macro_f1": 0.4, "median_ms": 12.5, "p95_ms": 30.0, "_per_class": {"x": {"f1": 1}}}}))
    (d / "confusion_current.csv").write_text("a,b\n")
    (d / "report.md").write_text("- split: **signer** (test signers ['P1'])")
    out, st = m.main(["--bank", str(d / "results.json"), "--out", str(tmp_path / "r.md")])
    txt = Path(out).read_text(encoding="utf-8")
    assert "| current.top1 | 0.500 |" in txt and "_per_class" not in txt
    assert st["bank/seq"] and st["csv"] and st["latency"] and st["signer"] and not st["wer"] and not st["unknown"]
    assert "Word Error Rate (speech) | **NOT MEASURED**" in txt

def test_before_after(tmp_path):
    a = tmp_path / "a.json"; b = tmp_path / "b.json"
    a.write_text(json.dumps({"v": {"top1": 0.6}})); b.write_text(json.dumps({"v": {"top1": 0.5}}))
    out, _ = m.main(["--bank", str(a), "--baseline", str(b), "--out", str(tmp_path / "r.md")])
    assert "| v.top1 | 0.600 | 0.500 | 0.100 |" in Path(out).read_text(encoding="utf-8")
