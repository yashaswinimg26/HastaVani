/**
 * pausegate.js - after a sign is recognised (or taught) the camera is ignored for `pauseMs`, so the signer can drop
 * their hands and get ready for the next sign. Nothing is segmented during the pause.
 * open(tMs) -> true when frames should be processed; remaining(tMs) -> ms left in the pause.
 */
export class PauseGate {
  constructor(pauseMs = 2000) { this.pauseMs = pauseMs; this.until = 0; }
  trigger(tMs) { this.until = this.pauseMs > 0 ? tMs + this.pauseMs : 0; }
  remaining(tMs) { return Math.max(0, this.until - tMs); }
  open(tMs) { return tMs >= this.until; }
}

/** the page's starting pause (v19 was 2000 ms, which swallowed the next sign when the hands were down for less than 2 s; v20 measured it: the segmenter already stops a held pose from being reported twice, so a long dead time only slows consecutive signs) */
export const DEFAULT_PAUSE_MS = 500;
