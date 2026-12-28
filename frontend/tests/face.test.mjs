import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { FaceController } from "../src/avatar/face.js";

const bone = (n) => { const o = new THREE.Object3D(); o.name = n; return o; };
function make() {
  const bones = { BrowL: bone("BrowL"), BrowR: bone("BrowR"), mixamorigLeftEye: bone("L"), mixamorigRightEye: bone("R"), mixamorigHead: bone("H") };
  bones.BrowL.position.set(0.03, 0.2, 0.08); bones.BrowR.position.set(-0.03, 0.2, 0.08);
  return { f: new FaceController((n) => bones[n] || null, new THREE.Scene()), bones };
}
const run = (f, s = 1) => { for (let i = 0; i < 60; i++) f.update(s / 60); };

test("question sentence raises both brows, wh lowers them", () => {
  const { f, bones } = make(); f.nextBlink = 999;
  f.setSentence({ browUp: 1 }); run(f);
  assert.ok(bones.BrowL.position.y > 0.2 + 0.015 && bones.BrowR.position.y > 0.2 + 0.015);
  f.setSentence({ browDown: 1 }); run(f);
  assert.ok(bones.BrowL.position.y < 0.2 - 0.010);
});
test("sign mouth weights drive the mouth target and clearing returns to rest", () => {
  const { f } = make(); f.nextBlink = 999;
  f.setSign({ aaa: 1 }); const t = f._targets(); assert.ok(t.mh > 0.9);
  f.setSign(null); assert.equal(f._targets().mh, 0);
});
test("blink squashes the eye bones and restores them", () => {
  const { f, bones } = make(); f.nextBlink = 0; f.update(0.01);
  f.update(0.05); assert.ok(bones.mixamorigLeftEye.scale.y < 0.5);
  run(f, 1); f.nextBlink = 999; run(f, 0.5); assert.ok(bones.mixamorigLeftEye.scale.y > 0.99);
});
