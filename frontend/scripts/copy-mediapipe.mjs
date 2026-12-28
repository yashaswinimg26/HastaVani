// Copies the MediaPipe tracker files from node_modules into public/ so the app serves them itself (no CDN).
// hands -> hand tracking (needed for recognition); face_mesh -> the face overlay (not used to recognise signs).
import { cpSync, existsSync, mkdirSync } from "node:fs";
for (const name of ["hands", "face_mesh"]) {
  const src = `node_modules/@mediapipe/${name}`, dst = `public/mediapipe/${name}`;
  if (!existsSync(src)) { console.log(`copy-mediapipe: @mediapipe/${name} not installed yet, skipping`); continue; }
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true, filter: (p) => !/package\.json$|README|\.d\.ts$|\.map$/.test(p) });
}
console.log("copy-mediapipe: done");
