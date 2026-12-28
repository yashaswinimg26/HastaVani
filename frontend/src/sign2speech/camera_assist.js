/**
 * camera_assist.js - plain-language guidance about the camera picture. Pure functions (tested without a browser).
 * Thresholds are reasonable defaults, NOT tuned on real webcam recordings.
 */
export const LIGHT = { dark: 0.18, bright: 0.88, backlit: 0.28 };

/** luma: Float array 0..1 of a small greyscale sample (row-major, w x h) -> {mean, issue: null|"dark"|"bright"|"backlit"} */
export function assessLighting(luma, w, h) {
  if (!luma || !luma.length || !w || !h) return { mean: null, issue: null };
  let sum = 0, cs = 0, cn = 0, es = 0, en = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = luma[y * w + x]; sum += v;
    const inCentre = x >= w * 0.25 && x < w * 0.75 && y >= h * 0.25 && y < h * 0.75;
    if (inCentre) { cs += v; cn++; } else { es += v; en++; }
  }
  const mean = sum / luma.length, centre = cs / Math.max(1, cn), edge = es / Math.max(1, en);
  let issue = null;
  if (mean < LIGHT.dark) issue = "dark";
  else if (mean > LIGHT.bright) issue = "bright";
  else if (edge - centre > LIGHT.backlit) issue = "backlit"; // bright background behind a darker subject
  return { mean: +mean.toFixed(3), issue };
}

/** Combine camera state, lighting and hand quality into ONE readiness status and the message key to show. */
export function readiness({ camera, handsSeen, handIssue, lightIssue }) {
  if (camera === "error") return { ready: false, key: "ca.err" };
  if (camera !== "on") return { ready: false, key: "ca.off" };
  if (lightIssue) return { ready: false, key: `ca.light.${lightIssue}` };
  if (!handsSeen) return { ready: false, key: "ca.nohand" };
  if (handIssue === "cut") return { ready: false, key: "ca.cut" };
  if (handIssue === "small") return { ready: false, key: "ca.small" };
  if (handIssue === "weak") return { ready: false, key: "ca.weak" };
  return { ready: true, key: "ca.ready" };
}
