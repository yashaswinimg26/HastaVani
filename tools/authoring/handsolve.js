// handsolve.js - runs INSIDE the avatar page (needs window.__islAvatar.THREE / getBoneObj / setPose).
// Turns a human-readable hand specification into the Euler targets the sign engine uses:
//   side spec = { wrist:[x,y,z], fingers:[x,y,z] (direction the fingers point), palm:[x,y,z] (direction the palm faces),
//                 elbow:[x,y,z] (optional hint: where the elbow should point), curl:{index,middle,ring,pinky}, thumb:{fold,..}, spread }
// Coordinates are avatar world metres: +x = avatar's LEFT, +y up, +z in front of the avatar (towards the camera). The chest is near (0, 1.15, 0.05).
(() => {
  const H = window.__islAvatar, T = H.THREE, P = "mixamorig";
  const B = (n) => H.getBoneObj(P + n);
  const V = (a) => new T.Vector3(...a);
  const SIDES = { Right: 1, Left: -1 };
  const CHAIN = (s) => [`${s}Arm`, `${s}ForeArm`, `${s}Hand`, ...["Index", "Middle", "Ring", "Pinky"].flatMap((f) => [1, 2, 3].map((i) => `${s}Hand${f}${i}`)), ...[1, 2, 3].map((i) => `${s}HandThumb${i}`)];

  function withRest(side, fn) {                       // evaluate fn with the arm chain in T-pose (identity rotations)
    const saved = CHAIN(side).map((n) => [n, B(n).quaternion.clone()]);
    saved.forEach(([n]) => B(n).quaternion.identity()); H.scene.updateMatrixWorld(true);
    try { return fn(); } finally { saved.forEach(([n, q]) => B(n).quaternion.copy(q)); H.scene.updateMatrixWorld(true); }
  }
  const wp = (n) => B(n).getWorldPosition(new T.Vector3());

  const REST = {};
  function rest(side) {
    if (REST[side]) return REST[side];
    return (REST[side] = withRest(side, () => {
      const S = wp(`${side}Arm`), E = wp(`${side}ForeArm`), W = wp(`${side}Hand`), M = wp(`${side}HandMiddle1`);
      const fing = M.clone().sub(W).normalize();
      // palm direction = the way the fingers move when they curl
      const sgn = SIDES[side]; const i2 = wp(`${side}HandIndex2`); const b = B(`${side}HandIndex1`); const q0 = b.quaternion.clone();
      b.rotation.z = 0.5 * sgn; H.scene.updateMatrixWorld(true); const i2b = wp(`${side}HandIndex2`); b.quaternion.copy(q0); H.scene.updateMatrixWorld(true);
      const palm = i2b.sub(i2).sub(fing.clone().multiplyScalar(i2b.clone().dot(fing) * 0)).normalize(); palm.sub(fing.clone().multiplyScalar(palm.dot(fing))).normalize();
      return { S, E, W, L1: E.distanceTo(S), L2: W.distanceTo(E), a0: E.clone().sub(S).normalize(), f0: W.clone().sub(E).normalize(), fing, palm };
    }));
  }
  const basis = (f, n) => { const x = f.clone().normalize(); const z = x.clone().cross(n).normalize(); const y = z.clone().cross(x).normalize(); return new T.Matrix4().makeBasis(x, y, z); };
  const swing = (from, to) => new T.Quaternion().setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
  const eul = (q) => { const e = new T.Euler().setFromQuaternion(q, "XYZ"); return { x: e.x, y: e.y, z: e.z }; };
  const twistAbout = (axis, ang) => new T.Quaternion().setFromAxisAngle(axis.clone().normalize(), ang);

  function solveArm(side, spec) {
    const R = rest(side), sgn = SIDES[side];
    const W = V(spec.wrist), S = R.S.clone();
    let d = W.distanceTo(S); const reach = R.L1 + R.L2;
    const dd = Math.min(Math.max(d, Math.abs(R.L1 - R.L2) + 1e-3), reach - 1e-3); const u = W.clone().sub(S).normalize();
    const a = (R.L1 * R.L1 - R.L2 * R.L2 + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, R.L1 * R.L1 - a * a));
    const hint = V(spec.elbow || [-0.35 * sgn, -1, -0.25]); hint.sub(u.clone().multiplyScalar(hint.dot(u))); if (hint.lengthSq() < 1e-6) hint.set(0, -1, 0); hint.normalize();
    const E = S.clone().add(u.clone().multiplyScalar(a)).add(hint.multiplyScalar(h));
    const Wc = S.clone().add(u.clone().multiplyScalar(dd));       // wrist actually reached (may be clipped)
    const qA0 = swing(R.a0, E.clone().sub(S)), dirA = E.clone().sub(S).normalize();
    const qF_sw = swing(R.f0.clone().applyQuaternion(qA0), Wc.clone().sub(E));
    // free twist of the upper arm: pick the one that makes the elbow a pure hinge (small x/z in the forearm's own frame)
    let best = null;
    for (let k = 0; k < 72; k++) {
      const tw = twistAbout(dirA, (k / 72) * 2 * Math.PI), qA = tw.clone().multiply(qA0), qF = qF_sw.clone().multiply(tw.clone().multiply(qA0).clone().multiply(new T.Quaternion()).identity ? new T.Quaternion() : new T.Quaternion());
      const qFw = qF_sw.clone().multiply(qA); const rel = qA.clone().invert().multiply(qFw); const e = eul(rel);
      const cost = Math.abs(e.x) + Math.abs(e.z);
      if (!best || cost < best.cost) best = { cost, qA, qF: qFw, e };
    }
    return { qA: best.qA, qF: best.qF, E, reached: d <= reach, wrist: Wc };
  }

  function solveHand(side, spec, qF) {
    const R = rest(side);
    const f = V(spec.fingers).normalize(), n = V(spec.palm); n.sub(f.clone().multiplyScalar(n.dot(f))).normalize();
    const target = basis(f, n), restB = basis(R.fing, R.palm);
    const qH = new T.Quaternion().setFromRotationMatrix(target.multiply(restB.clone().invert()));
    // give part of the roll about the forearm axis to the forearm (pronation / supination) so the wrist is not over-twisted
    const fdir = R.f0.clone().applyQuaternion(qF).normalize();
    const rel = qF.clone().invert().multiply(qH); const axisLocal = R.f0.clone().normalize();
    const proj = new T.Vector3(rel.x, rel.y, rel.z).dot(axisLocal); const phi = 2 * Math.atan2(proj, rel.w);
    const share = spec.twistShare ?? 0.6, qTw = twistAbout(axisLocal, phi * share);
    const qF2 = qF.clone().multiply(qTw); const qHl = qF2.clone().invert().multiply(qH);
    return { qF2, qHl };
  }

  const CURL = { r1: 1.55, r2: 1.45, r3: 1.0 };
  function fingerTargets(side, spec) {
    const s = SIDES[side], out = [], c = spec.curl || {}, sp = spec.spread || {};
    for (const f of ["Index", "Middle", "Ring", "Pinky"]) {
      const k = (c[f.toLowerCase()] ?? 0), y = (sp[f.toLowerCase()] ?? 0);
      const fixSign = (f === "Pinky" && false) ? -1 : 1;
      out.push({ bone: `${P}${side}Hand${f}1`, axis: "z", to: s * CURL.r1 * k * fixSign }, { bone: `${P}${side}Hand${f}2`, axis: "z", to: s * CURL.r2 * k },
        { bone: `${P}${side}Hand${f}3`, axis: "z", to: s * CURL.r3 * k }, { bone: `${P}${side}Hand${f}1`, axis: "y", to: s * y });
    }
    const t = spec.thumb || {};
    out.push({ bone: `${P}${side}HandThumb1`, axis: "x", to: s * (t.x ?? 0) }, { bone: `${P}${side}HandThumb1`, axis: "y", to: s * (t.y ?? 0) }, { bone: `${P}${side}HandThumb1`, axis: "z", to: s * (t.z ?? 0) },
      { bone: `${P}${side}HandThumb2`, axis: "y", to: -s * 1.26 * (t.fold ?? 0) }, { bone: `${P}${side}HandThumb3`, axis: "y", to: -s * 1.26 * (t.fold ?? 0) });
    return out;
  }

  function solveSide(side, spec) {
    const arm = solveArm(side, spec), hand = solveHand(side, spec, arm.qF);
    const eA = eul(arm.qA), eF = eul(arm.qA.clone().invert().multiply(hand.qF2)), eH = eul(hand.qHl);
    const t = [];
    for (const [n, e] of [[`${side}Arm`, eA], [`${side}ForeArm`, eF], [`${side}Hand`, eH]]) for (const ax of "xyz") t.push({ bone: P + n, axis: ax, to: +e[ax].toFixed(4) });
    return { targets: [...t, ...fingerTargets(side, spec)].map((x) => ({ ...x, to: +x.to.toFixed(4) })), reached: arm.reached, elbow: arm.E.toArray(), wristWanted: spec.wrist };
  }

  window.__solver = { solveSide, rest, withRest };
})();
