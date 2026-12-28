// Display preferences that apply to the whole app: text size, high contrast, reduced motion, chosen avatar. Saved in this browser.
import { createContext, useContext, useEffect, useMemo, useState } from "react";

const KEY = "hastavani-prefs-v1";
export const AVATARS = [
  { id: "avatar1", file: "/models/avatar.glb", ready: true },
];
const DEFAULTS = { fontScale: 1, contrast: false, reduceMotion: false, avatar: "avatar1" };

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return { ...DEFAULTS }; }
}

const Ctx = createContext(null);
export function PrefsProvider({ children }) {
  const [prefs, setPrefs] = useState(load);
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
    const r = document.documentElement;
    r.style.fontSize = `${16 * prefs.fontScale}px`;
    r.dataset.contrast = prefs.contrast ? "high" : "normal";
    r.dataset.motion = prefs.reduceMotion ? "reduce" : "normal";
  }, [prefs]);
  const value = useMemo(() => ({
    prefs,
    set: (patch) => setPrefs((p) => ({ ...p, ...patch })),
    reset: () => setPrefs({ ...DEFAULTS }),
    avatar: AVATARS.find((a) => a.id === prefs.avatar && a.ready) || AVATARS[0],
  }), [prefs]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const usePrefs = () => useContext(Ctx);
