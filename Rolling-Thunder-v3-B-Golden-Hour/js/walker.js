// On-foot player character: procedural low-poly human with a walk/run cycle.
import * as THREE from 'three';
import { clamp, damp, wrapAngle } from './util.js?v=cp6';

export class Walker {
  constructor(night) {
    this.root = new THREE.Group(); this.body = this.root; this.root.name = 'walker';
    const skin = new THREE.MeshStandardMaterial({ color: 0xc89878, roughness: 0.7 });
    const jacket = new THREE.MeshStandardMaterial({ color: night ? 0x15161a : 0x2a2420, roughness: 0.75 });
    const jeans = new THREE.MeshStandardMaterial({ color: 0x1d2a44, roughness: 0.85 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x15100c, roughness: 0.9 });
    const glove = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.55 });
    const accent = new THREE.MeshStandardMaterial({ color: night ? 0x9a1018 : 0xc85a12, roughness: 0.6 });
    const M = (g, m, x = 0, y = 0, z = 0, p = this.root) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; p.add(o); return o; };
    this.hips = new THREE.Group(); this.hips.position.y = 0.95; this.root.add(this.hips);
    const torso = M(new THREE.CapsuleGeometry(0.17, 0.36, 6, 14), jacket, 0, 0.32, 0, this.hips); torso.scale.set(1.15, 1, 0.75);
    M(new THREE.BoxGeometry(0.36, 0.035, 0.02), accent, 0, 0.42, 0.13, this.hips);
    M(new THREE.CylinderGeometry(0.05, 0.06, 0.08, 10), skin, 0, 0.66, 0, this.hips);
    this.head = new THREE.Group(); this.head.position.y = 0.8; this.hips.add(this.head);
    const hd = M(new THREE.SphereGeometry(0.11, 20, 16), skin, 0, 0, 0, this.head); hd.scale.set(0.9, 1.08, 1);
    const hr = M(new THREE.SphereGeometry(0.115, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, 0, 0.015, -0.01, this.head); hr.scale.set(0.95, 1.05, 1.05);
    M(new THREE.BoxGeometry(0.14, 0.03, 0.02), new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.1, metalness: 0.6 }), 0, 0.02, 0.1, this.head); // shades
    const limb = (len, r0, r1, mat) => { const g = new THREE.CylinderGeometry(r0, r1, len, 10); g.translate(0, -len / 2, 0); return [g, mat]; };
    this.legs = []; this.arms = [];
    for (const s of [-1, 1]) {
      const thigh = new THREE.Group(); thigh.position.set(s * 0.1, 0, 0); this.hips.add(thigh);
      M(...limb(0.45, 0.075, 0.06, jeans), 0, 0, 0, thigh);
      const shin = new THREE.Group(); shin.position.y = -0.45; thigh.add(shin);
      M(...limb(0.45, 0.058, 0.045, jeans), 0, 0, 0, shin);
      const ft = M(new THREE.BoxGeometry(0.1, 0.07, 0.25), shoe, 0, -0.47, 0.05, shin);
      this.legs.push({ thigh, shin, s });
      const up = new THREE.Group(); up.position.set(s * 0.23, 0.58, 0); this.hips.add(up);
      M(...limb(0.3, 0.055, 0.045, jacket), 0, 0, 0, up);
      const fo = new THREE.Group(); fo.position.y = -0.3; up.add(fo);
      M(...limb(0.27, 0.045, 0.038, jacket), 0, 0, 0, fo);
      M(new THREE.SphereGeometry(0.045, 10, 8), glove, 0, -0.3, 0, fo);
      this.arms.push({ up, fo, s });
    }
    this.x = 0; this.z = 0; this.h = 0; this.vx = 0; this.vz = 0; this.vF = 0; this.vL = 0; this.yawRate = 0; this.steerS = 0;
    this.phase = 0; this.spec = { top: 6 }; this.nitroOn = false; this.radius = 0.35;
    this.eye = new THREE.Vector3(0, 1.7, 0);
  }
  get speed() { return Math.hypot(this.vx, this.vz); }
  place(x, z, h) { this.x = x; this.z = z; this.h = h; this.vx = this.vz = 0; this.sync(0); }
  step(dt, inp) {
    inp = { throttle: inp.throttle || 0, brake: inp.brake || 0, steer: inp.steer || 0 };
    const run = 5.6, back = 2.2;
    this.yawRate = damp(this.yawRate, inp.steer * 2.8, 10, dt); this.h = wrapAngle(this.h + this.yawRate * dt);
    const tgt = inp.throttle ? run : inp.brake ? -back : 0;
    this.vF = damp(this.vF, tgt, 8, dt);
    this.vx = Math.sin(this.h) * this.vF; this.vz = Math.cos(this.h) * this.vF;
    this.x += this.vx * dt; this.z += this.vz * dt;
  }
  sync(dt) {
    this.root.position.set(this.x, 0, this.z); this.root.rotation.y = this.h;
    const sp = Math.abs(this.vF), k = clamp(sp / 5.6, 0, 1);
    this.phase += dt * (2 + sp * 1.55) * Math.sign(this.vF || 1);
    const sw = Math.sin(this.phase);
    for (const L of this.legs) { const a = sw * L.s; L.thigh.rotation.x = a * (0.25 + 0.55 * k); L.shin.rotation.x = Math.max(0, -Math.cos(this.phase + (L.s > 0 ? 0 : Math.PI))) * (0.2 + 1.0 * k); }
    for (const A of this.arms) { A.up.rotation.x = -sw * A.s * (0.2 + 0.6 * k); A.up.rotation.z = A.s * 0.12; A.fo.rotation.x = -(0.25 + 0.9 * k); }
    this.hips.position.y = 0.95 + Math.abs(Math.cos(this.phase)) * 0.05 * k;
    this.hips.rotation.x = 0.12 * k; this.head.rotation.x = -0.1 * k;
  }
}
