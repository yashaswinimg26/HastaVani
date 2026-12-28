// AvatarStage - the 3D signer. Loads public/models/avatar.glb, plays the sign plan with SignPlayer (the same
// pose targets the Sign-Kit reference uses), shows controls (speed / pause between signs) and what is playing.
import { Box } from "lucide-react";
import { useI18n } from "../app/i18n.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { SignPlayer, DEFAULT_SETTINGS, sampleClip } from "../sign/engine.js";
import { planSequence, spellingFor } from "../sign/plan.js";
import { loadClipIndex, loadClip } from "../sign/clips.js";
import { FaceController } from "./face.js";
import { expressionFor } from "../sign/expression.js";

const STATUS_NOTE = {
  sign: "sign",
  fingerspelled: "fingerspelled",
  skipped: "skipped",
};

export default function AvatarStage({ isl, tokenClick, model = "/models/avatar.glb" }) {
  const { t } = useI18n();
  const mountRef = useRef(null);
  const playerRef = useRef(null);
  const libRef = useRef(null);
  const [loadState, setLoadState] = useState("loading"); // loading | ready | error
  const [loadError, setLoadError] = useState("");
  const [library, setLibrary] = useState(null);
  const libraryRef = useRef(null);
  libraryRef.current = library;
  const [signMap, setSignMap] = useState(null);
  const [clipIndex, setClipIndex] = useState(null);
  const [clipsMissing, setClipsMissing] = useState(false);
  const faceRef = useRef(null);
  const faceMapRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [notice, setNotice] = useState("");
  const [speed, setSpeed] = useState(DEFAULT_SETTINGS.speed);
  const [hold, setHold] = useState(DEFAULT_SETTINGS.hold);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(null); // {chip, label}
  const [warnings, setWarnings] = useState([]);

  const plan = useMemo(() => (isl && library ? planSequence(isl, library, signMap, clipIndex) : { chips: [], items: [] }), [isl, library, signMap, clipIndex]);
  const planRef = useRef(plan);
  planRef.current = plan;

  // test hook (read by the end-to-end test): what the avatar is doing right now
  const hook = useRef({ ready: false, started: [], finished: 0, idle: true, bone: () => null });
  useEffect(() => {
    window.__islAvatar = hook.current;
  }, []);

  // test hook: play one recorded clip by its index key
  useEffect(() => {
    hook.current.playClipKey = async (key) => {
      const p = playerRef.current; const idx = await loadClipIndex(); if (!p || !idx) return false;
      const clip = await loadClip(idx, key); if (!clip) return false;
      hook.current.started = []; hook.current.finished = 0; p.interrupt(); setPlaying(true);
      p.enqueue([{ name: key, label: key, kind: "clip", clip }]); return true;
    };
  }, []);

  // test hook: perform one library letter (hand pose from the pose library) and stay in it
  useEffect(() => {
    hook.current.showLetter = async (L) => {
      const p = playerRef.current; const lib = libraryRef.current?.letters?.[L]; if (!p || !lib) return false;
      p.interrupt(); p.queue.length = 0; p.snapToNeutral(); hook.current.started = []; hook.current.finished = 0; setPlaying(true);
      p.setSettings?.({ hold: 4000 }); hook.current.phase = () => p.phase;
      p.enqueue([{ name: L, label: L, kind: "letter", steps: lib.steps }]); return true;
    };
  }, []);

  // test hook: perform a clip word followed by a spelled word, exactly like a sentence does (e.g. "you" then P-A-S-S)
  useEffect(() => {
    hook.current.playSeq = async (clipKey, word) => {
      const p = playerRef.current; const lib = libraryRef.current; const idx = await loadClipIndex(); if (!p || !lib) return false;
      const items = [];
      if (clipKey && idx) { const clip = await loadClip(idx, clipKey); if (clip) items.push({ name: clipKey, label: clipKey, kind: "clip", clip }); }
      for (const l of word.toUpperCase()) if (lib.letters[l]) items.push({ name: l, label: l, kind: "letter", steps: lib.letters[l].steps });
      p.interrupt(); p.queue.length = 0; p.snapToNeutral(); hook.current.started = []; hook.current.finished = 0; setPlaying(true);
      p.setSettings?.({ hold: 800 }); hook.current.phase = () => p.phase; p.enqueue(items); return true;
    };
  }, []);

  // test hook: put the avatar in the pose a clip has at time `sec` (no real-time playback), for deterministic screenshots
  useEffect(() => {
    hook.current.showClipFrame = async (key, sec) => {
      const p = playerRef.current; const idx = await loadClipIndex(); if (!p || !idx) return false;
      const clip = await loadClip(idx, key); if (!clip) return false;
      p.interrupt(); p.queue.length = 0; p.snapToNeutral(); p._setQuats(clip.bones, sampleClip(clip, sec)); return true;
    };
  }, []);

  // ---- scene + model + player ---------------------------------------------------------------------------
  useEffect(() => {
    const mount = mountRef.current;
    let disposed = false;
    let raf = 0;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a96, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(1.5, 2.5, 3);
    scene.add(key);
    const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);

    const resize = () => {
      const w = mount.clientWidth || 400;
      const h = mount.clientHeight || 480;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    let player = null;
    const clock = new THREE.Clock();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const dt = clock.getDelta();
      player?.update(dt);
      faceRef.current?.update(dt);
      renderer.render(scene, camera);
    };

    (async () => {
      try {
        const mapP = fetch("/signs/sign_map.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const [lib, gltf] = await Promise.all([
          fetch("/signs/library.json").then((r) => {
            if (!r.ok) throw new Error("sign library not found (public/signs/library.json)");
            return r.json();
          }),
          new GLTFLoader().loadAsync(model),
        ]);
        if (disposed) return;
        gltf.scene.traverse((o) => {
          if (o.isSkinnedMesh) o.frustumCulled = false;
        });
        scene.add(gltf.scene);
        const bones = new Map();
        gltf.scene.traverse((o) => o.isBone && bones.set(o.name, o));
        const getBone = (n) => bones.get(n) || null;

        // frame head-to-hips so face and both hands are visible
        gltf.scene.updateMatrixWorld(true);
        const wp = (n) => getBone(n).getWorldPosition(new THREE.Vector3());
        const head = wp("mixamorigHead"), hips = wp("mixamorigHips");
        const span = (head.y - hips.y) * 2.1;
        const dist = span / (2 * Math.tan((camera.fov * Math.PI) / 360));
        const target = new THREE.Vector3(0, hips.y + (head.y - hips.y) * 0.55, 0);
        camera.position.set(0, target.y, dist);
        camera.lookAt(target);
        hook.current.view = (mode) => { // test hook: "full" body or the normal head-to-hips framing
          if (mode === "full") { camera.position.set(0, hips.y * 0.95, dist * 2.35); camera.lookAt(new THREE.Vector3(0, hips.y * 0.95, 0)); }
          else if (mode === "face") { camera.position.set(0, head.y + 0.02, dist * 0.42); camera.lookAt(new THREE.Vector3(0, head.y + 0.02, 0)); }
          else { camera.position.set(0, target.y, dist); camera.lookAt(target); }
        };

        player = new SignPlayer(getBone, lib, {
          onItemStart: (item) => {
            setCurrent({ chip: item.chip, label: item.label, kind: item.kind });
            hook.current.started.push(item.label);
            hook.current.idle = false;
          },
          onItemEnd: () => {
            hook.current.finished += 1;
          },
          onFace: (w) => faceRef.current?.setSign(w),
          onIdle: () => {
            faceRef.current?.setSign(null); faceRef.current?.setSentence(null);
            setPlaying(false);
            setPaused(false);
            setCurrent(null);
            hook.current.idle = true;
          },
          onWarn: (m) => setWarnings((w) => [...w, m]),
        });
        player.snapToNeutral();
        faceRef.current = new FaceController(getBone, scene);
        fetch("/signs/face_map.json").then((r) => (r.ok ? r.json() : null)).then((j) => { faceMapRef.current = j; }).catch(() => {});
        hook.current.face = faceRef.current;
        gltf.scene.updateMatrixWorld(true);
        playerRef.current = player;
        libRef.current = lib;
        hook.current.ready = true;
        hook.current.bone = (n) => {
          const b = getBone(n);
          return b ? { x: b.rotation.x, y: b.rotation.y, z: b.rotation.z } : null;
        };
        // authoring/test hook: show an arbitrary pose at once. targets: [{bone, axis, to}] absolute Euler angles (radians). Everything an earlier
        // setPose call touched is put back to 0 first (or to the default pose value), so poses never leak into each other.
        hook.current.THREE = THREE; hook.current.getBoneObj = getBone; hook.current.scene = gltf.scene; // authoring tools (tools/authoring) use these
        const touched = new Set();
        hook.current.setPose = (targets) => {
          player.interrupt(); player.queue.length = 0; player.snapToNeutral();
          const neutral = new Map((lib.meta.default_pose || []).map((t) => [t.bone + "|" + t.axis, t.to]));
          for (const k of touched) { const [bn, ax] = k.split("|"); const b = getBone(bn); if (b) b.rotation[ax] = neutral.get(k) ?? 0; }
          touched.clear();
          for (const t of targets) { const b = getBone(t.bone); if (!b) continue; b.rotation[t.axis] = t.to; touched.add(t.bone + "|" + t.axis); }
          return true;
        };
        hook.current.wpos = (n) => { const b = getBone(n); if (!b) return null; const v = new THREE.Vector3(); b.getWorldPosition(v); return [v.x, v.y, v.z]; };
        setSignMap(await mapP);
        const ci = await loadClipIndex();
        setClipIndex(ci);
        setClipsMissing(!ci);
        setLibrary(lib);
        setLoadState("ready");
        loop();
      } catch (e) {
        if (!disposed) {
          setLoadError(String(e.message || e));
          setLoadState("error");
        }
      }
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.dispose();
      renderer.domElement.remove();
      playerRef.current = null;
    };
  }, []);

  useEffect(() => playerRef.current?.setSettings({ speed, hold }), [speed, hold, loadState]);

  // recorded clips are fetched just before they play; a clip that cannot be loaded is fingerspelled instead
  async function resolveItems(items) {
    const out = []; let fell = 0;
    for (const it of items) {
      if (it.kind !== "clip") { out.push({ ...it }); continue; }
      const clip = await loadClip(clipIndex, it.clipKey);
      if (clip) out.push({ ...it, clip });
      else { fell += 1; out.push(...spellingFor(it, libRef.current)); }
    }
    if (fell) setNotice(t("av.notice.fell", { n: fell }));
    return out;
  }

  async function play() {
    const p = playerRef.current;
    const items = planRef.current.items;
    if (!p || items.length === 0) return;
    hook.current.started = [];
    hook.current.finished = 0;
    setNotice("");
    setPaused(false);
    p.interrupt();
    faceRef.current?.setSentence(expressionFor(isl, faceMapRef.current)); // question brows / negation head shake for the whole sentence
    setPlaying(true);
    const ready = await resolveItems(items);
    p.enqueue(ready);
  }

  function togglePause() {
    const p = playerRef.current;
    if (!p || !playing) return;
    if (p.paused) { p.resume(); setPaused(false); } else { p.pause(); setPaused(true); }
  }

  // play ONE token (clicked chip); tokens without an animation say so instead of doing nothing
  async function playToken(i) {
    const p = playerRef.current;
    const chip = planRef.current.chips[i];
    if (!p || !chip) return;
    const items = planRef.current.items.filter((it) => it.chip === i);
    if (items.length === 0) {
      setNotice(t("av.notice.none", { g: chip.gloss, r: chip.reason || "-" }));
      return;
    }
    faceRef.current?.setSentence(null);
    setNotice(chip.status === "fingerspelled" ? t("av.notice.fs", { g: chip.gloss }) : "");
    hook.current.started = [];
    hook.current.finished = 0;
    setPaused(false);
    p.interrupt();
    setPlaying(true);
    p.enqueue(await resolveItems(items));
  }

  useEffect(() => {
    if (tokenClick && loadState === "ready") playToken(tokenClick.index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenClick]);

  function resetAvatar() {
    const p = playerRef.current; if (!p) return;
    p.interrupt(); p.queue.length = 0; p.snapToNeutral(); faceRef.current?.setSentence(null); faceRef.current?.setSign(null);
    setPaused(false); setPlaying(false); setNotice("");
  }

  function stop() {
    playerRef.current?.interrupt();
    setPaused(false);
    setPlaying(true); // the reset move runs; onIdle clears this
  }

  // auto-play whenever a new sentence arrives
  useEffect(() => {
    if (loadState === "ready" && plan.items.length > 0) play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isl, loadState]);

  const counts = useMemo(() => {
    const c = { sign: 0, fingerspelled: 0, skipped: 0 };
    plan.chips.forEach((x) => (c[x.status] += 1));
    return c;
  }, [plan]);

  return (
    <section className="panel avatar-card">
      <h2 className="panel-title"><span className="ico"><Box size={18} /></span>{t("av.title")}<span className="spacer" /><span className="badge">{t("av.proto")}</span></h2>
      <div className="stage-wrap">
        <div className="stage" ref={mountRef} data-testid="avatar-stage" />
        {loadState === "loading" && <div className="stage-msg">{t("av.loading")}</div>}
        {loadState === "error" && <div className="stage-msg error">{t("av.loadfail")} {loadError}</div>}
        {current && <div className="now-signing" data-testid="now-signing">{current.label}</div>}
      </div>

      <div className="controls">
        <button className="btn primary sm" onClick={play} disabled={loadState !== "ready" || plan.items.length === 0}>
          {plan.items.length > 0 && !playing && hook.current.finished > 0 ? t("av.replay") : t("av.play")}
        </button>
        <button className="btn sm" onClick={togglePause} disabled={!playing}>{paused ? t("av.resume") : t("av.pause")}</button>
        <button className="btn sm" onClick={stop} disabled={!playing}>{t("av.stop")}</button>
        <button className="btn sm" onClick={resetAvatar} disabled={loadState !== "ready"} data-testid="reset-avatar">{t("av.reset")}</button>
        <label>
          {t("av.speed")} <input type="range" min="0.05" max="0.5" step="0.01" value={speed} onChange={(e) => setSpeed(+e.target.value)} />
        </label>
        <label>
          {t("av.gap")} <input type="range" min="0" max="2000" step="50" value={hold} onChange={(e) => setHold(+e.target.value)} />
          <span className="muted small"> {hold} ms</span>
        </label>
      </div>

      {plan.chips.length > 0 && (
        <>
          <div className="chips" aria-label={t("av.seq")}>
            {plan.chips.map((c, i) => (
              <button
                type="button"
                key={i}
                className={`chip play-${c.status} ${current?.chip === i ? "active" : ""}`}
                title={`${c.reason || STATUS_NOTE[c.status]}, ${t("av.clickplay")}`}
                onClick={() => playToken(i)}
              >
                <span className="n">{i + 1}</span>
                {c.label}
              </button>
            ))}
          </div>
          <p className="muted small">
            {t("av.counts", { a: counts.sign, b: counts.fingerspelled, c: counts.skipped })}
            {" "}{t("av.limits")}
          </p>
        </>
      )}
      {clipsMissing && (
        <div className="notice" data-testid="clips-missing">
          {t("av.noclips")}
        </div>
      )}
      {notice && <div className="notice" data-testid="notice">{notice}</div>}
      {warnings.length > 0 && <div className="error">{warnings.slice(0, 3).join(" · ")}</div>}
    </section>
  );
}
