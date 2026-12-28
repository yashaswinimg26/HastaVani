import { useEffect, useState } from "react";
import { apiFetch } from "./api.js";

/** Polls /api/health until the speech engine is ready. -> {ok, loaded, provider, model, error, maxSeconds} */
export function useServerHealth() {
  const [server, setServer] = useState({ ok: null, loaded: false, provider: "", model: "", error: null, maxSeconds: 30 });
  useEffect(() => {
    let alive = true, timer;
    const check = async () => {
      try {
        const j = await (await apiFetch("/api/health")).json();
        if (!alive) return;
        setServer({ ok: true, loaded: j.model_loaded, provider: j.provider, model: j.model, error: j.error, maxSeconds: j.max_seconds || 30 });
        if (!j.model_loaded) timer = setTimeout(check, 3000);
      } catch {
        if (!alive) return;
        setServer({ ok: false, loaded: false, provider: "", model: "", error: null, maxSeconds: 30 });
        timer = setTimeout(check, 3000);
      }
    };
    check();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  return server;
}
