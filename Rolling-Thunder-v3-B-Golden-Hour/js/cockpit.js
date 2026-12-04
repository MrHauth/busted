// Rolling Thunder v3: driver cockpit detail layer for the player car.
// Live digital/analogue dash display, centre nav screen, render-to-texture mirrors,
// gloved hands + arms on the yoke, paddles, ambient LED trim, windscreen mask for
// rain/dirt post effect, head bob and g-force lean.
import * as THREE from 'three';
import { clamp, damp, lerp } from './util.js';

const TAU = Math.PI * 2;

function leatherNormal(size = 256, seed = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d');
  const h = new Float32Array(size * size); let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 900; k++) { const cx = rnd() * size, cy = rnd() * size, r = 2 + rnd() * 5; for (let y = -r; y <= r; y++) for (let xx = -r; xx <= r; xx++) { const d = Math.hypot(xx, y) / r; if (d < 1) { const ix = ((cx + xx) | 0 + size) % size, iy = ((cy + y) | 0 + size) % size; h[iy * size + ix] += (1 - d) * 0.6; } } }
  for (let i = 0; i < h.length; i++) h[i] += rnd() * 0.25;
  const img = x.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let xx = 0; xx < size; xx++) {
    const i = y * size + xx, dx = h[y * size + (xx + 1) % size] - h[i], dy = h[((y + 1) % size) * size + xx] - h[i];
    const n = new THREE.Vector3(-dx * 2, -dy * 2, 1).normalize();
    img.data[i * 4] = (n.x * 0.5 + 0.5) * 255; img.data[i * 4 + 1] = (n.y * 0.5 + 0.5) * 255; img.data[i * 4 + 2] = (n.z * 0.5 + 0.5) * 255; img.data[i * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace;
  return t;
}

function carbonTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
  for (let y = 0; y < 16; y++) for (let xx = 0; xx < 16; xx++) {
    const g = x.createLinearGradient(xx * 8, y * 8, xx * 8 + 8, y * 8 + 8); const a = (xx + y) % 2;
    g.addColorStop(0, a ? '#2a2c30' : '#141518'); g.addColorStop(1, a ? '#121316' : '#2b2d32'); x.fillStyle = g; x.fillRect(xx * 8, y * 8, 8, 8);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class Cockpit {
  constructor(game) {
    this.g = game; this.build = game.build; this.night = game.build.night;
    this.acc = this.night ? '#35e0ff' : '#ffae3a'; this.accHex = this.night ? 0x35e0ff : 0xffae3a;
    this.group = new THREE.Group(); this.group.name = 'cockpit-extras';
    this.leatherN = leatherNormal();
    this.gloveMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 0.55, metalness: 0.0, normalMap: this.leatherN, normalScale: new THREE.Vector2(0.6, 0.6) });
    this.gloveAccent = new THREE.MeshStandardMaterial({ color: this.night ? 0x8a0f18 : 0xc25a10, roughness: 0.5 });
    this.sleeveMat = new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.95, normalMap: this.leatherN, normalScale: new THREE.Vector2(0.3, 0.3) });
    // CP4 jacket sleeve: woven fabric (twill normal + albedo), soft sheen, contrast piping
    this.fabricT = fabricTex(this.night);
    this.jacketMat = new THREE.MeshPhysicalMaterial({ color: this.night ? 0x1a1f2a : 0x4a3c2e, map: this.fabricT.map, normalMap: this.fabricT.normal, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.82, sheen: 0.45, sheenRoughness: 0.6, sheenColor: new THREE.Color(this.night ? 0x505a70 : 0xa08060) });
    this.carbonMat = new THREE.MeshPhysicalMaterial({ map: carbonTex(), roughness: 0.35, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 });
    this.alu = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.28, metalness: 1 });
    this.blackPlastic = new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.6 });
    // dash display canvas (replaces the model's static emissive map)
    this.dashC = document.createElement('canvas'); this.dashC.width = 1024; this.dashC.height = 256; this.dashX = this.dashC.getContext('2d');
    this.dashTex = new THREE.CanvasTexture(this.dashC); this.dashTex.flipY = false; this.dashTex.colorSpace = THREE.SRGBColorSpace;
    // centre nav screen
    this.navC = document.createElement('canvas'); this.navC.width = 512; this.navC.height = 320; this.navX = this.navC.getContext('2d');
    this.navTex = new THREE.CanvasTexture(this.navC); this.navTex.colorSpace = THREE.SRGBColorSpace;
    // mirrors
    this.mirrorRT = new THREE.WebGLRenderTarget(384, 112, { samples: 0 });
    this.mirrorRT.texture.colorSpace = THREE.SRGBColorSpace;
    this.mirrorCam = new THREE.PerspectiveCamera(28, 384 / 112, 0.5, 260);
    this.maskRT = new THREE.WebGLRenderTarget(16, 16);
    this.maskBlack = new THREE.MeshBasicMaterial({ color: 0x000000 });
    this.t = 0; this.sweep = 0; this.rpmS = 0; this.frameN = 0;
    this.lean = new THREE.Vector3(); this.prevVF = 0; this.prevYaw = 0; this.accLong = 0; this.accLat = 0;
    this.camOffset = new THREE.Vector3(); this.camRot = new THREE.Euler();
  }

  attach(car) {
    if (this.car === car) return;
    this.car = car; car.body.add(this.group);
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.windshield = null; this.maskMesh = null; this.hands = [];
    // hook the dash display material
    car.model.traverse((o) => {
      if (!o.isMesh) return;
      const n = o.material.name || '';
      if (n === 'Dashboard') { o.material = o.material.clone(); o.material.emissiveMap = this.dashTex; o.material.emissive = new THREE.Color(1, 1, 1); o.material.emissiveIntensity = 2.2; o.material.color = new THREE.Color(0x020202); this.dashMesh = o; }
      if (/Windshield$/.test(o.name)) this.windshield = o;
    });
    // windscreen mask clone (layer 7 only)
    if (this.windshield) {
      const m = new THREE.Mesh(this.windshield.geometry, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthFunc: THREE.LessEqualDepth }));
      m.layers.set(7); this.windshield.add(m); this.maskMesh = m;
    }
    const sw = car.steeringWheel; this.sw = sw;
    if (!sw) return;
    // wheel extents in its own local space
    sw.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(sw.matrixWorld).invert(), bb = new THREE.Box3();
    sw.traverse((m) => { if (m.isMesh && /Wheel0/.test(m.name)) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld))); } });
    if (bb.isEmpty()) sw.traverse((m) => { if (m.isMesh) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld))); } });
    this.swBox = bb;
    const c = bb.getCenter(new THREE.Vector3()), s = bb.getSize(new THREE.Vector3());
    // the column axis is local +y (towards driver), wheel plane spans x / z
    const halfW = s.x / 2, rimY = bb.max.y - 0.02;
    // hands live on a pivot that follows the wheel up to ~100 deg, then the grip slides (hand-over-hand)
    const hp = new THREE.Group(); hp.position.copy(sw.position); hp.quaternion.copy(car.swQ0); sw.parent.add(hp); this.handPivot = hp; this.group.userData.hp = hp;
    for (const side of [-1, 1]) {
      const hand = this.makeGlove(side);
      hand.position.set(c.x + side * (halfW - 0.012), rimY, c.z + 0.005);
      hp.add(hand); this.hands.push(hand);
      // paddle shifter behind the rim
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.006, 0.05), this.carbonMat);
      pad.position.set(c.x + side * (halfW - 0.05), bb.min.y + 0.03, c.z + 0.035); pad.rotation.z = side * 0.25; sw.add(pad);
      // rotary + buttons on the yoke spokes
      for (let k = 0; k < 2; k++) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.0065, 0.0065, 0.005, 16), k === 0 ? new THREE.MeshStandardMaterial({ color: side < 0 ? 0xd01020 : 0x1060ff, emissive: side < 0 ? 0x500008 : 0x001860, roughness: 0.4 }) : this.alu);
        b.position.set(c.x + side * 0.046, rimY - 0.01, c.z + 0.012 - k * 0.022); sw.add(b);
      }
    }
    // arms (updated per frame)
    // forearm in a jacket sleeve: lathed profile (wrist y=-0.5 -> elbow y=+0.5, scaled to length per frame),
    // ribbed knit cuff and a piping ring in the accent colour
    const prof = [[0.0, -0.5], [0.031, -0.5], [0.034, -0.49], [0.035, -0.4], [0.033, -0.385], [0.037, -0.37], [0.041, -0.25], [0.045, -0.1], [0.047, 0.05], [0.046, 0.2], [0.05, 0.35], [0.052, 0.5]];
    const sleeveG = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 24);
    const cuffG = new THREE.CylinderGeometry(0.0352, 0.0352, 0.09, 24, 1, true).translate(0, -0.44, 0);
    const pipeG = new THREE.TorusGeometry(0.0375, 0.0028, 6, 24).rotateX(Math.PI / 2).translate(0, -0.37, 0);
    const cuffMat = new THREE.MeshStandardMaterial({ color: 0x0c0d10, roughness: 0.9, normalMap: this.fabricT.rib, normalScale: new THREE.Vector2(1, 1) });
    this.arms = [-1, 1].map(() => { const a = new THREE.Group(); for (const [g, m] of [[sleeveG, this.jacketMat], [cuffG, cuffMat], [pipeG, this.gloveAccent]]) { const mm = new THREE.Mesh(g, m); mm.frustumCulled = false; mm.receiveShadow = true; a.add(mm); } this.group.add(a); return a; });
    // rear-view mirror at the top centre of the windscreen
    const eye = car.eye;
    const mGrp = new THREE.Group(); mGrp.position.set(eye.x, eye.y + 0.25, eye.z + 0.6); this.group.add(mGrp);
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.075, 0.03), this.blackPlastic); mGrp.add(housing);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.235, 0.064), new THREE.MeshBasicMaterial({ map: this.mirrorRT.texture, toneMapped: false, color: new THREE.Color(0.9, 0.9, 0.95) }));
    glass.rotation.y = Math.PI; glass.position.z = -0.016; mGrp.add(glass);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.012, 0.3, 8), this.blackPlastic); stem.position.set(0, 0.17, 0.02); mGrp.add(stem);
    mGrp.rotation.x = -0.06; this.mirror = mGrp;
    this.mirrorRT.texture.wrapS = THREE.RepeatWrapping; this.mirrorRT.texture.repeat.x = -1; this.mirrorRT.texture.offset.x = 1;
    // centre nav screen on a carbon pod to the right of the yoke
    const pod = new THREE.Group(); pod.position.set(car.swPos.x - 0.4, car.swPos.y + 0.13, car.swPos.z - 0.1); pod.rotation.set(-0.3, Math.PI + 0.42, 0, 'YXZ');
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.13, 0.015), this.carbonMat); pod.add(bezel);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.184, 0.115), new THREE.MeshBasicMaterial({ map: this.navTex, toneMapped: false, color: new THREE.Color(1.2, 1.2, 1.2) }));
    scr.position.z = 0.0085; pod.add(scr); this.group.add(pod); this.pod = pod;
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.014, 0.12, 10), this.alu); arm.position.set(0, -0.09, -0.02); pod.add(arm);
    // ambient LED strips along the dash edge and door sills
    this.ledMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.accHex).multiplyScalar(this.night ? 2.5 : 1.4), toneMapped: false });
    const mkStrip = (x0, y0, z0, x1, y1, z1) => { const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1); const L = a.distanceTo(b); const m = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.004, L), this.ledMat); m.position.copy(a).add(b).multiplyScalar(0.5); m.lookAt(b.clone().applyMatrix4(car.body.matrixWorld)); this.group.add(m); return m; };
    this.strips = [];
    car.body.updateMatrixWorld(true);
    const sx = car.swPos.x, sy = car.swPos.y, sz = car.swPos.z;
    // LED strip under the windscreen cowl + aluminium air vents in the dash wings
    const e = car.eye;
    const led = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.005, 0.006), this.ledMat); led.position.set(e.x, e.y - 0.05, e.z + 0.92); this.group.add(led);
    for (const side of [-1, 1]) {
      const v = new THREE.Group(); v.position.set(e.x + side * 0.42, e.y - 0.16, e.z + 0.66); v.rotation.set(-0.5, Math.PI - side * 0.35, 0, 'YXZ');
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.008, 10, 32), this.alu); v.add(ring);
      const back = new THREE.Mesh(new THREE.CircleGeometry(0.045, 24), this.blackPlastic); back.position.z = -0.01; v.add(back);
      for (let k = -2; k <= 2; k++) { const sl = new THREE.Mesh(new THREE.BoxGeometry(0.08 * Math.sqrt(1 - (k / 2.6) ** 2), 0.004, 0.012), this.alu); sl.position.y = k * 0.016; sl.rotation.x = 0.4; v.add(sl); }
      const glow = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.0025, 6, 32), this.ledMat); v.add(glow);
      this.group.add(v);
    }
    // dash glow light
    this.dashLight = new THREE.PointLight(this.accHex, 0, 1.4, 2); this.dashLight.position.set(sx, sy + 0.12, sz - 0.05); this.group.add(this.dashLight);
    // CP4 cabin fill (A): soft cool courtesy/ambient light so the interior reads at night
    const e0 = car.eye; this.cabinLight = new THREE.PointLight(this.night ? 0xd0d8ff : 0xffd8b0, 0, 2.4, 1.6); this.cabinLight.position.set(e0.x - 0.25, e0.y + 0.28, e0.z + 0.45); this.group.add(this.cabinLight);
    this.footLight = new THREE.PointLight(this.accHex, 0, 1.6, 2); this.footLight.position.set(e0.x - 0.3, e0.y - 0.55, e0.z + 0.55); this.group.add(this.footLight);
    this.sweep = 1.4; // startup needle sweep
  }

  makeGlove(side) {
    const g = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), this.gloveMat); palm.scale.set(0.028, 0.045, 0.04); palm.position.set(side * 0.022, 0.0, 0.0); g.add(palm);
    const back = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), this.gloveAccent); back.scale.set(0.012, 0.03, 0.03); back.position.set(side * 0.045, 0.004, 0.0); g.add(back);
    // four fingers wrapping around the rim towards the dash (-z local)
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Group(); f.position.set(side * 0.01, -0.03 + i * 0.019, 0.03);
      const seg1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, 0.022, 4, 10), this.gloveMat); seg1.rotation.z = Math.PI / 2; seg1.position.x = -side * 0.014; f.add(seg1);
      const seg2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.008, 0.018, 4, 10), this.gloveMat); seg2.position.set(-side * 0.03, 0, -0.012); seg2.rotation.x = Math.PI / 2; f.add(seg2);
      g.add(f);
    }
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0095, 0.03, 4, 10), this.gloveMat); thumb.position.set(-side * 0.005, 0.045, -0.006); thumb.rotation.z = side * 0.9; g.add(thumb);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.03, 0.05, 16), this.sleeveMat); cuff.rotation.z = Math.PI / 2; cuff.position.set(side * 0.07, 0.0, 0.0); g.add(cuff);
    g.userData.wrist = new THREE.Vector3(side * 0.09, 0, 0);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = true; } });
    return g;
  }

  update(dt, active) {
    const car = this.car; if (!car) return;
    this.group.visible = active;
    if (this.hands) this.hands.forEach((h) => (h.visible = active));
    if (this.handPivot && car.swAxis) this.handPivot.quaternion.copy(car.swQ0).multiply(new THREE.Quaternion().setFromAxisAngle(car.swAxis, clamp(car.wheelAngle || 0, -0.85, 0.85))); // hands follow the rim to ~50° then the rim slides through them (keeps the arms out of the sightline)
    if (this.maskMesh) this.maskMesh.visible = active;
    if (!active) { if (this.dashLight) this.dashLight.intensity = 0; if (this.cabinLight) this.cabinLight.intensity = 0; if (this.footLight) this.footLight.intensity = 0; return; }
    this.t += dt; this.frameN++;
    // g-forces
    const aL = (car.vF - this.prevVF) / Math.max(dt, 1e-3); this.prevVF = car.vF;
    const aLat = car.yawRate * car.speed;
    this.accLong = damp(this.accLong, clamp(aL, -30, 20), 6, dt); this.accLat = damp(this.accLat, clamp(aLat, -25, 25), 5, dt);
    const bob = Math.sin(this.t * (6 + car.speed * 0.25)) * Math.min(car.speed, 40) * 0.00012;
    this.camOffset.set(clamp(-this.accLat * 0.0016, -0.035, 0.035), bob + clamp(-Math.abs(this.accLat) * 0.0003, -0.008, 0), clamp(-this.accLong * 0.0018, -0.04, 0.03));
    this.camRot.set(clamp(this.accLong * 0.0012, -0.03, 0.025), 0, clamp(this.accLat * 0.0018, -0.04, 0.04));
    // arms: wrist (on wheel) -> shoulder (in body space)
    if (this.hands && this.arms) {
      car.body.updateMatrixWorld(true);
      const invB = new THREE.Matrix4().copy(car.body.matrixWorld).invert();
      this.hands.forEach((h, i) => {
        const side = i ? 1 : -1;
        const w = h.localToWorld(h.userData.wrist.clone()).applyMatrix4(invB);
        const sh = car.eye.clone().add(new THREE.Vector3(side * 0.27, -0.3, -0.22));
        // forearm only (wrist -> ~28 cm toward the shoulder): a full upper arm reads as a pole across the view
        const a = this.arms[i]; const dir = sh.clone().sub(w).normalize(); const L = Math.min(w.distanceTo(sh), 0.3);
        a.position.copy(w).addScaledVector(dir, L * 0.5); a.scale.set(1, L, 1);
        a.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      });
    }
    if (this.dashLight) this.dashLight.intensity = this.night ? 1.1 : 0.15;
    if (this.cabinLight) this.cabinLight.intensity = this.night ? 1.3 : 0.25;
    if (this.footLight) this.footLight.intensity = this.night ? 0.7 : 0.0;
    if (this.frameN % 2 === 0) this.drawDash();
    if (this.frameN % 6 === 0) this.drawNav();
  }

  rpm() {
    const p = this.car; const gt = [0, 12, 22, 33, 45, 58, 80]; let g = 1; while (g < 6 && p.speed > gt[g]) g++;
    const r = clamp((p.speed - gt[g - 1]) / (gt[g] - gt[g - 1]), 0, 1);
    return { g, r: p.input.throttle > 0 ? 0.32 + r * 0.66 : 0.22 + r * 0.5 };
  }

  drawDash() {
    const x = this.dashX, W = 1024, H = 256, p = this.car, G = this.g;
    const { g, r } = this.rpm();
    let rpm = r; if (this.sweep > 0) { this.sweep -= 1 / 30; const k = 1 - Math.abs(this.sweep - 0.7) / 0.7; rpm = Math.max(rpm, clamp(k, 0, 1)); }
    this.rpmS = lerp(this.rpmS, rpm, 0.35);
    const limit = this.rpmS > 0.94 && Math.floor(this.t * 12) % 2 === 0;
    x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    const acc = this.acc;
    // frame
    x.strokeStyle = limit ? '#ff2030' : acc; x.lineWidth = 5; x.beginPath(); x.moveTo(60, 20); x.lineTo(W - 60, 20); x.lineTo(W - 14, H - 24); x.lineTo(14, H - 24); x.closePath(); x.stroke();
    // analogue tach (left)
    const cx = 200, cy = 150, R = 100, a0 = Math.PI * 0.8, a1 = Math.PI * 2.2;
    x.lineWidth = 10; x.strokeStyle = 'rgba(255,255,255,0.12)'; x.beginPath(); x.arc(cx, cy, R, a0, a1); x.stroke();
    x.strokeStyle = acc; x.beginPath(); x.arc(cx, cy, R, a0, a0 + (a1 - a0) * Math.min(this.rpmS, 0.82)); x.stroke();
    if (this.rpmS > 0.82) { x.strokeStyle = '#ff2030'; x.beginPath(); x.arc(cx, cy, R, a0 + (a1 - a0) * 0.82, a0 + (a1 - a0) * this.rpmS); x.stroke(); }
    x.fillStyle = '#ccd'; x.font = 'bold 20px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
    for (let i = 0; i <= 9; i++) { const a = a0 + (a1 - a0) * i / 9; x.fillText(String(i), cx + Math.cos(a) * (R - 26), cy + Math.sin(a) * (R - 26)); x.fillRect(cx + Math.cos(a) * (R + 9) - 2, cy + Math.sin(a) * (R + 9) - 2, 4, 4); }
    const na = a0 + (a1 - a0) * this.rpmS;
    x.strokeStyle = '#ff3a20'; x.lineWidth = 6; x.beginPath(); x.moveTo(cx - Math.cos(na) * 14, cy - Math.sin(na) * 14); x.lineTo(cx + Math.cos(na) * (R - 6), cy + Math.sin(na) * (R - 6)); x.stroke();
    x.fillStyle = '#222'; x.beginPath(); x.arc(cx, cy, 14, 0, TAU); x.fill();
    x.fillStyle = '#9ab'; x.font = 'bold 14px Arial'; x.fillText('x1000 RPM', cx, cy + 44);
    // shift lights
    for (let i = 0; i < 12; i++) { const on = this.rpmS > 0.55 + i * 0.035; x.fillStyle = on ? (limit ? '#ff2030' : i < 5 ? '#30ff60' : i < 9 ? '#ffd020' : '#ff2030') : 'rgba(255,255,255,0.07)'; x.beginPath(); x.arc(360 + i * 28, 46, 9, 0, TAU); x.fill(); }
    // digital speed
    const kmh = Math.round(p.speed * 3.6);
    x.fillStyle = '#fff'; x.font = 'bold 118px "Arial Narrow", Arial'; x.textAlign = 'right'; x.fillText(String(kmh), 640, 150);
    x.font = 'bold 22px Arial'; x.fillStyle = '#9ab'; x.textAlign = 'left'; x.fillText('KM/H', 650, 172);
    // gear
    x.strokeStyle = acc; x.lineWidth = 4; x.strokeRect(740, 70, 100, 120);
    x.fillStyle = limit ? '#ff2030' : acc; x.font = 'bold 96px Arial'; x.textAlign = 'center'; x.fillText(p.vF < -0.5 ? 'R' : String(g), 790, 132);
    // right column: heat / nitro / g-meter
    x.fillStyle = G.stars ? '#ff3344' : '#3f5'; x.font = 'bold 26px Arial'; x.fillText(G.stars ? '★'.repeat(G.stars) : 'CLEAR', 920, 80);
    const gx = 920, gy = 150; x.strokeStyle = 'rgba(255,255,255,0.25)'; x.lineWidth = 2; x.beginPath(); x.arc(gx, gy, 34, 0, TAU); x.stroke(); x.beginPath(); x.moveTo(gx - 34, gy); x.lineTo(gx + 34, gy); x.moveTo(gx, gy - 34); x.lineTo(gx, gy + 34); x.stroke();
    x.fillStyle = acc; x.beginPath(); x.arc(gx + clamp(this.accLat / 25, -1, 1) * 30, gy - clamp(this.accLong / 25, -1, 1) * 30, 7, 0, TAU); x.fill();
    if (this.build.handling.nitro) { x.fillStyle = 'rgba(255,255,255,0.1)'; x.fillRect(330, 196, 300, 12); x.fillStyle = '#4af'; x.fillRect(330, 196, 300 * G.nitro, 12); x.fillStyle = '#9ab'; x.font = 'bold 14px Arial'; x.fillText('NOS', 315, 202); }
    else { x.fillStyle = '#9ab'; x.font = 'bold 14px Arial'; x.fillText('TC  ON   ·   ABS  ON', 480, 202); }
    const ind = p.indicator || {};
    x.fillStyle = ind.R ? '#30ff60' : 'rgba(255,255,255,0.07)'; x.beginPath(); x.moveTo(330, 100); x.lineTo(360, 80); x.lineTo(360, 120); x.fill();
    x.fillStyle = ind.L ? '#30ff60' : 'rgba(255,255,255,0.07)'; x.beginPath(); x.moveTo(700, 100); x.lineTo(670, 80); x.lineTo(670, 120); x.fill();
    if (G.hazards) { x.fillStyle = '#ff3030'; x.font = 'bold 18px Arial'; x.textAlign = 'center'; x.fillText('▲ HAZARD', 515, 202); }
    this.dashTex.needsUpdate = true;
  }

  drawNav() {
    const x = this.navX, W = 512, H = 320, G = this.g;
    x.fillStyle = '#05070b'; x.fillRect(0, 0, W, H);
    const mm = G.hud && G.hud.mm;
    if (mm) { x.save(); x.beginPath(); x.rect(8, 40, W - 16, H - 80); x.clip(); x.drawImage(mm, (W - 300) / 2, 40 - 30 + (H - 80 - 300) / 2 + 30, 300, 300); x.restore(); }
    x.fillStyle = this.acc; x.font = 'bold 22px Arial'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText('NAV · SAFEHOUSE', 16, 22);
    x.fillStyle = '#9ab'; x.textAlign = 'right'; x.font = 'bold 20px Arial';
    const sh = G.safePos || G.city.safePos; if (sh && G.player) x.fillText(Math.round(Math.hypot(sh.x - G.player.x, sh.z - G.player.z)) + ' m', W - 16, 22);
    x.textAlign = 'left'; x.fillStyle = '#ccd'; x.font = 'bold 18px Arial'; const tt = Math.max(0, Math.ceil(G.timeLeft ?? 0)); x.fillText(`${Math.floor(tt / 60)}:${String(tt % 60).padStart(2, '0')}  ·  ${G.police ? G.police.filter((c) => !c.disabled).length : 0} UNITS`, 16, H - 20);
    this.navTex.needsUpdate = true;
  }

  // render-to-texture passes (call before the main render)
  renderExtras(renderer, scene, camera, active, quality) {
    if (!active || !this.car) return;
    const car = this.car;
    // rear-view mirror: every other frame
    if (this.frameN % 2 === 0) {
      const c = this.mirrorCam; car.body.updateMatrixWorld(true);
      c.position.set(car.eye.x, car.eye.y + 0.25, car.rear - 0.2); car.body.localToWorld(c.position);
      const tgt = new THREE.Vector3(car.eye.x, car.eye.y - 0.2, car.rear - 30); car.body.localToWorld(tgt); c.lookAt(tgt);
      const vis = car.root.visible; car.root.visible = false;
      renderer.setRenderTarget(this.mirrorRT); renderer.clear(); renderer.render(scene, c);
      car.root.visible = vis; renderer.setRenderTarget(null);
    }
    // windscreen mask
    if (this.maskMesh) {
      const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
      const w = Math.max(16, sz.x >> 1), h = Math.max(16, sz.y >> 1);
      if (this.maskRT.width !== w || this.maskRT.height !== h) this.maskRT.setSize(w, h);
      const ov = scene.overrideMaterial, bg = scene.background, ac = renderer.autoClear, oldLayers = camera.layers.mask;
      const cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha();
      renderer.setRenderTarget(this.maskRT); renderer.setClearColor(0x000000, 1); renderer.clear();
      const parent = car.root.parent;
      const tmp = new THREE.Scene(); tmp.overrideMaterial = this.maskBlack; tmp.add(car.root);
      renderer.render(tmp, camera);
      tmp.overrideMaterial = null; camera.layers.set(7); renderer.autoClear = false; renderer.render(tmp, camera);
      renderer.autoClear = ac; camera.layers.mask = oldLayers;
      parent.add(car.root);
      renderer.setClearColor(cc, ca);
      renderer.setRenderTarget(null);
    }
  }
}

// woven jacket fabric: twill albedo variation + matching normal map, plus a knit rib for cuffs
function fabricTex(night) {
  const S = 256, mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; return [c, c.getContext('2d')]; };
  const [a, ax] = mk(), [n, nx] = mk(), [r, rx] = mk();
  ax.fillStyle = '#c8c8c8'; ax.fillRect(0, 0, S, S); nx.fillStyle = 'rgb(128,128,255)'; nx.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 4) for (let x = 0; x < S; x += 4) { // 2/2 twill: diagonal ridges
    const on = ((x / 4 + y / 4) % 4) < 2; const v = on ? 220 : 175 + ((x * 7 + y * 13) % 20);
    ax.fillStyle = `rgb(${v},${v},${v})`; ax.fillRect(x, y, 4, 4);
    nx.fillStyle = on ? 'rgb(150,150,255)' : 'rgb(106,106,255)'; nx.fillRect(x, y, 4, 4);
  }
  rx.fillStyle = 'rgb(128,128,255)'; rx.fillRect(0, 0, S, S);
  for (let x = 0; x < S; x += 8) { rx.fillStyle = 'rgb(70,128,255)'; rx.fillRect(x, 0, 3, S); rx.fillStyle = 'rgb(186,128,255)'; rx.fillRect(x + 4, 0, 3, S); }
  const t = (c, srgb) => { const tx = new THREE.CanvasTexture(c); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.repeat.set(3, 6); if (srgb) tx.colorSpace = THREE.SRGBColorSpace; return tx; };
  const rib = t(r, false); rib.repeat.set(6, 1);
  return { map: t(a, true), normal: t(n, false), rib };
}
