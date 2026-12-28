import { apiFetch } from "./api.js";
/** Speak text (Kannada unless another Sarvam language code is given): the server voice first, then the browser's own voice. Returns {ok, via, error?}. */
export async function speakKannada(text, audioEl, language = "kn-IN") {
  const txt = (text || "").trim(); if (!txt) return { ok: false, error: "empty" };
  try {
    const res = await apiFetch("/api/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: txt, language }) });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.detail || `Server error (${res.status})`); }
    const url = URL.createObjectURL(await res.blob());
    const a = audioEl || new Audio(); a.src = url; await a.play();
    return { ok: true, via: "server" };
  } catch (e) {
    if (typeof speechSynthesis !== "undefined") {
      const u = new SpeechSynthesisUtterance(txt); u.lang = language; speechSynthesis.speak(u);
      return { ok: true, via: "browser", error: e.message };
    }
    return { ok: false, error: e.message };
  }
}
