// Interface language (English / Kannada). Only the TEXT OF THE INTERFACE changes; speech and signing stay Kannada.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import en from "./lang/en.js";
import kn from "./lang/kn.js";

const KEY = "hastavani-lang-v1";
export const DICTS = { en, kn };

/** t("key", {n: 3}) -> text in the chosen language; falls back to English, then to the key itself. {n} placeholders are filled in. */
export function translate(lang, key, vars) {
  let s = DICTS[lang]?.[key] ?? DICTS.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

const Ctx = createContext({ lang: "en", setLang: () => {}, t: (k) => k });
export function I18nProvider({ children }) {
  const [lang, setLang] = useState(() => { try { return localStorage.getItem(KEY) === "kn" ? "kn" : "en"; } catch { return "en"; } });
  useEffect(() => {
    try { localStorage.setItem(KEY, lang); } catch { /* ignore */ }
    document.documentElement.lang = lang;
  }, [lang]);
  const t = useCallback((key, vars) => translate(lang, key, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t }), [lang, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useI18n = () => useContext(Ctx);
