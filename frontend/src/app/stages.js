// Pure helper for the 3-step status strip shown to users: Heard -> Translated -> Signs ready.
// (Recording / transcribing are one "Heard" step; translating / ISL processing are one "Translated" step.)
export const STAGE_IDS = ["heard", "translated", "ready"];

/**
 * @param {object} o
 * @param {"voice"|"kannada"|"english"|null} o.source  where the text came from (null = nothing started)
 * @param {"idle"|"recording"|"processing"|"done"|"error"} o.rec  recorder / transcription state (voice only)
 * @param {""|"mic"|"asr"} o.recError  which voice step failed
 * @param {"idle"|"loading"|"done"|"error"} o.pipe  Kannada->English->ISL request state
 * @param {boolean} o.hasSigns  a sign sequence has been produced
 * @returns {{id:string,state:"pending"|"active"|"done"|"skipped"|"error"}[]}
 */
export function stagesFor({ source = null, rec = "idle", recError = "", pipe = "idle", hasSigns = false } = {}) {
  const S = { heard: "pending", translated: "pending", ready: "pending" };
  if (source === "kannada" || source === "english") S.heard = "skipped";
  if (source === "english") S.translated = "skipped";
  if (source === "voice" || rec === "recording" || rec === "processing" || recError) {
    if (rec === "recording" || rec === "processing") S.heard = "active";
    else if (recError) S.heard = "error";
    else if (rec === "done" && source === "voice") S.heard = "done";
  }
  if (source === "kannada" || source === "english" || source === "voice") {
    const live = rec === "processing" || rec === "recording";
    if (!live && pipe === "loading") { if (S.translated !== "skipped") S.translated = "active"; }
    else if (pipe === "done") { if (S.translated !== "skipped") S.translated = "done"; if (hasSigns) S.ready = "done"; }
    else if (pipe === "error") { if (S.translated !== "skipped") S.translated = "error"; else S.ready = "error"; }
  }
  return STAGE_IDS.map((id) => ({ id, state: S[id] }));
}
