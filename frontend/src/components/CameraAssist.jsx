import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { useI18n } from "../app/i18n.jsx";
import { assessLighting, readiness } from "../sign2speech/camera_assist.js";

/** Live guidance under the camera picture: lighting, hand visibility, distance/position and one readiness status. */
export default function CameraAssist({ videoRef, camera, handsSeen, handIssue }) {
  const { t } = useI18n();
  const [light, setLight] = useState({ mean: null, issue: null });
  useEffect(() => {
    if (camera !== "on") { setLight({ mean: null, issue: null }); return undefined; }
    const c = document.createElement("canvas"); const W = 32, H = 24; c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true });
    const id = setInterval(() => {
      const v = videoRef.current; if (!v || !v.videoWidth || !g) return;
      try {
        g.drawImage(v, 0, 0, W, H);
        const d = g.getImageData(0, 0, W, H).data, luma = new Float32Array(W * H);
        for (let i = 0; i < W * H; i++) luma[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
        const r = assessLighting(luma, W, H);
        setLight((p) => (p.issue === r.issue ? p : r));
      } catch { /* the picture is not readable yet */ }
    }, 1000);
    return () => clearInterval(id);
  }, [camera, videoRef]);
  const r = readiness({ camera, handsSeen, handIssue, lightIssue: light.issue });
  if (camera === "off") return <p className="muted small" data-testid="cam-assist">{t("ca.permission")}</p>;
  return (
    <div className={`cam-assist ${r.ready ? "ready" : "warn"}`} role="status" data-testid="cam-assist" data-ready={r.ready ? "1" : "0"}>
      {r.ready ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />} <span>{t(r.key)}</span>
    </div>
  );
}
