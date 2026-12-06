import * as THREE from 'three';
import { clamp, damp, lerp } from './util.js?v=cp7';

const _v = new THREE.Vector3();
const _box = new THREE.Box3();
const prepped = new WeakSet();

// Merge static meshes that share a material into one mesh per material (draw calls: ~130 -> ~25 per car).
// Anything animated or looked up by name (wheels, steering column, pedals, wipers, windscreen, light bar, exhaust) is kept.
const KEEP = /^wheel_|steering_wheel|InteriorSteering|exhaust|light_bar|Windshield|Pedal|License/;
function mergeStatic(src) {
  src.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(src.matrixWorld).invert(), groups = new Map(), victims = [];
  src.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || Array.isArray(o.material) || !o.visible || o.children.length || o.geometry.morphAttributes.position) return;
    for (let q = o; q && q !== src; q = q.parent) if (KEEP.test(q.name || '') || !q.visible) return;
    const g = o.geometry, names = Object.keys(g.attributes).sort().join(',');
    const key = o.material.uuid + '|' + names + '|' + o.castShadow + '|' + o.renderOrder;
    if (!groups.has(key)) groups.set(key, { mat: o.material, list: [], cast: o.castShadow, ro: o.renderOrder, names: Object.keys(g.attributes) });
    const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    let gg = toFloatGeo(g).applyMatrix4(M); // dequantize first: KHR_mesh_quantization int16 attrs would clamp to [-1,1]
    if (M.determinant() < 0) { // mirrored node: flip winding so front faces stay front
      gg = gg.index ? gg.toNonIndexed() : gg;
      for (const at of Object.values(gg.attributes)) for (let i = 0; i + 2 < at.count; i += 3) for (let k = 0; k < at.itemSize; k++) { const t = at.getComponent(i + 1, k); at.setComponent(i + 1, k, at.getComponent(i + 2, k)); at.setComponent(i + 2, k, t); }
    }
    groups.get(key).list.push(gg);
    victims.push(o);
  });
  let n = 0;
  for (const G of groups.values()) {
    if (G.list.length < 2) continue;
    const out = new THREE.BufferGeometry();
    const parts = G.list.map((g) => (g.index ? g.toNonIndexed() : g));
    for (const nm of G.names) {
      const a0 = parts[0].attributes[nm], tot = parts.reduce((t, g) => t + g.attributes[nm].count, 0);
      const arr = new Float32Array(tot * a0.itemSize); let off = 0;
      for (const g of parts) { const at = g.attributes[nm]; for (let i = 0; i < at.count; i++) for (let k = 0; k < a0.itemSize; k++) arr[off++] = at.getComponent(i, k); }
      out.setAttribute(nm, new THREE.BufferAttribute(arr, a0.itemSize, false));
    }
    out.computeBoundingSphere(); out.computeBoundingBox();
    const m = new THREE.Mesh(out, G.mat); m.castShadow = G.cast; m.receiveShadow = true; m.renderOrder = G.ro; m.name = 'merged_' + (G.mat.name || n);
    src.add(m); n++;
    G.done = true;
  }
  const merged = new Set(); for (const G of groups.values()) if (G.done) for (const g of G.list) merged.add(g);
  // remove only originals whose group was merged
  for (const G of groups.values()) if (G.done) G.victims = true;
  for (const o of victims) {
    const key = o.material.uuid + '|' + Object.keys(o.geometry.attributes).sort().join(',') + '|' + o.castShadow + '|' + o.renderOrder;
    if (groups.get(key).done) o.parent.remove(o);
  }
}

// copy a geometry with every attribute expanded to plain Float32 (quantized/normalized glTF attributes
// cannot hold transformed positions/normals and would be clamped to the unit cube)
function toFloatGeo(g) {
  const out = new THREE.BufferGeometry();
  if (g.index) out.setIndex(g.index.clone());
  for (const [nm, at] of Object.entries(g.attributes)) {
    const n = at.count, k = at.itemSize, arr = new Float32Array(n * k);
    for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) arr[i * k + c] = at.getComponent(i, c);
    out.setAttribute(nm, new THREE.BufferAttribute(arr, k, false));
  }
  for (const gr of g.groups) out.addGroup(gr.start, gr.count, gr.materialIndex);
  return out;
}


// ---- AI car compaction (CP4): ~25-45 draw calls -> ~12 near / ~6 far -------------------------------
// Untextured, non-emissive materials are folded into a few shared "class" materials with the original
// colours baked into vertex colours; a far LOD merges the wheels into the body too.
function carClass(m) {
  const n = m.name || '';
  if (Array.isArray(m)) return null;
  if (/light_front|headlamp_lens|projector/.test(n)) return 'light_front';
  if (/light_rear|lamp_red/.test(n)) return 'light_rear';
  if (m.map || m.emissiveMap || (m.emissive && m.emissive.getHex() !== 0 && m.emissiveIntensity > 0)) return null; // liveries, signs, screens
  if (m.transparent || (/glass|lens/.test(n) && !/mirror/.test(n))) return 'glass';
  if (/^paint|stripe/.test(n) && !/rim/.test(n)) return 'paint';
  if (m.metalness > 0.6 || m.roughness < 0.3) return 'trim_shiny';
  return 'trim_matte';
}
function geoIn(o, inv, white) {
  const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
  let g = toFloatGeo(o.geometry); g = g.index ? g.toNonIndexed() : g; g.applyMatrix4(M);
  const pos = g.attributes.position, nrm = g.attributes.normal;
  if (M.determinant() < 0) for (const at of [pos, nrm]) if (at) for (let i = 0; i + 2 < at.count; i += 3) for (let k = 0; k < 3; k++) { const t = at.getComponent(i + 1, k); at.setComponent(i + 1, k, at.getComponent(i + 2, k)); at.setComponent(i + 2, k, t); }
  const c = white ? new THREE.Color(1, 1, 1) : o.material.color.clone();
  if (!white && o.material.metalness > 0.8) c.multiplyScalar(0.75);
  const col = new Float32Array(pos.count * 3); for (let i = 0; i < pos.count; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  return { pos: pos.array, nrm: nrm ? nrm.array : null, col, uv: g.attributes.uv ? g.attributes.uv.array : null };
}
function joinParts(parts) {
  let n = 0; for (const p of parts) n += p.pos.length;
  const P = new Float32Array(n), N = new Float32Array(n), C = new Float32Array(n); let o = 0;
  for (const p of parts) { P.set(p.pos, o); if (p.nrm) N.set(p.nrm, o); C.set(p.col, o); o += p.pos.length; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3)); g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  if (parts.every((p) => p.uv)) { const U = new Float32Array((n / 3) * 2); let u = 0; for (const p of parts) { U.set(p.uv, u); u += p.uv.length; } g.setAttribute('uv', new THREE.BufferAttribute(U, 2)); }
  if (parts.some((p) => !p.nrm)) g.computeVertexNormals();
  g.computeBoundingSphere(); g.computeBoundingBox(); return g;
}
const classMats = new Map();
function classMat(cls, first) {
  const key = first.uuid + cls;
  if (classMats.has(key)) return classMats.get(key);
  const m = first.clone(); m.name = cls; m.vertexColors = true; m.map = null; m.aoMap = null; m.normalMap = null; m.roughnessMap = null; m.metalnessMap = null;
  if (cls === 'trim_matte') { m.color.setRGB(1, 1, 1); m.roughness = 0.7; m.metalness = 0.05; }
  else if (cls === 'trim_shiny') { m.color.setRGB(1, 1, 1); m.roughness = 0.22; m.metalness = 0.75; m.envMapIntensity = 1.4; }
  else if (cls === 'wheel') { m.color.setRGB(1, 1, 1); m.roughness = 0.55; m.metalness = 0.35; }
  else if (cls === 'light_front' || cls === 'light_rear') m.color.setRGB(1, 1, 1);
  else m.vertexColors = true; // paint / glass keep their colour; vertex colours are white
  m.needsUpdate = true; classMats.set(key, m); return m;
}
const KEEP_AI = /light_bar|License|exhaust/;
function compactCar(src) {
  src.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(src.matrixWorld).invert();
  const under = (o, re) => { for (let q = o; q && q !== src; q = q.parent) if (re.test(q.name || '')) return q; return null; };
  const near = new Map(), far = new Map(), victims = [], first = new Map();
  const add = (map, cls, part) => { if (!map.has(cls)) map.set(cls, []); map.get(cls).push(part); };
  src.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material) || !o.visible || o.isSkinnedMesh) return;
    const wheel = under(o, /^wheel_/), sw = under(o, /steering_wheel/);
    if (under(o, KEEP_AI)) return;
    let cls = carClass(o.material);
    if (wheel) { const p = geoIn(o, inv, false); add(far, 'trim_matte', p); if (!first.has('trim_matte')) first.set('trim_matte', o.material); return; }
    if (sw) { if (cls === null) return; const p = geoIn(o, inv, false); add(far, 'trim_matte', p); if (!first.has('trim_matte')) first.set('trim_matte', o.material); return; }
    if (cls === null) { // unique textured/emissive part (livery, sign, screen): stays as-is near, shares its own material far
      const k = 'u:' + o.material.uuid; add(far, k, geoIn(o, inv, true)); if (!first.has(k)) first.set(k, o.material); return;
    }
    const white = cls === 'paint' || cls === 'glass';
    const p = geoIn(o, inv, white); add(near, cls, p); add(far, cls, p);
    if (!first.has(cls)) first.set(cls, o.material);
    victims.push(o);
  });
  // wheels: one mesh per wheel (in the wheel node's own space so steer/spin pivots still work)
  const wheelMeshes = [];
  for (const nm of ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) {
    const w = src.getObjectByName(nm); if (!w) continue;
    w.updateMatrixWorld(true); const wi = new THREE.Matrix4().copy(w.matrixWorld).invert(); const parts = []; const vic = []; let fm = null;
    w.traverse((o) => { if (o.isMesh && !Array.isArray(o.material) && o.visible) { parts.push(geoIn(o, wi, false)); vic.push(o); fm = fm || o.material; } });
    if (parts.length < 2) continue;
    for (const o of vic) o.parent.remove(o);
    const m = new THREE.Mesh(joinParts(parts), classMat('wheel', fm)); m.castShadow = true; m.receiveShadow = true; m.name = nm + '_c'; w.add(m); wheelMeshes.push(m);
  }
  // steering wheel: one mesh
  const swo = src.getObjectByName('steering_wheel');
  if (swo) { swo.updateMatrixWorld(true); const si = new THREE.Matrix4().copy(swo.matrixWorld).invert(); const parts = [], vic = []; let fm = null;
    swo.traverse((o) => { if (o.isMesh && !Array.isArray(o.material) && o !== swo) { parts.push(geoIn(o, si, false)); vic.push(o); fm = fm || o.material; } });
    if (parts.length > 1) { for (const o of vic) o.parent.remove(o); const m = new THREE.Mesh(joinParts(parts), classMat('trim_matte', fm)); m.name = 'sw_c'; swo.add(m); } }
  for (const o of victims) if (o.parent) o.parent.remove(o);
  const mk = (map) => { const g = new THREE.Group(); for (const [cls, parts] of map) { const mesh = new THREE.Mesh(joinParts(parts), cls.startsWith('u:') ? first.get(cls) : classMat(cls, first.get(cls))); mesh.name = 'c_' + cls; mesh.castShadow = cls !== 'glass'; mesh.receiveShadow = true; if (cls === 'glass') mesh.renderOrder = 3; g.add(mesh); } return g; };
  const nearG = mk(near), farG = mk(far); farG.name = 'lod_far';
  // move remaining children of src into the near level
  const nearLevel = new THREE.Group(); nearLevel.name = 'lod_near';
  for (const ch of [...src.children]) nearLevel.add(ch);
  nearLevel.add(nearG);
  // far level: classes + kept unique emissive/textured meshes are dropped except light bars (added later per car)
  const lod = new THREE.LOD(); lod.name = 'carLOD';
  lod.addLevel(nearLevel, 0); lod.addLevel(farG, 50);
  src.add(lod);
}

function prepSource(src) {
  if (prepped.has(src)) return;
  prepped.add(src);
  mergeStatic(src);
  src.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      const n = m.name || '';
      if (/glass/.test(n) && !/mirror/.test(n)) {
        if ('transmission' in m) m.transmission = 0;
        m.transparent = true; m.opacity = 0.5; m.roughness = 0.03; m.metalness = 0.0;
        m.color = new THREE.Color(0x0b0f14); m.envMapIntensity = 2.2; m.depthWrite = false;
        if ('ior' in m) m.ior = 1.5;
        if ('specularIntensity' in m) m.specularIntensity = 1;
        o.castShadow = false; o.renderOrder = 3;
      } else if (/^paint|stripe/.test(n)) {
        if (m.isMeshPhysicalMaterial) { m.clearcoat = 1; m.clearcoatRoughness = 0.03; }
        m.roughness = Math.min(m.roughness, 0.32); m.metalness = Math.max(m.metalness, 0.45); m.envMapIntensity = 1.35;
      } else if (/chrome/.test(n)) { m.metalness = 1; m.roughness = 0.05; m.envMapIntensity = 1.5; }
      else if (/mirror_glass/.test(n)) { m.metalness = 1; m.roughness = 0.02; }
      else if (/tire/.test(n)) { m.roughness = 0.88; }
      else if (/rim/.test(n)) { m.envMapIntensity = 1.4; }
    }
  });
  if (src.userData.compact) compactCar(src);
}

export class Car {
  constructor(src, typeKey, spec, opts = {}) {
    prepSource(src);
    this.typeKey = typeKey;
    this.kind = opts.kind || 'traffic'; // player | police | traffic | loose
    this.spec = spec;
    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    this.model = src.clone(true);
    this.body.add(this.model);
    this.model.updateMatrixWorld(true);
    _box.setFromObject(this.model);
    this.halfW = (_box.max.x - _box.min.x) / 2;
    this.len = _box.max.z - _box.min.z;
    this.front = _box.max.z; this.rear = _box.min.z;
    this.height = _box.max.y;
    this.radius = this.halfW * 0.98;
    this.circleOffs = [-(this.len / 2 - this.radius) + (this.front + this.rear) / 2, (this.front + this.rear) / 2, (this.len / 2 - this.radius) + (this.front + this.rear) / 2];
    this.mass = spec.mass;

    // per-instance materials
    const clones = new Map();
    const cloneMat = (m) => { if (!clones.has(m)) clones.set(m, m.clone()); return clones.get(m); };
    this.paintMats = []; this.headMats = []; this.tailMats = [];
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      const n = o.material.name || '';
      if (/^paint/.test(n) && !/rim/.test(n)) { o.material = cloneMat(o.material); if (!this.paintMats.includes(o.material)) this.paintMats.push(o.material); }
      else if (/light_front|headlamp_lens/.test(n)) { o.material = cloneMat(o.material); if (!this.headMats.includes(o.material)) this.headMats.push(o.material); }
      else if (/light_rear|lamp_red/.test(n)) { o.material = cloneMat(o.material); if (!this.tailMats.includes(o.material)) this.tailMats.push(o.material); }
    });
    if (opts.color !== undefined) for (const m of this.paintMats) m.color.setHex(opts.color);
    for (const m of this.headMats) { m.emissive = new THREE.Color(1, 0.97, 0.9); m.emissiveIntensity = opts.headIntensity ?? 4; }
    for (const m of this.tailMats) { m.emissive = new THREE.Color(1, 0.05, 0.03); m.emissiveIntensity = opts.tailIntensity ?? 2; }
    this.tailBase = opts.tailIntensity ?? 2;

    // wheels (CP6): proper suspension hierarchy per wheel, built in the CAR BODY frame so the axes are always right whatever the
    // source model's node orientation:  knuckle (steer, rotates about body-vertical Y)  ->  hub (spins about the axle, body X)  ->  wheel mesh.
    // The pivot is the measured hub centre (bounding-box centre of the wheel), so the wheel spins dead true with no wobble.
    this.wheels = [];
    this.body.updateMatrixWorld(true);
    const bodyInv = new THREE.Matrix4().copy(this.body.matrixWorld).invert();
    for (const nm of ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) {
      const w = this.model.getObjectByName(nm);
      if (!w || !w.parent) continue;
      const par = w.parent; par.updateMatrixWorld(true);
      const wb = new THREE.Box3(); w.traverse((o) => { if (o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); wb.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(bodyInv, o.matrixWorld))); } });
      if (wb.isEmpty()) continue;
      const hubB = wb.getCenter(new THREE.Vector3()), sz = wb.getSize(new THREE.Vector3());
      // knuckle lives under the wheel's original parent (keeps LOD switching intact) but is oriented to the body frame
      const steer = new THREE.Group(), spin = new THREE.Group(); steer.name = nm + '_knuckle'; spin.name = nm + '_hub';
      const parW = new THREE.Matrix4().multiplyMatrices(bodyInv, par.matrixWorld), parInv = parW.clone().invert();
      steer.position.copy(hubB).applyMatrix4(parInv);
      const pq = new THREE.Quaternion(); parW.decompose(new THREE.Vector3(), pq, new THREE.Vector3()); steer.quaternion.copy(pq).invert();
      const ps = new THREE.Vector3(); parW.decompose(new THREE.Vector3(), new THREE.Quaternion(), ps); steer.scale.set(1 / ps.x, 1 / ps.y, 1 / ps.z);
      par.add(steer); steer.add(spin); steer.updateMatrixWorld(true);
      spin.attach(w); // keeps the wheel exactly where it was, now parented to the hub
      // CP7: brake calipers are fixed to the knuckle (they steer with the wheel but never spin with it)
      const cal = []; w.traverse((o) => { if (o !== w && /brakepad|caliper/i.test(o.name || '')) cal.push(o); }); for (const o of cal) steer.attach(o);
      // CP7: true tyre radius from the vertices (a transformed bounding box over-estimates a rotated wheel by up to ~40%,
      // which made the spin rate, the tread band and the blur disc all wrong)
      let rv = 0; { const v = new THREE.Vector3(), Mx = new THREE.Matrix4(); w.updateMatrixWorld(true); w.traverse((o) => { if (!o.isMesh || !o.geometry || /brake|caliper/i.test(o.name || '')) return; Mx.multiplyMatrices(bodyInv, o.matrixWorld); const P = o.geometry.attributes.position; const st = Math.max(1, Math.floor(P.count / 3000)); for (let i = 0; i < P.count; i += st) { v.fromBufferAttribute(P, i).applyMatrix4(Mx); const d = Math.hypot(v.y - hubB.y, v.z - hubB.z); if (d > rv) rv = d; } }); }
      const r = Math.max(0.22, rv > 0.15 ? rv : sz.y / 2), width = Math.max(0.12, Math.min(sz.x, 0.45));
      let hasTread = false; w.traverse((o) => { if (o.isMesh && /tread/i.test((o.material && o.material.name) || '')) hasTread = true; });
      if (opts.tread !== false && !hasTread) spin.add(treadBand(r, width, hubB.x > 0));
      // CP7: motion-blur disc on the outer face; fades in with wheel angular speed so the rim never wagon-wheels
      if (opts.blur !== false) { if (!this._blurMat) this._blurMat = blurMat(); const side = Math.sign(hubB.x) || 1; const d = new THREE.Mesh(blurGeo(r), this._blurMat); d.rotation.y = side * Math.PI / 2; d.position.x = side * (Math.min(sz.x, 0.5) / 2 + 0.004); d.renderOrder = 2; d.name = 'rimBlur'; d.castShadow = false; steer.add(d); }
      this.wheels.push({ steer, spin, front: nm[6] === 'F', right: nm[7] === 'R', r, lock: sz.x > 0.5 ? 0.42 : 0.54 }); // very wide supercar tyres: less lock so they stay inside the arches
    }
    const wfl = this.wheels.find((w) => w.front);
    this.wheelR = wfl ? wfl.r : 0.34;

    // steering wheel axis
    this.steeringWheel = this.model.getObjectByName('steering_wheel');
    if (this.steeringWheel) {
      const sw = this.steeringWheel;
      this.swQ0 = sw.quaternion.clone();
      const inv = new THREE.Matrix4().copy(sw.matrixWorld).invert();
      const bb = new THREE.Box3();
      sw.traverse((m) => { if (m.isMesh) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld))); } });
      const s = bb.getSize(new THREE.Vector3());
      this.swAxis = sw.userData.axis ? new THREE.Vector3(...sw.userData.axis) : s.x <= s.y && s.x <= s.z ? new THREE.Vector3(1, 0, 0) : s.y <= s.z ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
      const p = new THREE.Vector3(); sw.getWorldPosition(p); this.model.worldToLocal(p);
      this.swPos = p;
    } else this.swPos = new THREE.Vector3(0.37, 0.8, -0.2);
    const eo = this.steeringWheel && this.steeringWheel.userData.eye;
    this.eye = eo ? this.swPos.clone().add(new THREE.Vector3(...eo)) : new THREE.Vector3(this.swPos.x, this.swPos.y + 0.31, this.swPos.z - 0.24);

    // exhaust point (for nitro flames)
    const ex = this.model.getObjectByName('exhaust');
    this.exhaust = new THREE.Vector3(0.4, 0.35, this.rear + 0.05);
    if (ex) { _box.setFromObject(ex); this.exhaust.set((_box.min.x + _box.max.x) / 2, (_box.min.y + _box.max.y) / 2, _box.min.z); }

    // physics state
    this.x = 0; this.z = 0; this.h = 0; this.vx = 0; this.vz = 0; this.yawRate = 0;
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };
    this.steerS = 0; this.spin = 0; this.roll = 0; this.pitch = 0; this.vF = 0; this.vL = 0; this.prevVF = 0;
    this.health = 100; this.disabled = false; this.drifting = false; this.nitroOn = false;
    this.lastHit = 0;
  }

  // Cockpit trim: exterior shells are double-sided in the source models, so from the driver's
  // seat you'd see glossy paint on the inside of the roof/doors. Make them front-only and add a dark
  // headliner / door-card shell rendered on back faces instead (only for the car the player drives).
  fitCabin(night) {
    if (this._cabin) return;
    this._cabin = true;
    const liner = new THREE.MeshStandardMaterial({ color: night ? 0x141518 : 0x1d1b1a, roughness: 0.92, metalness: 0, side: THREE.BackSide });
    const fronts = new Map(), add = [];
    this.model.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material)) return;
      const n = o.material.name || '';
      if (!/paint|trim|carbon|panel_gap|chrome|stripe|backlight/.test(n) || /rim|wheel/.test(o.name)) return;
      if (!fronts.has(o.material)) { const m = o.material.clone(); m.side = THREE.FrontSide; fronts.set(o.material, m); const i = this.paintMats.indexOf(o.material); if (i >= 0) this.paintMats[i] = m; }
      o.material = fronts.get(o.material);
      add.push(o);
    });
    for (const o of add) { const l = new THREE.Mesh(o.geometry, liner); l.castShadow = false; l.receiveShadow = true; o.add(l); }
  }

  get speed() { return Math.hypot(this.vx, this.vz); }
  fwdX() { return Math.sin(this.h); } fwdZ() { return Math.cos(this.h); }
  place(x, z, h) { this.x = x; this.z = z; this.h = h; this.vx = this.vz = 0; this.yawRate = 0; this.sync(0); }

  step(dt) {
    const s = this.spec, inp = this.input;
    const fx = Math.sin(this.h), fz = Math.cos(this.h), lx = Math.cos(this.h), lz = -Math.sin(this.h);
    let vF = this.vx * fx + this.vz * fz, vL = this.vx * lx + this.vz * lz;
    const speed = Math.hypot(vF, vL);
    const human = this.kind === 'player' || this.kind === 'loose';
    if (!human) this.steerS = damp(this.steerS, inp.steer, Math.abs(inp.steer) < 0.01 ? 9 : 6, dt);
    else if (Math.abs(inp.steer) < 0.01) this.steerS = damp(this.steerS, 0, 3.6 + speed * 0.07, dt); // smooth self-centring (quicker at speed)
    else { // CP5: slow, forgiving ramp-in (~0.85 s to full lock), quicker when reversing direction
      const d = inp.steer - this.steerS, opp = Math.sign(d) !== Math.sign(this.steerS) && Math.abs(this.steerS) > 0.05;
      const rate = (opp ? 2.4 : 0.9 + 0.5 * Math.abs(this.steerS)) * dt;
      this.steerS += clamp(d, -rate, rate);
    }
    const boosting = inp.nitro > 0 && s.nitroBoost > 1;
    this.nitroOn = boosting;
    const boost = boosting ? s.nitroBoost : 1;
    // CP7: damage costs power and steering; off the tarmac (sand, grass, plazas) costs grip and speed
    const dm = this.damage || 0, dmg = 1 - Math.min(0.3, dm * 0.003), off = human && this.offRoad;
    const top = s.top * (s.topMul || 1) * (boosting ? 1.22 : 1) * (off ? 0.55 : 1);
    if (inp.throttle > 0) {
      if (vF < -1) vF += s.brake * inp.throttle * dt;
      else { const f = 1 - Math.pow(clamp(vF / top, 0, 1), 1.7); vF += s.accel * boost * dmg * (off ? 0.7 : 1) * inp.throttle * Math.max(0.06, f) * dt; }
    }
    if (inp.brake > 0) {
      if (vF > 0.8) vF -= s.brake * inp.brake * dt;
      else vF = Math.max(vF - s.accel * 0.5 * inp.brake * dt, -6.95); // reverse tops out at 25 km/h
    }
    if (inp.throttle === 0 && inp.brake === 0) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 1.6 * dt);
    if (off) vF -= Math.sign(vF) * Math.min(Math.abs(vF), (3 + Math.abs(vF) * 0.06) * dt);
    vF -= vF * Math.abs(vF) * 0.00018 * dt * 10;
    if (inp.handbrake) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 6 * dt);

    // lateral grip (drift)
    let grip = (inp.handbrake ? s.driftGrip : s.grip) * (off ? 0.55 : 1);
    const slip = Math.abs(vL);
    if (s.oversteer > 1) grip *= lerp(1, 0.5, clamp((slip - 2) / 7, 0, 1)); // B: drifts sustain
    const vLn = vL * Math.exp(-grip * dt);
    const lost = Math.abs(vL) - Math.abs(vLn);
    vF += Math.sign(vF || 1) * lost * 0.6;
    vL = vLn;

    // yaw
    // humans: lock falls off steeply with speed (0.62 rad parked, ~0.2 at 40 km/h, ~0.07 at 180 km/h); AI keeps the old curve
    const steerMax = human ? s.steer * 0.62 / (1 + Math.pow(speed / 10.5, 1.3)) : s.steer * 0.62 / (1 + speed * 0.05);
    const ang = this.steerS * steerMax * (1 - Math.min(0.25, dm * 0.0025));
    this.visSteer = this.steerS * (0.35 + 0.65 * steerMax / Math.max(1e-3, s.steer * 0.62)); // one quantity drives road wheels AND the cockpit wheel (always in sync)
    let targetYaw = vF * Math.tan(ang) / 2.7;
    if (inp.handbrake && speed > 6) targetYaw *= 1.35 + s.oversteer * 0.5;
    targetYaw += -vL * 0.02 * s.oversteer * Math.sign(vF); // counter-yaw from slip
    this.yawRate = damp(this.yawRate, targetYaw, inp.handbrake ? 4 : 7, dt);
    this.h += this.yawRate * dt;

    this.vx = fx * vF + lx * vL; this.vz = fz * vF + lz * vL;
    this.x += this.vx * dt; this.z += this.vz * dt;
    this.accF = (vF - this.prevVF) / dt; this.prevVF = vF;
    this.vF = vF; this.vL = vL;
    this.drifting = Math.abs(vL) > 2.6 && speed > 8;
  }

  // kinematic update (traffic)
  setKinematic(x, z, h, speed, dt = 0.016) {
    const fx = Math.sin(h), fz = Math.cos(h);
    this.x = x; this.z = z;
    if (dt > 1e-4) {
      this.yawRate = (h - this.h) / dt;
      // CP7: front wheels follow the path curvature (bicycle model: delta = atan(wheelbase * yawRate / v))
      const v = Math.max(1.5, Math.abs(speed)), delta = Math.atan(2.7 * this.yawRate / v) * Math.sign(speed || 1), lock = (this.wheels[0] && this.wheels[0].lock) || 0.54;
      this.visSteer = damp(this.visSteer || 0, clamp(delta / (lock * 1.04), -1, 1), 8, dt);
    }
    this.h = h; this.vx = fx * speed; this.vz = fz * speed; this.vF = speed; this.vL = 0;
  }

  sync(dt) {
    this.root.position.set(this.x, 0, this.z);
    this.root.rotation.y = this.h;
    if (dt > 0) {
      this.spin += this.vF * dt / this.wheelR;
      const ay = this.vF * this.yawRate;
      this.roll = damp(this.roll, clamp(ay * 0.0065, -0.075, 0.075), 6, dt);
      this.pitch = damp(this.pitch, clamp(-(this.accF || 0) * 0.0035, -0.04, 0.04), 6, dt);
      this.body.rotation.set(this.pitch, 0, this.roll, 'YXZ');
      this.body.position.y = Math.abs(this.roll) * 0.4;
    }
    if (this._blurMat) { const om = Math.abs(this.vF) / Math.max(0.2, this.wheelR); const k = clamp((om - 17) / 22, 0, 1); this._blurMat.opacity = k * k * (3 - 2 * k) * 0.93; this._blurMat.visible = k > 0.01; }
    for (const w of this.wheels) {
      w.spin.rotation.x = this.spin; // about the axle (body X) through the hub centre
      if (w.front) w.steer.rotation.y = clamp((this.visSteer ?? this.steerS) * w.lock * 1.04, -w.lock, w.lock); // knuckle about vertical Y, up to ~31 deg
    }
    if (this.steeringWheel) {
      this.wheelAngle = -(this.visSteer ?? this.steerS) * 4.7; // ~540 deg lock-to-lock, follows the damped steer input (self-centres)
      this.steeringWheel.quaternion.copy(this.swQ0).multiply(new THREE.Quaternion().setFromAxisAngle(this.swAxis, this.wheelAngle));
    }
  }

  // realistic detail for the car the player drives: pedals, wipers, indicators, reverse lights
  rigDetails() {
    if (this._rig) return; this._rig = true;
    const m = this.model;
    this.pedals = ['InteriorPedalAccel', 'InteriorPedalAccelArm', 'InteriorPedalBrake', 'InteriorPedalBrakeArm'].map((n) => m.getObjectByName(n)).filter(Boolean).map((o) => ({ o, q0: o.quaternion.clone(), brake: /Brake/.test(o.name) }));
    const wip = m.getObjectByName('BodyWindshieldWipers'), ws = m.getObjectByName('BodyWindshield');
    if (wip && ws) {
      // wipe in the plane of the glass: rotate about the windscreen's average normal
      const nrm = ws.geometry.attributes.normal, n = new THREE.Vector3();
      for (let i = 0; i < nrm.count; i += 7) n.add(new THREE.Vector3().fromBufferAttribute(nrm, i));
      n.transformDirection(ws.matrixWorld); if (n.y < 0) n.negate();
      const invP = new THREE.Matrix4().copy(wip.parent.matrixWorld).invert(); n.transformDirection(invP).normalize();
      this.wiper = { o: wip, q0: wip.quaternion.clone(), axis: n, ph: 0 };
    }
    const amber = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 1.6, 0.1), toneMapped: false });
    const white = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3, 3), toneMapped: false });
    const g = new THREE.BoxGeometry(0.1, 0.04, 0.02);
    this.signals = { L: [], R: [] };
    for (const side of [1, -1]) for (const end of [this.front - 0.12, this.rear + 0.06]) {
      const s = new THREE.Mesh(g, amber); s.position.set(side * (this.halfW - 0.2), end > 0 ? 0.62 : 0.8, end); s.visible = false; this.body.add(s);
      this.signals[side > 0 ? 'L' : 'R'].push(s);
    }
    this.reverse = [1, -1].map((side) => { const r = new THREE.Mesh(g, white); r.position.set(side * 0.38, 0.72, this.rear + 0.04); r.visible = false; this.body.add(r); return r; });
    this.revLight = new THREE.PointLight(0xffffff, 0, 7, 2); this.revLight.position.set(0, 0.7, this.rear - 0.6); this.body.add(this.revLight);
    this.indT = 0; this.indSide = 0; this.indHold = 0;
  }
  updateDetails(dt, o) {
    if (!this._rig) return;
    const inp = this.input;
    for (const p of this.pedals) { const a = (p.brake ? inp.brake : inp.throttle) * 0.32; p.o.quaternion.copy(p.q0).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a)); }
    // indicators: auto when turning at low speed (like a careful getaway driver…), hazards override
    if (Math.abs(inp.steer) > 0.3 && this.speed < 14) { this.indSide = Math.sign(inp.steer); this.indHold = 1.2; }
    this.indHold -= dt; if (this.indHold <= 0) this.indSide = 0;
    this.indT += dt; const blink = (this.indT * 1.5) % 1 < 0.5;
    const L = blink && (o.hazards || this.indSide > 0), R = blink && (o.hazards || this.indSide < 0);
    this.signals.L.forEach((s) => (s.visible = L)); this.signals.R.forEach((s) => (s.visible = R));
    this.indicator = { L, R };
    const rev = this.vF < -0.3; this.reverse.forEach((r) => (r.visible = rev)); this.revLight.intensity = rev ? 2.5 : 0;
    if (this.wiper) {
      const W = this.wiper;
      if (o.wipers || W.ph % (Math.PI * 2) > 0.05) { W.ph += dt * (Math.PI * 2) / 1.3; if (!o.wipers && W.ph % (Math.PI * 2) < 0.2) W.ph = 0; }
      const ang = (0.5 - 0.5 * Math.cos(W.ph)) * 1.55 * (o.wiperDir || 1);
      W.o.quaternion.copy(W.q0).premultiply(new THREE.Quaternion().setFromAxisAngle(W.axis, ang));
    }
  }


  // ---- damage (CP4): dents around the impact point, cracked glass, dead headlamps, smoke when wrecked ----
  damageAt(wx, wz, imp) {
    if (imp < 3.5) return;
    const now = performance.now(); if (now - (this._lastDent || 0) < 180) return; this._lastDent = now;
    this.damage = Math.min(100, (this.damage || 0) + imp * 0.9);
    if (this.kind === 'player' || this.kind === 'loose') this.spec.topMul = 1 - Math.min(0.18, this.damage * 0.0018);
    this.root.updateMatrixWorld(true);
    const bodyInv = new THREE.Matrix4().copy(this.body.matrixWorld).invert();
    const lp = new THREE.Vector3(wx, 0, wz).applyMatrix4(bodyInv);
    const cz = (this.front + this.rear) / 2;
    lp.x = clamp(lp.x, -this.halfW, this.halfW); lp.z = clamp(lp.z, this.rear, this.front); lp.y = 0.62;
    const inward = new THREE.Vector3(-lp.x, 0, cz - lp.z).normalize();
    const R = 0.42 + Math.min(imp, 30) * 0.03, depth = Math.min(0.17, 0.02 + imp * 0.007);
    const M = new THREE.Matrix4(), Mi = new THREE.Matrix4(), sph = new THREE.Sphere();
    this.model.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.position) return;
      for (let q = o; q && q !== this.model; q = q.parent) if (/^wheel_|lod_far|steering_wheel|light_bar/.test(q.name || '')) return;
      M.multiplyMatrices(bodyInv, o.matrixWorld);
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      sph.copy(o.geometry.boundingSphere).applyMatrix4(M); if (sph.center.distanceTo(lp) > sph.radius + R) return;
      if (!o.userData.ownGeo) { const pa = o.geometry.attributes.position; o.geometry = (pa.array instanceof Float32Array && !pa.normalized && !pa.isInterleavedBufferAttribute) ? o.geometry.clone() : toFloatGeo(o.geometry); o.userData.ownGeo = true; }
      Mi.copy(M).invert();
      // work in mesh-local space: transform the impact point/direction once, not every vertex
      const sc = new THREE.Vector3().setFromMatrixScale(Mi); const sl = (sc.x + sc.y + sc.z) / 3;
      const c = lp.clone().applyMatrix4(Mi), dirL = inward.clone().transformDirection(Mi).multiplyScalar(depth * sl);
      const down = new THREE.Vector3(0, -1, 0).transformDirection(Mi).multiplyScalar(depth * 0.25 * sl);
      const RL = R * sl, RL2 = RL * RL, A = o.geometry.attributes.position.array; let hit = false, lo = 1e9, hi = -1;
      for (let i = 0, n = A.length; i < n; i += 3) {
        const dx = A[i] - c.x, dy = A[i + 1] - c.y, dz = A[i + 2] - c.z; const d2 = dx * dx + dy * dy * 0.64 + dz * dz;
        if (d2 >= RL2) continue;
        const f = 1 - Math.sqrt(d2) / RL, w = f * f * (0.75 + 0.25 * Math.sin(A[i] * 37 + A[i + 1] * 23 + A[i + 2] * 41));
        A[i] += dirL.x * w + down.x * w; A[i + 1] += dirL.y * w + down.y * w; A[i + 2] += dirL.z * w + down.z * w;
        hit = true; if (i < lo) lo = i; hi = i;
      }
      const pos = o.geometry.attributes.position;
      if (hit) { pos.clearUpdateRanges(); pos.addUpdateRange(lo, hi - lo + 3); pos.needsUpdate = true; }
    });
    // headlamps die on hard frontal hits, tail lamps on rear hits
    if (imp > 9 && lp.z > this.front - 0.7) for (const m of this.headMats) m.emissiveIntensity *= 0.35;
    if (imp > 9 && lp.z < this.rear + 0.7) { this.tailBase *= 0.5; this.setBrakeLights(false); }
    if (this.damage > 30 && !this._cracked) this.crackGlass();
  }
  crackGlass() {
    this._cracked = true;
    const tex = crackTexture(); const done = new Map();
    this.model.traverse((o) => {
      if (!o.isMesh || Array.isArray(o.material)) return;
      const m = o.material; if (!(m.transparent && m.depthWrite === false) && !/glass/.test(m.name || '')) return;
      if (/mirror/.test(m.name || '')) return;
      if (!done.has(m)) { const c = m.clone(); c.map = tex; c.color = new THREE.Color(0.55, 0.58, 0.62); c.opacity = Math.max(m.opacity, 0.62); c.roughness = 0.25; c.needsUpdate = true; done.set(m, c); }
      o.material = done.get(m);
      if (!o.geometry.attributes.uv) { // planar UVs so the crack map has something to follow
        const g = o.userData.ownGeo ? o.geometry : (o.geometry = o.geometry.clone(), o.userData.ownGeo = true, o.geometry);
        const p = g.attributes.position, uv = new Float32Array(p.count * 2);
        for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) * 0.6 + p.getZ(i) * 0.6; uv[i * 2 + 1] = p.getY(i) * 0.8; }
        g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      }
    });
  }

  setBrakeLights(on) {
    const k = on ? this.tailBase * 3.2 : this.tailBase;
    for (const m of this.tailMats) m.emissiveIntensity = k;
  }
}

let _crack = null;
function crackTexture() {
  if (_crack) return _crack;
  const c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d');
  x.fillStyle = '#969696'; x.fillRect(0, 0, 512, 512); // grey base (tint) + white crack lines
  let seed = 7; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 3; k++) {
    const cx = 80 + r() * 350, cy = 80 + r() * 350;
    x.strokeStyle = 'rgba(255,255,255,0.9)'; x.lineWidth = 1.2;
    for (let i = 0; i < 16; i++) { // radial cracks
      let a = (i / 16) * Math.PI * 2 + r() * 0.3, px = cx, py = cy; x.beginPath(); x.moveTo(px, py);
      const L = 60 + r() * 200; for (let t = 0; t < L; t += 12) { a += (r() - 0.5) * 0.35; px += Math.cos(a) * 12; py += Math.sin(a) * 12; x.lineTo(px, py); } x.stroke();
    }
    for (let ring = 1; ring < 5; ring++) { x.beginPath(); const rr = ring * (14 + r() * 10); for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI * 2; const q = rr * (0.85 + r() * 0.3); i ? x.lineTo(cx + Math.cos(a) * q, cy + Math.sin(a) * q) : x.moveTo(cx + Math.cos(a) * q, cy + Math.sin(a) * q); } x.globalAlpha = 0.6; x.stroke(); x.globalAlpha = 1; }
    const gr = x.createRadialGradient(cx, cy, 0, cx, cy, 30); gr.addColorStop(0, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = gr; x.fillRect(cx - 30, cy - 30, 60, 60);
  }
  _crack = new THREE.CanvasTexture(c); _crack.colorSpace = THREE.SRGBColorSpace; _crack.wrapS = _crack.wrapT = THREE.RepeatWrapping;
  return _crack;
}

// Police light bar strobe meshes
export function addLightBar(car) {
  const lens = car.model.getObjectByName('light_bar_lens') || car.model.getObjectByName('light_bar');
  let cx = 0, cy = car.height + 0.05, cz = 0, w = 1.2, h = 0.12, d = 0.3;
  if (lens) {
    const b = new THREE.Box3().setFromObject(lens);
    const inv = new THREE.Matrix4().copy(car.model.matrixWorld).invert(); b.applyMatrix4(inv);
    cx = (b.min.x + b.max.x) / 2; cy = (b.min.y + b.max.y) / 2; cz = (b.min.z + b.max.z) / 2;
    w = b.max.x - b.min.x; h = b.max.y - b.min.y; d = b.max.z - b.min.z;
  }
  const geo = new THREE.BoxGeometry(w * 0.48, h * 1.05, d * 1.04);
  const red = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(8, 0.15, 0.2) }));
  const blue = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.15, 0.4, 9) }));
  red.position.set(cx + w * 0.25, cy, cz); blue.position.set(cx - w * 0.25, cy, cz);
  car.model.add(red, blue);
  car.strobe = { red, blue, redC: red.material.color.clone(), blueC: blue.material.color.clone(), top: new THREE.Vector3(cx, cy, cz) };
}

// CP6: a thin tread band on every tyre (shared geometry/texture) so the wheel's rotation reads clearly at any distance
let _treadMat = null; const _treadGeo = new Map();
function treadBand(r, width, outer) {
  if (!_treadMat) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d'); // u = around the tyre, v = across the tread
    x.fillStyle = '#1d1d20'; x.fillRect(0, 0, 256, 64);
    x.fillStyle = '#050506'; x.fillRect(0, 29, 256, 6); x.fillRect(0, 12, 256, 2); x.fillRect(0, 50, 256, 2);
    for (let i = 0; i < 32; i++) { const u = i * 8; x.fillRect(u, 0, 3, 27); x.fillRect(u + 4, 37, 3, 27); }
    x.fillStyle = '#34343a'; for (let i = 0; i < 32; i += 4) x.fillRect(i * 8 + 1, 18, 1, 6);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    _treadMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.92, metalness: 0, color: 0xffffff });
  }
  const k = r.toFixed(3) + '/' + width.toFixed(3);
  if (!_treadGeo.has(k)) { const g = new THREE.CylinderGeometry(r * 1.004, r * 1.004, width * 0.82, 40, 1, true); g.rotateZ(Math.PI / 2); _treadGeo.set(k, g); }
  const m = new THREE.Mesh(_treadGeo.get(k), _treadMat); m.name = 'tread'; m.castShadow = false; m.receiveShadow = true; return m;
}

// CP7: radial motion-blur disc (what a spinning alloy looks like on camera: smeared silver rim band, dark tyre ring)
let _blurTex = null; const _blurGeos = new Map();
function blurGeo(r) { const k = r.toFixed(3); if (!_blurGeos.has(k)) _blurGeos.set(k, new THREE.CircleGeometry(r * 0.985, 40)); return _blurGeos.get(k); }
function blurMat() {
  if (!_blurTex) {
    const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'), R = 128;
    const g = x.createRadialGradient(R, R, 0, R, R, R);
    g.addColorStop(0, '#2a2b2e'); g.addColorStop(0.16, '#3a3b3f'); g.addColorStop(0.2, '#8d9096'); g.addColorStop(0.45, '#a7aab0'); g.addColorStop(0.62, '#7c7f85');
    g.addColorStop(0.68, '#c9ccd2'); g.addColorStop(0.71, '#2a2a2d'); g.addColorStop(0.74, '#161618'); g.addColorStop(0.92, '#1d1d20'); g.addColorStop(1, '#101012');
    x.fillStyle = g; x.beginPath(); x.arc(R, R, R, 0, Math.PI * 2); x.fill();
    x.globalAlpha = 0.18; for (let i = 0; i < 26; i++) { const rr = R * (0.2 + 0.5 * i / 26); x.strokeStyle = i % 2 ? '#e8ebf0' : '#55585e'; x.lineWidth = 1 + (i % 3); x.beginPath(); x.arc(R, R, rr, 0, Math.PI * 2); x.stroke(); }
    x.globalAlpha = 0.12; x.strokeStyle = '#6a6a70'; x.lineWidth = 3; x.beginPath(); x.arc(R, R, R * 0.83, 0, Math.PI * 2); x.stroke();
    _blurTex = new THREE.CanvasTexture(c); _blurTex.colorSpace = THREE.SRGBColorSpace;
  }
  const bm = new THREE.MeshStandardMaterial({ name: 'mirror_rimblur', map: _blurTex, transparent: true, opacity: 0, depthWrite: false, roughness: 0.38, metalness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); return bm;
}
