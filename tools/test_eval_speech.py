"""Checks the metric maths with hand-computable cases and the evaluate() loop with fake ASR/translate."""
import sys; from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import eval_speech as E

def close(a, b, t=1e-9): return abs(a - b) < t
assert E.wer("a b c d", "a b c d") == 0 and close(E.wer("a b c d", "a x c"), 0.5)   # 1 sub + 1 del over 4
assert close(E.wer("ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ", "ನಿಮ್ಮ ಮನೆ ಎಲ್ಲಿದೆ?"), 0)               # punctuation ignored
assert E.cer("abc", "abd") > 0 and E.cer("abc", "abc") == 0
assert close(E.chrf("where is your home", "where is your home"), 100)
assert E.chrf("where is your home", "banana") < 10
assert close(E.bleu("the cat sat on the mat", "the cat sat on the mat"), 100, 1e-6)
assert E.bleu("the cat sat on the mat", "dog") < 5 and E.bleu("a b", "") == 0
rows = [{"audio": "x.wav", "reference_kn": "a b", "reference_en": "hello there"}, {"audio": "", "reference_kn": "q", "reference_en": "hi"}]
out, s = E.evaluate(rows, lambda p: "a c", lambda k: "hello there" if k == "a c" else "hi")
assert close(out[0]["wer"], 0.5) and out[0]["chrf"] > 99 and s["WER"][1] == 1 and s["chrF"][1] == 2
print("eval_speech tests passed")
