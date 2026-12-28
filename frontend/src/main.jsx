import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import "./app/theme.css";
import { I18nProvider } from "./app/i18n.jsx";
import { PrefsProvider } from "./app/prefs.jsx";
import Layout from "./app/Layout.jsx";
import Home from "./pages/Home.jsx";
import Settings from "./pages/Settings.jsx";
import NotFound from "./pages/NotFound.jsx";
import History from "./pages/History.jsx";
import { Privacy, Terms, Storage } from "./pages/Legal.jsx";

// the two pipeline pages are loaded only when opened (they pull in three.js / MediaPipe)
const SpeechToISL = lazy(() => import("./pages/SpeechToISL.jsx"));
const ISLToSpeech = lazy(() => import("./pages/ISLToSpeech.jsx"));

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <I18nProvider><PrefsProvider>
      <BrowserRouter>
        <Suspense fallback={<div className="container page muted">…</div>}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Home />} />
              <Route path="speech-to-isl" element={<SpeechToISL />} />
              <Route path="isl-to-speech" element={<ISLToSpeech />} />
              <Route path="history" element={<History />} />
              <Route path="settings" element={<Settings />} />
              <Route path="privacy" element={<Privacy />} />
              <Route path="terms" element={<Terms />} />
              <Route path="storage" element={<Storage />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </Suspense>
      </BrowserRouter>
    </PrefsProvider></I18nProvider>
  </React.StrictMode>
);

// offline support: production builds only (the dev server must never be cached)
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => { /* offline mode simply stays off */ }); });
}
