/**
 * face.js - facial expression for the avatar.
 *
 *   brows    : the BrowL / BrowR bones move up or down
 *   mouth    : a small dark mouth shape (overlay on the painted lips) opens and changes shape for the recorded mouth pictures
 *   blink    : the eye bones are squashed for a moment every few seconds, so the avatar looks alive
 *   head     : an optional head shake (negation) is added on top of whatever the sign does
 *
 * Inputs (all optional, weights 0..1):
 *   setSign(weights)     mouth/brow weights recorded with a sign clip (names: lbru rbru lbrd rbrd aaa ooo eee pout mbp fv th jsch cgng)
 *   setSentence(expr)    sentence-level markers {browUp, browDown, shake} from the grammar step (question / negation)
 * The numbers for the sentence markers come from public/signs/face_map.json; they are NOT verified by an ISL signer.
 */
import * as THREE from "three";

export const MOUTH_SHAPES = {
  //        width  height  (relative to the overlay's base size)
  aaa:  [0.85, 1.00],  // open
  ooo:  [0.45, 0.80],  // round
  eee:  [1.10, 0.28],  // wide, thin
  pout: [0.40, 0.45],
  mbp:  [0.90, 0.0],   // lips together
  fv:   [0.90, 0.18],
  th:   [0.80, 0.22],
  jsch: [0.55, 0.55],
  cgng: [0.80, 0.40],
};
const BROW_UP = 0.022, BROW_DOWN = 0.016; // head-space units (the brow bones sit about 0.216 above the head origin)

export class FaceController {
  constructor(getBone, scene) {
    this.getBone = getBone;
    this.browL = getBone("BrowL"); this.browR = getBone("BrowR");
    this.eyeL = getBone("mixamorigLeftEye"); this.eyeR = getBone("mixamorigRightEye");
    this.head = getBone("mixamorigHead");
    this.rest = new Map();
    for (const b of [this.browL, this.browR]) if (b) this.rest.set(b, b.position.clone());
    for (const b of [this.eyeL, this.eyeR]) if (b) this.rest.set(b, b.scale.clone());
    this.sign = {}; this.sentence = { browUp: 0, browDown: 0, shake: 0 };
    this.cur = { lu: 0, ru: 0, ld: 0, rd: 0, mw: 0, mh: 0, shake: 0 };
    this.t = 0; this.nextBlink = 2 + Math.random() * 2; this.blink = 0;
    this.mouth = this._makeMouth(scene);
  }

  _makeMouth(scene) {
    const lip = this.head && this._find("face_lip");
    if (!lip || !this.head) return null;
    scene.updateMatrixWorld(true);
    lip.skeleton && lip.skeleton.update();
    // bounding box of the lips AFTER skinning (the raw geometry box is in bind-pose space and lands in the wrong place)
    const box = new THREE.Box3(), tmp = new THREE.Vector3(), n = lip.geometry.attributes.position.count;
    for (let i = 0; i < n; i++) { lip.getVertexPosition(i, tmp); box.expandByPoint(tmp.applyMatrix4(lip.matrixWorld)); }
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), new THREE.MeshBasicMaterial({ color: 0x4a1620 }));
    mesh.renderOrder = 5; mesh.visible = false;
    this.head.add(mesh);
    mesh.position.copy(this.head.worldToLocal(c.clone()));
    mesh.position.z += 0.006; // sit in front of the painted lips so it is not hidden inside the skin
    const hs = this.head.getWorldScale(new THREE.Vector3()).x || 1;
    this.mouthBase = { w: Math.max(size.x, 0.01) / hs * 0.5 * 0.9, h: Math.max(size.x, 0.01) / hs * 0.5 * 0.55, d: 0.007 / hs };
    mesh.scale.set(this.mouthBase.w, 0.0001, this.mouthBase.d);
    return mesh;
  }
  _find(name) { let f = null; this._root().traverse((o) => { if (o.name === name) f = o; }); return f; }
  _root() { let o = this.head; while (o.parent) o = o.parent; return o; }

  setSign(weights) { this.sign = weights || {}; }
  setSentence(expr) { this.sentence = { browUp: 0, browDown: 0, shake: 0, ...(expr || {}) }; }

  /** target values for this moment */
  _targets() {
    const s = this.sign, x = this.sentence;
    const lu = Math.max(s.lbru || 0, x.browUp), ru = Math.max(s.rbru || 0, x.browUp);
    const ld = Math.max(s.lbrd || 0, x.browDown), rd = Math.max(s.rbrd || 0, x.browDown);
    let mw = 0, mh = 0, tot = 0;
    for (const [k, [w, h]] of Object.entries(MOUTH_SHAPES)) { const a = s[k] || 0; if (a > 0.01) { mw += w * a; mh += h * a; tot += a; } }
    if (tot > 0) { mw /= tot; mh = (mh / tot) * Math.min(1, tot); } else { mw = 0.7; mh = 0; }
    return { lu, ru, ld, rd, mw, mh, shake: x.shake };
  }

  update(dt) {
    this.t += dt;
    const T = this._targets(), k = 1 - Math.exp(-dt * 14), c = this.cur;
    for (const key of Object.keys(c)) c[key] += (T[key] - c[key]) * k;
    const set = (b, up, down) => { if (!b) return; const r = this.rest.get(b); b.position.set(r.x, r.y + BROW_UP * up - BROW_DOWN * down, r.z); };
    set(this.browL, c.lu, c.ld); set(this.browR, c.ru, c.rd);
    if (this.mouth) {
      this.mouth.visible = c.mh > 0.03;
      this.mouth.scale.set(this.mouthBase.w * c.mw, this.mouthBase.h * Math.max(c.mh, 0.0001), this.mouthBase.d);
    }
    // blink
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) { this.blink = 0.14; this.nextBlink = 2.5 + Math.random() * 3; }
    let closed = 0;
    if (this.blink > 0) { this.blink -= dt; closed = Math.sin(Math.max(this.blink, 0) / 0.14 * Math.PI); }
    for (const e of [this.eyeL, this.eyeR]) if (e) { const r = this.rest.get(e); e.scale.set(r.x, r.y * (1 - 0.9 * closed), r.z); }
    // negation: a small side-to-side head shake added on top of the current head pose
    if (this.head) {
      // undo last frame's shake only if nothing else has moved the head since
      if (this.shakeQ && this.shakeAfter && this.head.quaternion.equals(this.shakeAfter)) this.head.quaternion.multiply(this.shakeQ.clone().invert());
      this.shakeQ = null;
      if (c.shake > 0.02) {
        const a = Math.sin(this.t * 9) * 0.16 * c.shake;
        this.shakeQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
        this.head.quaternion.multiply(this.shakeQ);
        this.shakeAfter = this.head.quaternion.clone();
      }
    }
  }
}
