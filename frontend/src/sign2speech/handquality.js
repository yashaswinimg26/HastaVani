/**
 * handquality.js - is the camera giving the recogniser a hand it can read?  Most wrong letters/words come from a hand that is
 * too small, partly outside the picture or only weakly detected, so the app says so (and does not guess a letter) instead of typing a wrong one.
 * The thresholds are reasonable defaults, NOT tuned on real webcam recordings.
 */
export const QUALITY_DEFAULTS = { minSize: 0.12, outside: 3, minScore: 0.7, edge: 0.0 };

/** hands: [{landmarks:[{x,y,z}*21], label, score?}]  ->  {ok, blocking, issue: null|"cut"|"small"|"weak", hand: index|null} */
export function handQuality(hands, o = QUALITY_DEFAULTS) {
  let worst = { issue: null, hand: null };
  const rank = { cut: 3, small: 2, weak: 1 };
  (hands || []).forEach((h, i) => {
    const lm = h.landmarks;
    if (!lm || lm.length < 21) return;
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9, out = 0;
    for (const p of lm) {
      if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x; if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y;
      if (p.x < o.edge || p.x > 1 - o.edge || p.y < o.edge || p.y > 1 - o.edge) out++;
    }
    const size = Math.max(maxx - minx, maxy - miny);
    let issue = null;
    if (out >= o.outside) issue = "cut";
    else if (size < o.minSize) issue = "small";
    else if ((h.score ?? 1) < o.minScore) issue = "weak";
    if (issue && (rank[issue] > (rank[worst.issue] || 0))) worst = { issue, hand: i };
  });
  return { ok: !worst.issue, blocking: worst.issue === "cut" || worst.issue === "small", issue: worst.issue, hand: worst.hand };
}
