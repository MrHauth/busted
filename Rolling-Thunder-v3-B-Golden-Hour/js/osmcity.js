// Busted! v3: real-world district built from OpenStreetMap data
// (© OpenStreetMap contributors, ODbL). Same interface as the old grid City.
import * as THREE from 'three';
import { City, injectWet, newArr, quadT, quadUV, box, toGeo, mkCanvas } from './city.js?v=cp7';
import { MOD_W, FLOOR_H, FAC_COLS, FAC_ROWS, SHOP_W, SHOP_H, JP_SIGN_COLS, JP_SIGN_ROWS, AE_SIGN_COLS, AE_SIGN_ROWS, instanceModel } from './assets.js?v=cp7';
import { mulberry32, clamp } from './util.js?v=cp7';

const EMPTY = [];
const ROAD_Y = 0.03, MARK_Y = 0.052, CURB_H = 0.16; // CP6: road slab sits 15 cm above the ground plane, markings 2 cm above the asphalt: pure geometry separation, no polygonOffset

// ---------------------------------------------------------------- geometry helpers
export function pointInPoly(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
// circle vs polygon: returns {nx, nz, pen, qx, qz} or null
export function circlePoly(px, pz, r, p) {
  let best = 1e9, qx = 0, qz = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-9;
    const t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1);
    const cx = ax + dx * t, cz = az + dz * t, d2 = (px - cx) ** 2 + (pz - cz) ** 2;
    if (d2 < best) { best = d2; qx = cx; qz = cz; }
  }
  const inside = pointInPoly(px, pz, p), d = Math.sqrt(best);
  if (!inside && d >= r) return null;
  let nx = px - qx, nz = pz - qz; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
  if (inside) return { nx: -nx, nz: -nz, pen: d + r, qx, qz };
  return { nx, nz, pen: r - d, qx, qz };
}
// segment vs polygon: smallest t in [0,1] of crossing, or -1
export function segPoly(x0, z0, x1, z1, p) {
  let tMin = 2;
  const rx = x1 - x0, rz = z1 - z0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const ax = p[j], az = p[j + 1], sx = p[i] - ax, sz = p[i + 1] - az;
    const den = rx * sz - rz * sx; if (Math.abs(den) < 1e-9) continue;
    const t = ((ax - x0) * sz - (az - z0) * sx) / den, u = ((ax - x0) * rz - (az - z0) * rx) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && t < tMin) tMin = t;
  }
  return tMin <= 1 ? tMin : -1;
}
function polyline(pts) { const cum = [0]; for (let i = 2; i < pts.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1])); return cum; }
function sampleAt(pts, cum, s) {
  const L = cum[cum.length - 1]; s = clamp(s, 0, L);
  let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
  const k = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
  const ax = pts[i * 2 - 2], az = pts[i * 2 - 1], bx = pts[i * 2], bz = pts[i * 2 + 1];
  const tx = bx - ax, tz = bz - az, tl = Math.hypot(tx, tz) || 1;
  return { x: ax + (bx - ax) * k, z: az + (bz - az) * k, tx: tx / tl, tz: tz / tl };
}

export class OsmCity {
  constructor(scene, assets, build, quality, data) {
    this.scene = scene; this.assets = assets; this.build = build; this.quality = quality; this.data = data;
    this.rng = mulberry32(20261112);
    this.colliders = []; this.poles = []; this.lampHeads = []; this.blinkers = [];
    this.driveLeft = data.drive === 'left';
    this.bounds = data.bounds;
    this.groundGroup = new THREE.Group(); this.root = new THREE.Group();
    scene.add(this.root); this.root.add(this.groundGroup);
    this.reflUniforms = { tRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflOn: { value: 0 }, uWet: { value: build.wet }, uRainT: { value: 0 }, uPuddle: { value: build.puddles }, uReflStrength: { value: build.night ? 0.75 : 0.4 } };
    City.prototype.makeMaterials.call(this);
    this.buildGraph();
    this.buildGround();
    this.buildRoads();
    this.buildBuildings();
    City.prototype.finalizeBuildings.call(this);
    if (this.geo.awning) { const m = new THREE.Mesh(toGeo(this.geo.awning), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide })); m.castShadow = true; m.receiveShadow = true; this.root.add(m); }
    if (this.geo.landmark) {
      const m = this.facadeMats[0].clone(); m.color = new THREE.Color(0xdfe6ee); m.metalness = 0.75; m.roughness = 0.18; m.envMapIntensity = 1.6; m.emissiveIntensity *= 0.5;
      const mesh = new THREE.Mesh(toGeo(this.geo.landmark), m); mesh.castShadow = true; mesh.receiveShadow = true; this.root.add(mesh);
    }
    this.buildLandmarks();
    this.buildSkyline();
    this.buildRail();
    this.buildStreetFurniture();
    this.buildSigns();
    if (this.scramble) { const s0 = this.scramble; for (let k = 0; k < 8; k++) { const a = k / 8 * Math.PI * 2; this.lampHeads.push(new THREE.Vector3(s0.x + Math.cos(a) * 26, 7, s0.z + Math.sin(a) * 26)); } }
    this.lampHeads.forEach((h, i) => { h.pi = i; }); this.poolN = this.lampHeads.length;
    City.prototype.buildLightPools.call(this);
    this.poolMesh = this.groundGroup.children[this.groundGroup.children.length - 1];
    this.buildSpill();
    if (this.geo.trim.pos.length) { const m = new THREE.Mesh(toGeo(this.geo.trim), this.trimMat); m.castShadow = true; m.receiveShadow = true; this.root.add(m); this.geo.trim = newArr(); }
    this.buildHaze();
    City.prototype.buildGrid.call(this);
    this.placeObjectives();
  }

  // ------------------------------------------------------------- road graph
  buildGraph() {
    const d = this.data;
    this.nodes = d.nodes.map(([x, z], i) => ({ i, x, z, e: [], r: 4 }));
    this.edges = d.edges.map((e, k) => {
      const cum = polyline(e.p); const E = { k, a: e.a, b: e.b, pts: e.p, cum, len: cum[cum.length - 1], w: e.w, lf: e.lf, lb: e.lb, t: e.t, name: e.n, main: !!e.m };
      E.laneW = E.w / Math.max(1, E.lf + E.lb);
      this.nodes[e.a].e.push(k); this.nodes[e.b].e.push(k);
      return E;
    });
    for (const n of this.nodes) { let r = 0; for (const k of n.e) r = Math.max(r, this.edges[k].w / 2); n.r = n.e.length > 2 ? r + 1.5 : (n.e.length === 2 ? r * 0.6 : 0); }
    // signalised junctions
    for (const [x, z] of d.signals) { let best = null, bd = 30; for (const n of this.nodes) { if (n.e.length < 3) continue; const dd = Math.hypot(n.x - x, n.z - z); if (dd < bd) { bd = dd; best = n; } } if (best) { best.signal = true; best.sigOff = (best.i * 7.3) % 24; } }
    this.mainEdges = this.edges.filter((e) => e.main && e.len > 12);
    this.segGrid = new Map();
    for (const e of this.edges) for (let i = 0; i < e.pts.length - 2; i += 2) {
      const sg = [e.pts[i], e.pts[i + 1], e.pts[i + 2], e.pts[i + 3], e.w / 2, e];
      const x0 = Math.floor((Math.min(sg[0], sg[2]) - 12) / 24), x1 = Math.floor((Math.max(sg[0], sg[2]) + 12) / 24), z0 = Math.floor((Math.min(sg[1], sg[3]) - 12) / 24), z1 = Math.floor((Math.max(sg[1], sg[3]) + 12) / 24);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) { const k = gx + ',' + gz; let a = this.segGrid.get(k); if (!a) this.segGrid.set(k, a = []); a.push(sg); }
    }
    // signal phase groups: approaches roughly parallel to the first approach share a phase
    for (const n of this.nodes) {
      if (!n.signal) continue;
      n.grp = new Map(); let ref = null;
      for (const k of n.e) {
        const e = this.edges[k], atA = e.a === n.i, P = e.pts;
        const dx = atA ? P[2] - P[0] : P[P.length - 4] - P[P.length - 2], dz = atA ? P[3] - P[1] : P[P.length - 3] - P[P.length - 1];
        const ang = Math.atan2(dz, dx);
        if (ref === null) ref = ang;
        const d = Math.abs(((ang - ref) % Math.PI + Math.PI * 1.5) % Math.PI - Math.PI / 2);
        n.grp.set(k, d > Math.PI / 4 ? 0 : 1);
      }
    }
    this.time = 0;
    if (this.driveLeft) { let best = null, bd = 60; for (const n of this.nodes) if (n.signal) { const d = Math.hypot(n.x, n.z); if (d < bd) { bd = d; best = n; } } if (best) { best.scramble = true; this.scramble = best; } }
  }
  // lane centre position on edge e travelling dir (+1: a->b, -1: b->a), lane index (0 = kerb-side), distance s from start of travel
  lanePoint(e, dir, lane, s) {
    const sd = dir > 0 ? s : e.len - s;
    const p = sampleAt(e.pts, e.cum, sd);
    let tx = p.tx * dir, tz = p.tz * dir;
    const nLanes = dir > 0 ? e.lf : e.lb, oneway = e.lb === 0;
    // offset from centre-line to the travel side (right for RHT, left for LHT)
    const side = this.driveLeft ? -1 : 1; // right-hand normal of (tx,tz) in x/z is (-tz, tx)
    let off;
    if (oneway) off = (e.w / 2 - (lane + 0.5) * e.laneW) * side; else off = (Math.max(0.3, (nLanes - 1 - lane) * e.laneW) + e.laneW / 2) * side - (nLanes - 1 - lane) * e.laneW * side * 0 ;
    if (!oneway) off = ((lane + 0.5) * e.laneW + 0.3) * side;
    if (oneway) off = (e.w / 2 - (lane + 0.5) * e.laneW) * side;
    const nx = -tz, nz = tx; // right-hand normal
    return { x: p.x + nx * off, z: p.z + nz * off, h: Math.atan2(tx, tz), tx, tz };
  }
  // edges you may leave node n on (respecting one-ways); returns [{e, dir}]
  exits(n, fromEdge) {
    const out = [];
    for (const k of this.nodes[n].e) {
      const e = this.edges[k];
      if (e.a === n && e.lf > 0) out.push({ e, dir: 1 });
      else if (e.b === n && e.lb > 0) out.push({ e, dir: -1 });
      if (e.a === n && e.b === n) out.push({ e, dir: -1 });
    }
    const f = out.filter((o) => o.e !== fromEdge);
    if (f.length) return f;
    if (out.length) return out;
    // one-way dead end: allow turning back
    for (const k of this.nodes[n].e) { const e = this.edges[k]; out.push({ e, dir: e.a === n ? 1 : -1 }); }
    return out;
  }
  // traffic light state for a vehicle approaching node n along edge e
  signalFor(n, e, dir) {
    const N = this.nodes[n]; if (!N.signal) return null;
    const cyc = N.scramble ? 34 : 26, t = (this.time + N.sigOff) % cyc, g = N.grp.get(e.k) || 0;
    if (t >= 26) return 'red'; // Shibuya scramble: all vehicles stop, pedestrians cross every way
    const p = g === 0 ? t : (t + 13) % 26;
    return p < 11 ? 'green' : p < 13 ? 'amber' : 'red';
  }
  nearestEdge(x, z, mainOnly = true) {
    let best = null, bd = 1e9;
    for (const e of mainOnly ? this.mainEdges : this.edges) {
      for (let i = 0; i < e.pts.length - 2; i += 2) {
        const ax = e.pts[i], az = e.pts[i + 1], dx = e.pts[i + 2] - ax, dz = e.pts[i + 3] - az, L2 = dx * dx + dz * dz || 1;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1), cx = ax + dx * t, cz = az + dz * t, d = Math.hypot(x - cx, z - cz);
        if (d < bd) { bd = d; best = { e, s: e.cum[i / 2] + t * Math.sqrt(L2), d, x: cx, z: cz }; }
      }
    }
    return best;
  }
  nearestNode(x, z) { let best = null, bd = 1e9; for (const n of this.nodes) { if (!n.e.length || !this.edges[n.e[0]].main) continue; const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = n; } } return best; }
  // A* over the graph (ignores one-way for police: they drive wherever they like)
  path(from, to) {
    if (from === to) return [from];
    const N = this.nodes, open = new Map([[from, 0]]), g = new Map([[from, 0]]), came = new Map();
    const hfn = (i) => Math.hypot(N[i].x - N[to].x, N[i].z - N[to].z);
    const f = new Map([[from, hfn(from)]]); let it = 0;
    while (open.size && it++ < 4000) {
      let cur = -1, bf = 1e18; for (const [k] of open) { const v = f.get(k); if (v < bf) { bf = v; cur = k; } }
      if (cur === to) { const p = [cur]; while (came.has(cur)) { cur = came.get(cur); p.unshift(cur); } return p; }
      open.delete(cur);
      for (const k of N[cur].e) {
        const e = this.edges[k], nb = e.a === cur ? e.b : e.a, ng = g.get(cur) + e.len;
        if (ng < (g.get(nb) ?? 1e18)) { came.set(nb, cur); g.set(nb, ng); f.set(nb, ng + hfn(nb)); open.set(nb, 1); }
      }
    }
    return null;
  }
  edgeBetween(a, b) { for (const k of this.nodes[a].e) { const e = this.edges[k]; if ((e.a === a && e.b === b) || (e.b === a && e.a === b)) return e; } return null; }
  // police navigation: next waypoint towards the target
  navTarget(car, tgt, cache) {
    const now = performance.now();
    if (!cache.t || now - cache.t > 900) {
      cache.t = now;
      const a = this.nearestNode(car.x, car.z), b = this.nearestNode(tgt.x, tgt.z);
      const p = a && b ? this.path(a.i, b.i) : null;
      cache.pts = [];
      if (p) for (let i = 0; i < p.length; i++) {
        if (i > 0) { const e = this.edgeBetween(p[i - 1], p[i]); if (e) { const fw = e.a === p[i - 1]; for (let j = 2; j < e.pts.length - 2; j += 2) { const jj = fw ? j : e.pts.length - 2 - j; cache.pts.push([e.pts[jj], e.pts[jj + 1]]); } } }
        cache.pts.push([this.nodes[p[i]].x, this.nodes[p[i]].z]);
      }
      cache.pts.push([tgt.x, tgt.z]);
    }
    const P = cache.pts; if (!P || !P.length) return [tgt.x, tgt.z];
    while (P.length > 1 && Math.hypot(P[0][0] - car.x, P[0][1] - car.z) < 11) P.shift();
    return P[0];
  }

  // ------------------------------------------------------------- ground / roads
  buildGround() {
    const [x0, z0, x1, z1] = this.bounds, m = 400;
    const g = new THREE.PlaneGeometry(x1 - x0 + m * 2, z1 - z0 + m * 2).rotateX(-Math.PI / 2);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (x1 - x0 + 2 * m) / 3.2, uv.getY(i) * (z1 - z0 + 2 * m) / 3.2);
    const ground = new THREE.Mesh(g, this.driveLeft ? this.alleyMat() : this.sandMat()); ground.position.set((x0 + x1) / 2, -0.12, (z0 + z1) / 2); ground.receiveShadow = true; /* ground sunk 12 cm: never wins the depth test against roads, even on low-precision mobile depth */ this.groundGroup.add(ground);
    // parks / water / plazas
    const lt = this.lawnTex(); const park = new THREE.MeshStandardMaterial({ map: lt, roughness: 1 });
    const water = new THREE.MeshPhysicalMaterial({ color: this.build.night ? 0x050a12 : 0x16384a, roughness: 0.05, metalness: 0.1, envMapIntensity: 1.4, clearcoat: 1 });
    const geos = { park: [], water: [], plaza: [], rail: [] };
    for (const a of this.data.areas) {
      const shape = []; for (let i = 0; i < a.p.length; i += 2) shape.push(new THREE.Vector2(a.p[i], a.p[i + 1]));
      const tris = THREE.ShapeUtils.triangulateShape(shape, []);
      const y = a.k === 'water' ? 0.012 : 0.018, pos = [];
      for (const t of tris) for (const idx of [t[0], t[2], t[1]]) pos.push(shape[idx].x, y, shape[idx].y);
      (geos[a.k] || geos.plaza).push(pos);
      if (a.k === 'water') { const p = [...a.p]; this.colliders.push({ poly: p, ...bbox(p), h: 0.5, water: true }); }
    }
    const mk = (list, mat) => { if (!list.length) return; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(list.flat(), 3)); g.computeVertexNormals(); const uvs = []; const p = g.attributes.position; for (let i = 0; i < p.count; i++) uvs.push(p.getX(i) / 4, p.getZ(i) / 4); g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); const m = new THREE.Mesh(g, mat); m.receiveShadow = true; this.groundGroup.add(m); };
    mk(geos.park, park); mk(geos.water, water); mk(geos.plaza, this.sidewalkMat);
  }
  alleyMat() { // Tokyo back-street asphalt between blocks (darker, patched)
    const m = this.roadMat.clone(); m.color = new THREE.Color(this.build.night ? 0x4a4a50 : 0x7a7670); m.onBeforeCompile = this.roadMat.onBeforeCompile; m.customProgramCacheKey = this.roadMat.customProgramCacheKey; return m;
  }
  lawnTex(size = 512, stripes = true) { // CP7: irrigated, mown lawn (Dubai landscaping, Tokyo parks)
    const [c, x] = mkCanvas(size, size), r = this.rng, night = this.build.night;
    x.fillStyle = night ? '#1f2c1d' : '#587231'; x.fillRect(0, 0, size, size);
    if (stripes) for (let k = 0; k < 4; k++) { x.fillStyle = k % 2 ? 'rgba(255,255,210,0.035)' : 'rgba(0,30,0,0.04)'; x.fillRect(0, k * size / 4, size, size / 4); }
    for (let i = 0; i < size * 30; i++) { const g = 90 + r() * 80 | 0; x.fillStyle = `rgba(${g * 0.55 | 0},${g},${g * 0.32 | 0},${0.18 + r() * 0.3})`; x.fillRect(r() * size, r() * size, 1, 1 + r() * 3); }
    for (let i = 0; i < 40; i++) { x.fillStyle = `rgba(${60 + r() * 40},${70 + r() * 30},30,0.08)`; x.beginPath(); x.ellipse(r() * size, r() * size, 10 + r() * 30, 8 + r() * 20, r() * 3, 0, 6.28); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  }
  sandMat() { // CP7 Dubai: landscaped plots, not desert. Irrigated lawn with irregular shrub beds and one limestone path per 40 m module
    const S = 1024, [c, x] = mkCanvas(S, S), r = this.rng, px = S / 40; // 1 m = 25.6 px
    const lawn = this.lawnTex(256, false).image; x.fillStyle = x.createPattern(lawn, 'repeat'); x.fillRect(0, 0, S, S);
    for (let i = 0; i < 26; i++) { x.fillStyle = `rgba(${r() < 0.5 ? '40,60,20' : '120,130,60'},0.10)`; x.beginPath(); x.ellipse(r() * S, r() * S, 40 + r() * 120, 30 + r() * 90, r() * 3, 0, 6.28); x.fill(); } // irrigation patchiness
    const pave = (x0, y0, w, h) => { x.fillStyle = '#d3c4a6'; x.fillRect(x0, y0, w, h); x.strokeStyle = 'rgba(90,75,55,0.3)'; x.lineWidth = 1;
      for (let yy = y0; yy < y0 + h; yy += px * 0.6) { x.beginPath(); x.moveTo(x0, yy); x.lineTo(x0 + w, yy); x.stroke(); }
      for (let xx = x0; xx < x0 + w; xx += px * 0.6) { x.beginPath(); x.moveTo(xx, y0); x.lineTo(xx, y0 + h); x.stroke(); } };
    pave(0, px * 17, S, px * 1.8);
    // shrub / ground-cover beds: organic blobs of dark foliage with a few bougainvillea flowers
    for (let k = 0; k < 7; k++) { const cx = r() * S, cy = (r() < 0.5 ? px * 4 + r() * px * 10 : px * 22 + r() * px * 14), rr = px * (1.5 + r() * 2.5);
      x.fillStyle = '#4a3a28'; x.beginPath(); x.ellipse(cx, cy, rr * 1.6, rr, r() * 3, 0, 6.28); x.fill();
      for (let i = 0; i < 70; i++) { const a = r() * 6.28, d = Math.sqrt(r()) * rr * 0.9; x.fillStyle = r() < 0.12 ? `hsl(${320 + r() * 25},65%,${50 + r() * 12}%)` : `hsl(${90 + r() * 35},40%,${16 + r() * 14}%)`; x.beginPath(); x.arc(cx + Math.cos(a) * d * 1.6, cy + Math.sin(a) * d, 4 + r() * 6, 0, 6.28); x.fill(); } }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.repeat.set(3.2 / 40, 3.2 / 40);
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.95, color: 0xe8ead8 });
  }
  buildRoads() {
    const R = [], C = newArr(), W = newArr(), Y = newArr(), SW = newArr();
    const side = this.driveLeft ? -1 : 1, dubai = !this.driveLeft;
    const nodeR = (i) => this.nodes[i].r;
    for (const e of this.edges) {
      const P = e.pts, n = P.length / 2;
      // offset vertices with mitred normals
      const L = [], Rr = [];
      for (let i = 0; i < n; i++) {
        let tx = 0, tz = 0;
        if (i > 0) { const dx = P[i * 2] - P[i * 2 - 2], dz = P[i * 2 + 1] - P[i * 2 - 1], l = Math.hypot(dx, dz) || 1; tx += dx / l; tz += dz / l; }
        if (i < n - 1) { const dx = P[i * 2 + 2] - P[i * 2], dz = P[i * 2 + 3] - P[i * 2 + 1], l = Math.hypot(dx, dz) || 1; tx += dx / l; tz += dz / l; }
        const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
        const hw = e.w / 2; L.push([P[i * 2] + tz * hw, P[i * 2 + 1] - tx * hw]); Rr.push([P[i * 2] - tz * hw, P[i * 2 + 1] + tx * hw]);
      }
      for (let i = 0; i < n - 1; i++) R.push(L[i][0], ROAD_Y, L[i][1], Rr[i][0], ROAD_Y, Rr[i][1], Rr[i + 1][0], ROAD_Y, Rr[i + 1][1], L[i][0], ROAD_Y, L[i][1], Rr[i + 1][0], ROAD_Y, Rr[i + 1][1], L[i + 1][0], ROAD_Y, L[i + 1][1]);
      // markings (trimmed at junctions)
      const s0 = nodeR(e.a) + 1.5, s1 = e.len - nodeR(e.b) - 1.5;
      if (s1 - s0 < 3) continue;
      const line = (arr, off, dash, wdt) => {
        const step = dash ? 6 : 3; let s = s0;
        while (s < s1 - 0.5) {
          const sEnd = Math.min(s1, s + (dash ? 3 : step));
          const a = sampleAt(P, e.cum, s), b = sampleAt(P, e.cum, sEnd);
          const nxa = -a.tz, nza = a.tx, nxb = -b.tz, nzb = b.tx; // left normal? (-tz, tx) is right-hand in x/z with z south
          const ax = a.x + nxa * off, az = a.z + nza * off, bx = b.x + nxb * off, bz = b.z + nzb * off;
          const hx = -a.tz * wdt / 2, hz = a.tx * wdt / 2, hx2 = -b.tz * wdt / 2, hz2 = b.tx * wdt / 2;
          quadT(arr, [ax - hx, MARK_Y, az - hz], [ax + hx, MARK_Y, az + hz], [bx + hx2, MARK_Y, bz + hz2], [bx - hx2, MARK_Y, bz - hz2], [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]);
          s += dash ? step : step;
        }
      };
      const hw = e.w / 2 - 0.35;
      if (e.lb === 0) {
        // one-way carriageway: UAE: yellow on the median side, white on the kerb side; Japan: white both
        const medianSide = -side; // median is opposite the travel kerb side
        line(dubai ? Y : W, hw * medianSide, false, 0.21); line(W, -hw * medianSide, false, 0.21);
        for (let k = 1; k < e.lf; k++) line(W, (e.w / 2 - k * e.laneW) * side, true, 0.17);
      } else {
        // two-way: Japan centre line yellow (major) or white; UAE double yellow
        if (this.driveLeft) line(e.lf + e.lb >= 4 ? Y : W, 0, false, 0.21);
        else { line(Y, 0.15, false, 0.15); line(Y, -0.15, false, 0.15); }
        line(W, hw, false, 0.21); line(W, -hw, false, 0.21);
        for (let k = 1; k < e.lf; k++) { line(W, (k * e.laneW + 0.3) * side, true, 0.17); }
        for (let k = 1; k < e.lb; k++) { line(W, -(k * e.laneW + 0.3) * side, true, 0.17); }
      }
      // kerbs along both edges (not across junction mouths)
      const swW = this.driveLeft ? (e.w > 9 ? 3.6 : e.w > 6 ? 2.2 : 0) : (e.w > 9 ? 5.0 : 3.2);
      if (swW > 0) for (const sg of (e.lb === 0 ? [this.driveLeft ? -1 : 1] : [1, -1])) {
        let s = s0 - 1;
        while (s < s1 + 1) {
          const sEnd = Math.min(s1 + 1, s + 4); const a = sampleAt(P, e.cum, s), b = sampleAt(P, e.cum, sEnd);
          const o0 = (e.w / 2 + 0.24) * sg, o1 = (e.w / 2 + 0.24 + swW) * sg;
          const p = (q, o) => [q.x - q.tz * o, CURB_H - 0.005, q.z + q.tx * o];
          quadT(SW, p(a, o0), p(b, o0), p(b, o1), p(a, o1), [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]);
          s = sEnd;
        }
      }
      for (const sg of [1, -1]) {
        let s = s0 - 1; const off = (e.w / 2 + 0.12) * sg;
        while (s < s1 + 1) {
          const sEnd = Math.min(s1 + 1, s + 4); const a = sampleAt(P, e.cum, s), b = sampleAt(P, e.cum, sEnd);
          const ax = a.x - a.tz * off, az = a.z + a.tx * off, bx = b.x - b.tz * off, bz = b.z + b.tx * off;
          const hx = -a.tz * 0.12, hz = a.tx * 0.12;
          quadT(C, [ax - hx, CURB_H, az - hz], [ax + hx, CURB_H, az + hz], [bx + hx, CURB_H, bz + hz], [bx - hx, CURB_H, bz - hz], [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]);
          const fx = sg > 0 ? -1 : 1; // road-facing side
          quadT(C, [ax - hx * fx, 0, az - hz * fx], [bx - hx * fx, 0, bz - hz * fx], [bx - hx * fx, CURB_H, bz - hz * fx], [ax - hx * fx, CURB_H, az - hz * fx], [-a.tz * -sg, 0, a.tx * -sg], [0, 0], [1, 0], [1, 0.2], [0, 0.2], [1, 1, 1]);
          s = sEnd;
        }
      }
    }
    // junction fills: cluster nearby junction nodes, fill the convex hull of the carriageway corners around them
    {
      const J = this.nodes.filter((n) => n.e.length >= 3), par = new Map(J.map((n) => [n.i, n.i]));
      const find = (i) => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
      for (let a = 0; a < J.length; a++) for (let b = a + 1; b < J.length; b++) if (Math.hypot(J[a].x - J[b].x, J[a].z - J[b].z) < 28) par.set(find(J[a].i), find(J[b].i));
      const groups = new Map(); for (const n of J) { const k = find(n.i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); }
      this.junctionHulls = [];
      for (const g of groups.values()) {
        const pts = [];
        for (const n of g) for (const k of n.e) {
          const e = this.edges[k], atA = e.a === n.i, dd = Math.min(e.len, n.r + 2.5), q = sampleAt(e.pts, e.cum, atA ? dd : e.len - dd), hw = e.w / 2;
          pts.push([q.x - q.tz * hw, q.z + q.tx * hw], [q.x + q.tz * hw, q.z - q.tx * hw]);
          const q0 = sampleAt(e.pts, e.cum, atA ? 0 : e.len); pts.push([q0.x - q0.tz * hw, q0.z + q0.tx * hw], [q0.x + q0.tz * hw, q0.z - q0.tx * hw]);
        }
        const H = hull2(pts); if (H.length < 3) continue;
        let area = 0; for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length]; area += a[0] * b[1] - b[0] * a[1]; }
        if (Math.abs(area) / 2 > (g.length > 1 ? 9000 : 2500)) continue; // safety: skip absurd hulls
        const cx = H.reduce((s, p) => s + p[0], 0) / H.length, cz = H.reduce((s, p) => s + p[1], 0) / H.length;
        for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length]; R.push(cx, ROAD_Y + 0.001, cz, a[0], ROAD_Y + 0.001, a[1], b[0], ROAD_Y + 0.001, b[1]); }
        this.junctionHulls.push({ p: H.flat(), bb: bbox(H.flat()) });
      }
    }
    // junction discs
    for (const n of this.nodes) {
      if (n.e.length < 2 || n.r <= 0) continue;
      const seg = 20, rr = n.r + 0.5;
      for (let i = 0; i < seg; i++) { const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2; R.push(n.x, ROAD_Y + 0.002, n.z, n.x + Math.cos(a1) * rr, ROAD_Y + 0.002, n.z + Math.sin(a1) * rr, n.x + Math.cos(a0) * rr, ROAD_Y + 0.002, n.z + Math.sin(a0) * rr); }
      // stop lines on approaches to signalised junctions (travel-side half of the road)
      if (n.signal) for (const k of n.e) {
        const e = this.edges[k], into = e.b === n.i ? 1 : -1; if ((into > 0 ? e.lf : e.lb) === 0) continue;
        const s = into > 0 ? e.len - n.r - 1.2 : n.r + 1.2; if (s < 2 || s > e.len - 2) continue;
        const p = sampleAt(e.pts, e.cum, s), tx = p.tx * into, tz = p.tz * into, nx = -tz * side, nz = tx * side;
        const w0 = e.lb === 0 ? -e.w / 2 + 0.3 : 0.3, w1 = e.w / 2 - 0.3;
        const ax = p.x + nx * w0, az = p.z + nz * w0, bx = p.x + nx * w1, bz = p.z + nz * w1;
        quadT(W, [ax - tx * 0.25, MARK_Y, az - tz * 0.25], [bx - tx * 0.25, MARK_Y, bz - tz * 0.25], [bx + tx * 0.25, MARK_Y, bz + tz * 0.25], [ax + tx * 0.25, MARK_Y, az + tz * 0.25], [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]);
      }
    }
    // zebra crossings from OSM footway=crossing ways (incl. Shibuya's scramble diagonals)
    for (const c of this.data.crossings) {
      for (let i = 0; i < c.length - 2; i += 2) {
        const ax = c[i], az = c[i + 1], bx = c[i + 2], bz = c[i + 3], L = Math.hypot(bx - ax, bz - az); if (L < 2 || L > 60) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, px = -uz, pz = ux, half = 1.9;
        for (let s = 0.4; s < L - 0.3; s += 0.9) {
          const cx = ax + ux * s, cz = az + uz * s;
          quadT(W, [cx - px * half, MARK_Y + 0.001, cz - pz * half], [cx + ux * 0.45 - px * half, MARK_Y + 0.001, cz + uz * 0.45 - pz * half], [cx + ux * 0.45 + px * half, MARK_Y + 0.001, cz + uz * 0.45 + pz * half], [cx + px * half, MARK_Y + 0.001, cz + pz * half], [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]);
        }
      }
    }
    const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(R, 3));
    const nor = new Float32Array(R.length); for (let i = 1; i < nor.length; i += 3) nor[i] = 1; rg.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    const uv = []; for (let i = 0; i < R.length; i += 3) uv.push(R[i] / 7, R[i + 2] / 7); rg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    this.roadMat.polygonOffset = false;
    const road = new THREE.Mesh(rg, this.roadMat); road.receiveShadow = true; this.groundGroup.add(road);
    // fix winding: ensure faces point up
    const pa = rg.attributes.position.array;
    for (let i = 0; i < pa.length; i += 9) { const ax = pa[i + 3] - pa[i], az = pa[i + 5] - pa[i + 2], bx = pa[i + 6] - pa[i], bz = pa[i + 8] - pa[i + 2]; if (az * bx - ax * bz < 0) { for (let k = 0; k < 3; k++) { const t = pa[i + 3 + k]; pa[i + 3 + k] = pa[i + 6 + k]; pa[i + 6 + k] = t; } } }
    if (SW.pos.length) { fixUp(SW); const g = toGeo(SW); const pa = g.attributes.position, uv = g.attributes.uv; for (let i = 0; i < pa.count; i++) uv.setXY(i, pa.getX(i) / 3.2, pa.getZ(i) / 3.2); const m = new THREE.Mesh(g, this.sidewalkMat); m.receiveShadow = true; this.groundGroup.add(m); }
    for (const [arr, mat] of [[W, this.markMat], [Y, this.yellowMat], [C, this.curbMat]]) { if (!arr.pos.length) continue; fixUp(arr); const m = new THREE.Mesh(toGeo(arr), mat); m.receiveShadow = true; this.groundGroup.add(m); }
  }

  // ------------------------------------------------------------- buildings
  buildBuildings() {
    const r = this.rng, dubai = !this.driveLeft, b = this.build;
    this.facadeEdges = []; this.landmarkFeet = [];
    const roadPts = []; for (const e of this.edges) for (let i = 0; i < e.pts.length; i += 2) roadPts.push(e.pts[i], e.pts[i + 1]);
    for (const B of this.data.buildings) {
      const p = B.p;
      const bb = bbox(p);
      // skip anything whose footprint swallows a road centre-line point (passages / mis-tagged decks)
      let blocksRoad = false;
      for (let i = 0; i < roadPts.length && !blocksRoad; i += 2) { const x = roadPts[i], z = roadPts[i + 1]; if (x > bb.minx && x < bb.maxx && z > bb.minz && z < bb.maxz && pointInPoly(x, z, p)) blocksRoad = true; }
      const name = (B.n || '').toLowerCase();
      if (B.k === 'roof' || B.k === 'bridge') continue;
      if (dubai && name === 'burj khalifa') { this.buildBurj(p); this.colliders.push({ poly: p, ...bb, h: 800 }); continue; }
      const h = Math.max(4, B.h), mh = B.mh || (blocksRoad ? 6.5 : 0);
      // facade style by city + height
      let style;
      if (dubai) style = h > 60 ? (r() < 0.75 ? 0 : 3) : h > 25 ? (r() < 0.5 ? 4 : r() < 0.5 ? 0 : 1) : (r() < 0.6 ? 4 : 1);
      else style = h > 50 ? (r() < 0.6 ? 0 : 3) : (r() < 0.45 ? 1 : r() < 0.55 ? 3 : r() < 0.6 ? 2 : 4);
      if (h > 60 && /hikarie|scramble|cerulean|tower|address|residence|hotel|opera|vida|boulevard/.test(name)) style = 0;
      if (name === 'the dubai mall' || name === 'souk al bahar') style = 4;
      if (name) (this.named = this.named || {})[name] = { p, bb, h };
      const tint = 0.74 + r() * 0.38;
      // per-building colour: tiled Tokyo mid-rises (cream, sand, grey, white tile, brick-brown), Dubai sand/stone/white render
      const PAL = dubai ? [[1, 0.97, 0.9], [1, 0.93, 0.82], [0.96, 0.96, 0.96], [1.04, 0.98, 0.9], [0.92, 0.88, 0.8]]
        : [[1, 0.98, 0.92], [0.95, 0.93, 0.9], [1.05, 1.05, 1.05], [0.98, 0.9, 0.82], [0.85, 0.86, 0.9], [1.02, 0.95, 0.85]];
      const pc = style === 0 || style === 3 ? [1, 1, 1.02] : PAL[(r() * PAL.length) | 0];
      const col = [tint * pc[0], tint * pc[1], tint * pc[2]];
      const shop = mh === 0 && h > 5.5 && (B.a < 14000 || !dubai); // CP4: shopfronts on (almost) every street-level frontage
      const vOff = Math.floor(r() * FAC_ROWS) / FAC_ROWS;
      const y0 = shop ? SHOP_H : mh;
      const arr = this.geo.facade[style];
      let u = r() * 4; const n = p.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = p[j * 2], az = p[j * 2 + 1], bx = p[i * 2], bz = p[i * 2 + 1]; // reversed for outward winding
        const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
        const nx = -(bz - az) / L, nz = (bx - ax) / L;
        const floors = (h - y0) / FLOOR_H;
        quadT(arr, [ax, y0, az], [bx, y0, bz], [bx, h, bz], [ax, h, az], [nx, 0, nz], [u, vOff], [u + L / (MOD_W * FAC_COLS), vOff], [u + L / (MOD_W * FAC_COLS), vOff + floors / FAC_ROWS], [u, vOff + floors / FAC_ROWS], col);
        if (shop) {
          const su = L / (SHOP_W * 4), so = Math.floor(r() * 4) / 4;
          const rv = r() < 0.5 ? 0 : 0.5; quadT(this.geo.shop, [ax, 0, az], [bx, 0, bz], [bx, SHOP_H, bz], [ax, SHOP_H, az], [nx, 0, nz], [so, rv], [so + su, rv], [so + su, rv + 0.5], [so, rv + 0.5], [1, 1, 1]);
          // ledge over the shopfront
          const ox = nx * 0.35, oz = nz * 0.35;
          quadT(this.geo.trim, [ax + ox, SHOP_H, az + oz], [bx + ox, SHOP_H, bz + oz], [bx + ox, SHOP_H + 0.3, bz + oz], [ax + ox, SHOP_H + 0.3, az + oz], [nx, 0, nz], [0, 0], [1, 0], [1, 0.1], [0, 0.1], [1, 1, 1]);
          quadT(this.geo.trim, [ax + ox, SHOP_H, az + oz], [ax, SHOP_H, az], [bx, SHOP_H, bz], [bx + ox, SHOP_H, bz + oz], [0, -1, 0], [0, 0], [1, 0], [1, 0.1], [0, 0.1], [1, 1, 1]);
          // fabric awnings / metal canopies over some shopfronts
          if (L > 3 && r() < 0.35) {
            const AW = this.geo.awning || (this.geo.awning = newArr()), pal = [[0.55, 0.08, 0.1], [0.08, 0.3, 0.2], [0.12, 0.16, 0.35], [0.6, 0.45, 0.12], [0.18, 0.18, 0.2], [0.85, 0.85, 0.82]];
            const col = pal[(r() * pal.length) | 0], y1 = SHOP_H - 1.1, y0 = y1 - 0.55, d = 1.0 + r() * 0.5, i0 = 0.06 + r() * 0.1, i1 = 1 - 0.06 - r() * 0.1;
            const qa = [ax + (bx - ax) * i0, az + (bz - az) * i0], qb = [ax + (bx - ax) * i1, az + (bz - az) * i1];
            const ny = d / Math.hypot(d, 0.55);
            quadT(AW, [qa[0], y1, qa[1]], [qb[0], y1, qb[1]], [qb[0] + nx * d, y0, qb[1] + nz * d], [qa[0] + nx * d, y0, qa[1] + nz * d], [nx * 0.5, ny, nz * 0.5], [0, 0], [1, 0], [1, 1], [0, 1], col);
            quadT(AW, [qa[0] + nx * d, y0, qa[1] + nz * d], [qb[0] + nx * d, y0, qb[1] + nz * d], [qb[0] + nx * d, y0 - 0.25, qb[1] + nz * d], [qa[0] + nx * d, y0 - 0.25, qa[1] + nz * d], [nx, 0, nz], [0, 0], [1, 0], [1, 1], [0, 1], col.map((v) => v * 0.8));
          }
        }
        if (L > 6 && mh === 0) this.facadeEdges.push({ ax, az, bx, bz, nx, nz, L, h, style });
        u += L / (MOD_W * FAC_COLS);
      }
      if (mh > 0) { // soffit
        const shape = []; for (let i = 0; i < n; i++) shape.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
        for (const t of THREE.ShapeUtils.triangulateShape(shape, [])) for (const idx of [t[0], t[1], t[2]]) { this.geo.trim.pos.push(shape[idx].x, mh, shape[idx].y); this.geo.trim.nor.push(0, -1, 0); this.geo.trim.uv.push(shape[idx].x / 4, shape[idx].y / 4); this.geo.trim.col.push(0.6, 0.6, 0.6); }
      }
      // roof + parapet + clutter
      const shape = []; for (let i = 0; i < n; i++) shape.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
      for (const t of THREE.ShapeUtils.triangulateShape(shape, [])) for (const idx of [t[0], t[2], t[1]]) { this.geo.roof.pos.push(shape[idx].x, h, shape[idx].y); this.geo.roof.nor.push(0, 1, 0); this.geo.roof.uv.push(shape[idx].x / 6, shape[idx].y / 6); this.geo.roof.col.push(1, 1, 1); }
      this.roofClutter(p, bb, h, B.a);
      if (h > 70) this.blinkers.push(new THREE.Vector3((bb.minx + bb.maxx) / 2, h + 1.5, (bb.minz + bb.maxz) / 2));
      if (mh < 3) this.colliders.push({ poly: p, ...bb, h });
    }
  }
  // ---------------------------------------------------------- landmarks
  signTex(w, h, draw) { const [c, x] = mkCanvas(w, h); draw(x, w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; }
  buildLandmarks() {
    const N = this.named || {}, night = this.build.night;
    const k = night ? 2.2 : 1.1;
    // Shibuya 109: silver cylindrical corner tower with the vertical SHIBUYA109 sign, facing the scramble
    const s109 = N['shibuya 109'];
    if (s109 && this.scramble) {
      const p = s109.p; let bi = 0, bd = 1e9;
      for (let i = 0; i < p.length; i += 2) { const d = Math.hypot(p[i] - this.scramble.x, p[i + 1] - this.scramble.z); if (d < bd) { bd = d; bi = i; } }
      let cx = p[bi], cz = p[bi + 1]; const ccx = (s109.bb.minx + s109.bb.maxx) / 2, ccz = (s109.bb.minz + s109.bb.maxz) / 2;
      const dl = Math.hypot(ccx - cx, ccz - cz); cx += (ccx - cx) / dl * 5; cz += (ccz - cz) / dl * 5;
      const H = s109.h + 12, R = 6.5;
      const ribTex = this.signTex(512, 64, (x, w, h) => { const g = x.createLinearGradient(0, 0, w, 0); for (let i = 0; i <= 16; i++) g.addColorStop(i / 16, i % 2 ? '#c9ced4' : '#8d939a'); x.fillStyle = g; x.fillRect(0, 0, w, h); });
      ribTex.wrapS = ribTex.wrapT = THREE.RepeatWrapping; ribTex.repeat.set(3, 1);
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 48, 1, false), new THREE.MeshStandardMaterial({ map: ribTex, metalness: 0.85, roughness: 0.3, color: 0xe8ecf0, emissiveMap: ribTex, emissive: night ? 0x3a3e46 : 0x000000, envMapIntensity: night ? 2.2 : 1.2 }));
      cyl.position.set(cx, H / 2, cz); cyl.castShadow = true; this.root.add(cyl);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.4, R + 0.4, 0.8, 48), new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.8, roughness: 0.35 })); cap.position.set(cx, H + 0.4, cz); this.root.add(cap);
      const signT = this.signTex(256, 1536, (x, w, h) => {
        x.fillStyle = '#f2f2f2'; x.fillRect(0, 0, w, h); x.fillStyle = '#e60033'; x.fillRect(0, 0, w, 14); x.fillRect(0, h - 14, w, 14);
        x.fillStyle = '#111'; x.font = 'bold 150px "Arial Black", Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
        'SHIBUYA'.split('').forEach((ch, i) => x.fillText(ch, w / 2, 110 + i * 150)); x.fillStyle = '#e60033'; x.font = 'bold 170px "Arial Black", Arial'; x.fillText('109', w / 2, 110 + 7 * 150 + 40);
      });
      const toS = Math.atan2(this.scramble.x - cx, this.scramble.z - cz);
      const sh = H * 0.62, sign = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.25, R + 0.25, sh, 24, 1, true, toS - 0.42, 0.84), new THREE.MeshBasicMaterial({ map: signT, color: new THREE.Color(night ? 1.05 : 1, night ? 1.05 : 1, night ? 1.05 : 1) }));
      sign.position.set(cx, H - sh / 2 - 3, cz); this.root.add(sign);
      this.colliders.push({ poly: ring(cx, cz, R, 12), ...bbox(ring(cx, cz, R, 12)), h: H });
      this.lm109 = { x: cx, z: cz };
    }
    // The Dubai Mall: name lettering + glass entrance canopies on the road-facing walls
    const dm = N['the dubai mall'];
    if (dm) {
      const p = dm.p, edges = [];
      for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length, ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1], L = Math.hypot(bx - ax, bz - az); if (L > 40) { const mx = (ax + bx) / 2, mz = (az + bz) / 2, nx = -(bz - az) / L, nz = (bx - ax) / L; edges.push({ ax, az, bx, bz, L, nx, nz, rd: this.roadDist(mx + nx * 8, mz + nz * 8) }); } }
      edges.sort((a, b) => a.rd - b.rd || b.L - a.L);
      const txt = this.signTex(2048, 256, (x, w, h) => { x.clearRect(0, 0, w, h); x.fillStyle = '#f4ecd8'; x.font = 'bold 150px Georgia, "Times New Roman", serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('THE DUBAI MALL', w * 0.62, h / 2); x.font = 'bold 120px ' + '"Noto Kufi Arabic", Tahoma, sans-serif'; x.fillText('دبي مول', w * 0.14, h / 2); });
      const tm = new THREE.MeshStandardMaterial({ map: txt, transparent: true, emissiveMap: txt, emissive: 0xffffff, emissiveIntensity: night ? 1.5 : 0.6, roughness: 0.4, metalness: 0.6 });
      const canopyM = new THREE.MeshPhysicalMaterial({ color: 0xbcd6e0, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
      edges.slice(0, 3).forEach((e, n) => {
        const w = Math.min(60, e.L * 0.6), t0 = (e.L - w) / 2, dx = (e.bx - e.ax) / e.L, dz = (e.bz - e.az) / e.L;
        const c = [e.ax + dx * (t0 + w / 2) + e.nx * 0.6, e.az + dz * (t0 + w / 2) + e.nz * 0.6];
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w / 8), tm); m.position.set(c[0], dm.h - w / 16 - 1.5, c[1]); m.rotation.y = Math.atan2(e.nx, e.nz); this.root.add(m);
        const cn = new THREE.Mesh(new THREE.BoxGeometry(w * 0.5, 0.25, 7), canopyM); cn.position.set(c[0] + e.nx * 3.5, 5.2, c[1] + e.nz * 3.5); cn.rotation.y = Math.atan2(e.nx, e.nz); this.root.add(cn);
        for (const sd of [-1, 1]) { const px = c[0] + dx * sd * w * 0.22 + e.nx * 6.5, pz = c[1] + dz * sd * w * 0.22 + e.nz * 6.5; box(this.geo.trim, px - 0.2, 0, pz - 0.2, px + 0.2, 5.2, pz + 0.2); this.poles.push({ x: px, z: pz, r: 0.3 }); }
      });
    }
    // CP4 Dubai Mall roof: pale membrane with skylight strips, glass barrel vaults along the long axis, plant
    if (dm) {
      const rt = this.signTex(512, 512, (x, w, h) => {
        x.fillStyle = '#e4ddd0'; x.fillRect(0, 0, w, h);
        for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? '#d6cfc2' : '#ebe5da'; x.fillRect(0, i * 64, w, 64); }
        x.fillStyle = '#6f8792'; for (let i = 0; i < 4; i++) x.fillRect(40 + i * 120, 0, 26, h);
        x.fillStyle = 'rgba(255,255,255,0.5)'; for (let i = 0; i < 4; i++) x.fillRect(44 + i * 120, 0, 4, h);
        x.strokeStyle = 'rgba(60,60,60,0.25)'; x.lineWidth = 2; for (let y = 0; y < h; y += 32) { x.beginPath(); x.moveTo(0, y); x.lineTo(w, y); x.stroke(); }
      });
      rt.wrapS = rt.wrapT = THREE.RepeatWrapping; rt.repeat.set(1 / 8, 1 / 8);
      const roof = newArr(); this.cap(roof, dm.p, dm.h + 0.08, true, [1, 1, 1]);
      const rm = new THREE.Mesh(toGeo(roof), new THREE.MeshStandardMaterial({ map: rt, roughness: 0.6, metalness: 0.05 })); rm.receiveShadow = true; this.root.add(rm);
      // barrel vaults: along the bbox long axis through the centre
      const bb = dm.bb, lx = bb.maxx - bb.minx, lz = bb.maxz - bb.minz, alongX = lx > lz, L = (alongX ? lx : lz) * 0.55;
      const vm = new THREE.MeshPhysicalMaterial({ color: 0x9fc4d2, metalness: 0.3, roughness: 0.08, envMapIntensity: 1.6, emissive: night ? 0xffd9a0 : 0x000000, emissiveIntensity: night ? 0.35 : 0 });
      const rib = new THREE.MeshStandardMaterial({ color: 0xd8d8d4, metalness: 0.6, roughness: 0.35 });
      for (let k = -1; k <= 1; k++) {
        const cx = (bb.minx + bb.maxx) / 2 + (alongX ? 0 : k * 26), cz = (bb.minz + bb.maxz) / 2 + (alongX ? k * 26 : 0);
        if (!pointInPoly(cx, cz, dm.p)) continue;
        const g = new THREE.CylinderGeometry(7, 7, L * (k ? 0.7 : 1), 20, 1, true, -Math.PI / 2, Math.PI).rotateZ(Math.PI / 2);
        if (!alongX) g.rotateY(Math.PI / 2);
        const v = new THREE.Mesh(g, vm); v.position.set(cx, dm.h + 0.1, cz); v.castShadow = true; this.root.add(v);
        const n = Math.floor(L * (k ? 0.7 : 1) / 6);
        for (let i = 0; i <= n; i++) { const t = (i / n - 0.5) * L * (k ? 0.7 : 1); const r = new THREE.Mesh(new THREE.TorusGeometry(7.05, 0.12, 6, 20, Math.PI), rib); r.position.set(cx + (alongX ? t : 0), dm.h + 0.1, cz + (alongX ? 0 : t)); r.rotation.y = alongX ? Math.PI / 2 : 0; this.root.add(r); }
      }
      // rooftop plant / cooling towers
      for (let i = 0; i < 14; i++) { const x = bb.minx + lx * (0.1 + this.rng() * 0.8), z = bb.minz + lz * (0.1 + this.rng() * 0.8); if (!pointInPoly(x, z, dm.p)) continue; const s = 2 + this.rng() * 4; box(this.geo.trim, x - s, dm.h, z - s * 0.6, x + s, dm.h + 1.5 + this.rng() * 2, z + s * 0.6); }
    }
    // Dubai Fountain: animated jets in the lake beside the Burj
    if (this.burj) {
      let lake = null, bd = 1e9;
      for (const a of this.data.areas) if (a.k === 'water') { const b = bbox(a.p), d = Math.hypot((b.minx + b.maxx) / 2 - this.burj.x, (b.minz + b.maxz) / 2 - this.burj.z); if (d < bd && (b.maxx - b.minx) > 60) { bd = d; lake = { a, b }; } }
      if (lake) {
        const pts = [], { b } = lake;
        for (let i = 0; i < 400 && pts.length < 60; i++) { const x = b.minx + Math.random() * (b.maxx - b.minx), z = b.minz + Math.random() * (b.maxz - b.minz); if (pointInPoly(x, z, lake.a.p) && pts.every((q) => Math.hypot(q[0] - x, q[1] - z) > 7)) pts.push([x, z]); }
        const g = new THREE.CylinderGeometry(0.15, 1.1, 1, 8, 1, true).translate(0, 0.5, 0);
        const jm = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.7, 1.8), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, map: this.assets.softDot });
        const im = new THREE.InstancedMesh(g, jm, pts.length); im.frustumCulled = false; this.root.add(im);
        this.fountain = { im, pts };
      }
    }
  }
  // Shibuya at night is lit by its video walls and signs: a broad, cheap additive spill over the scramble
  buildSpill() {
    if (!this.scramble || !this.build.night) return;
    const s0 = this.scramble, A = this.assets;
    const add = (x, z, r, c) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: A.glow, color: new THREE.Color(...c), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })); m.position.set(x, 0.05, z); m.renderOrder = 2; this.groundGroup.add(m); };
    add(s0.x, s0.z, 50, [0.05, 0.035, 0.06]);
    for (const sp of this.screenSpots || []) add(sp.x + sp.nx * 12, sp.z + sp.nz * 12, 20, [0.03, 0.04, 0.07]);
    if (this.lm109) add(this.lm109.x, this.lm109.z, 22, [0.05, 0.04, 0.045]);
  }
  // horizon haze band: hides HDRI terrain (hills behind Dubai) and blends the skyline ring into the sky
  buildHaze() {
    const night = this.build.night, fc = new THREE.Color(this.build.fog.color); if (!night) fc.lerp(new THREE.Color(0xf6d2b0), 0.45);
    const [c, x] = mkCanvas(4, 256); const g = x.createLinearGradient(0, 0, 0, 256);
    const rgb = `${(fc.r * 255) | 0},${(fc.g * 255) | 0},${(fc.b * 255) | 0}`;
    g.addColorStop(0, `rgba(${rgb},0)`); g.addColorStop(night ? 0.45 : 0.3, `rgba(${rgb},${night ? 0.55 : 0.7})`); g.addColorStop(night ? 0.75 : 0.55, `rgba(${rgb},1)`); g.addColorStop(1, `rgba(${rgb},1)`);
    x.fillStyle = g; x.fillRect(0, 0, 4, 256);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const R = 2300, H = night ? 260 : 620;
    const k = night ? 1.6 : 1.0;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(R, R, H, 48, 1, true).translate(0, H / 2 - 40, 0), new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(k, k, k), transparent: true, depthWrite: false, fog: false, side: THREE.BackSide }));
    m.renderOrder = -1; m.frustumCulled = false; this.root.add(m); this.haze = m;
  }
  // distant skyline ring beyond the playable district (hazy silhouettes; hides the HDRI horizon)
  buildSkyline() {
    const [x0, z0, x1, z1] = this.bounds, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, R0 = Math.max(x1 - x0, z1 - z0) / 2 + 120, r = this.rng, tokyo = this.driveLeft;
    const n = 520, M = [], cols = [];
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, d = R0 + r() * 900, x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      const tall = r() < (tokyo ? 0.12 : 0.22), h = tall ? (tokyo ? 90 + r() * 150 : 150 + r() * 250) : 18 + r() * (tokyo ? 55 : 70), w = 18 + r() * 30;
      M.push(new THREE.Matrix4().compose(new THREE.Vector3(x, h / 2, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 3), new THREE.Vector3(w, h, w * (0.6 + r() * 0.8))));
    }
    const [c, x] = mkCanvas(64, 128); x.fillStyle = tokyo ? '#1a1d24' : '#8a7c6c'; x.fillRect(0, 0, 64, 128);
    for (let yy = 4; yy < 128; yy += 8) for (let xx = 3; xx < 64; xx += 8) { const lit = r() < (this.build.night ? 0.45 : 0.15); x.fillStyle = lit ? (r() < 0.6 ? '#ffcf8a' : '#cfe4ff') : (tokyo ? '#0c0e12' : '#5a5a5e'); x.fillRect(xx, yy, 5, 5); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 10);
    const mat = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: this.build.night ? 0.9 : 0.05, roughness: 0.8 });
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, n); M.forEach((m, i) => im.setMatrixAt(i, m)); this.root.add(im);
  }
  // elevated rail viaducts (JR / Tokyu in Shibuya, Dubai Metro Red Line) + at-grade track
  buildRail() {
    const rails = this.data.rails || []; if (!rails.length) return;
    const D = newArr(), T = newArr(), tokyo = this.driveLeft, y1 = tokyo ? 8.0 : 9.5, dw = tokyo ? 4.6 : 5.2;
    this.trainPaths = [];
    for (const rl of rails) {
      const P = rl.p, elevated = rl.b || !tokyo; if (P.length < 4) continue;
      const y = elevated ? y1 : 0.02;
      for (let i = 0; i < P.length - 2; i += 2) {
        const ax = P[i], az = P[i + 1], bx = P[i + 2], bz = P[i + 3], L = Math.hypot(bx - ax, bz - az); if (L < 0.5) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz, nz = ux;
        const q = (o, s, yy) => [ax + ux * s + nx * o, yy, az + uz * s + nz * o];
        if (elevated) {
          // deck slab (top, underside, sides) + parapets
          quadT(D, q(-dw, 0, y), q(dw, 0, y), q(dw, L, y), q(-dw, L, y), [0, 1, 0], [0, 0], [1, 0], [1, L / 4], [0, L / 4], [0.9, 0.9, 0.9]);
          quadT(D, q(-dw, L, y - 1.4), q(dw, L, y - 1.4), q(dw, 0, y - 1.4), q(-dw, 0, y - 1.4), [0, -1, 0], [0, 0], [1, 0], [1, L / 4], [0, L / 4], [0.6, 0.6, 0.6]);
          for (const sd of [-1, 1]) {
            const o = dw * sd, A = q(o, 0, y - 1.4), B = q(o, L, y - 1.4), C = q(o, L, y + 1.1), E = q(o, 0, y + 1.1);
            if (sd > 0) quadT(D, A, E, C, B, [nx, 0, nz], [0, 0], [0, 1], [L / 4, 1], [L / 4, 0], [0.85, 0.85, 0.85]); else quadT(D, A, B, C, E, [-nx, 0, -nz], [0, 0], [L / 4, 0], [L / 4, 1], [0, 1], [0.85, 0.85, 0.85]);
            const o2 = (dw - 0.25) * sd, A2 = q(o2, 0, y), B2 = q(o2, L, y), C2 = q(o2, L, y + 1.1), E2 = q(o2, 0, y + 1.1);
            if (sd > 0) quadT(D, A2, B2, C2, E2, [-nx, 0, -nz], [0, 0], [L / 4, 0], [L / 4, 1], [0, 1], [0.7, 0.7, 0.7]); else quadT(D, A2, E2, C2, B2, [nx, 0, nz], [0, 0], [0, 1], [L / 4, 1], [L / 4, 0], [0.7, 0.7, 0.7]);
          }
          // piers clear of carriageways
          for (let s = 6; s < L; s += 18) { const [px, , pz] = q(0, s, 0); if (this.roadDist(px, pz) < 0.5) continue; box(this.geo.trim, px - 1.0, 0, pz - 1.0, px + 1.0, y - 1.4, pz + 1.0); box(this.geo.trim, px - dw * 0.8 * Math.abs(nx) - 0.6, y - 2.4, pz - dw * 0.8 * Math.abs(nz) - 0.6, px + dw * 0.8 * Math.abs(nx) + 0.6, y - 1.4, pz + dw * 0.8 * Math.abs(nz) + 0.6); this.poles.push({ x: px, z: pz, r: 1.1 }); }
          // overhead catenary masts (Tokyo)
          if (tokyo) for (let s = 3; s < L; s += 30) for (const sd of [-1, 1]) { const [mx, , mz] = q((dw - 0.5) * sd, s, 0); box(this.geo.trim, mx - 0.12, y, mz - 0.12, mx + 0.12, y + 6, mz + 0.12); }
        } else {
          quadT(T, q(-2.4, 0, y), q(2.4, 0, y), q(2.4, L, y), q(-2.4, L, y), [0, 1, 0], [0, 0], [1, 0], [1, L / 2], [0, L / 2], [0.45, 0.42, 0.4]);
        }
        // rails (two tracks on viaducts)
        for (const tc of elevated ? [-1.9, 1.9] : [0]) for (const rs of [-0.72, 0.72]) { const o = tc + rs; quadT(T, q(o - 0.05, 0, y + 0.18), q(o + 0.05, 0, y + 0.18), q(o + 0.05, L, y + 0.18), q(o - 0.05, L, y + 0.18), [0, 1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1.6, 1.6, 1.7]); }
        for (const tc of elevated ? [-1.9, 1.9] : [0]) quadT(T, q(tc - 1.3, 0, y + 0.08), q(tc + 1.3, 0, y + 0.08), q(tc + 1.3, L, y + 0.08), q(tc - 1.3, L, y + 0.08), [0, 1, 0], [0, 0], [1, 0], [1, L / 2], [0, L / 2], [0.38, 0.35, 0.33]);
      }
      if (elevated && P.length >= 8) this.trainPaths.push({ pts: P, cum: polyline(P), y: y1 });
    }
    fixUp(D); fixUp(T);
    const dm = new THREE.Mesh(toGeo(D), new THREE.MeshStandardMaterial({ map: this.assets.roofTex, color: tokyo ? 0x9a9690 : 0xe2dccf, roughness: 0.85, vertexColors: true, side: THREE.DoubleSide }));
    dm.castShadow = true; dm.receiveShadow = true; this.root.add(dm);
    const tm = new THREE.Mesh(toGeo(T), new THREE.MeshStandardMaterial({ map: this.assets.roofTex, color: 0x77726c, roughness: 0.6, metalness: 0.3, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1 }));
    tm.receiveShadow = true; this.root.add(tm);
    this.buildTrains();
  }
  buildTrains() {
    const paths = this.trainPaths.filter((p) => p.cum[p.cum.length - 1] > 120).sort((a, b) => b.cum[b.cum.length - 1] - a.cum[a.cum.length - 1]).slice(0, 2);
    if (!paths.length) return;
    const tokyo = this.driveLeft, cars = tokyo ? 6 : 5, len = tokyo ? 20 : 17;
    const tex = this.signTex(512, 128, (x, w, h) => {
      x.fillStyle = '#d8dce0'; x.fillRect(0, 0, w, h);
      x.fillStyle = tokyo ? '#80c241' : '#d71920'; x.fillRect(0, h * 0.68, w, h * 0.1); if (tokyo) x.fillRect(0, h * 0.18, w, h * 0.05);
      for (let i = 0; i < 6; i++) { x.fillStyle = '#1c2630'; x.fillRect(20 + i * 82, h * 0.26, 56, h * 0.34); }
      for (const dx of [70, 250, 430]) { x.fillStyle = '#9aa0a6'; x.fillRect(dx, h * 0.22, 26, h * 0.7); x.fillStyle = '#1c2630'; x.fillRect(dx + 4, h * 0.26, 18, h * 0.3); }
    });
    const em = this.build.night ? 0.9 : 0.1;
    const mat = new THREE.MeshStandardMaterial({ map: tex, metalness: 0.6, roughness: 0.35, emissiveMap: tex, emissive: 0xfff2d8, emissiveIntensity: em * 0.35 });
    const geo = new THREE.BoxGeometry(2.9, 3.6, len - 0.6).translate(0, 1.9, 0);
    this.trains = paths.map((p, i) => { const im = new THREE.InstancedMesh(geo, mat, cars); im.castShadow = true; im.frustumCulled = false; this.root.add(im); return { im, p, s: i * 60, v: (tokyo ? 14 : 18) * (i ? -1 : 1), cars, len }; });
  }
  update(dt, focus, cars) {
    if (this.haze && focus) this.haze.position.set(focus.x, 0, focus.z);
    this.updateTrees(focus);
    if ((this._sigT = (this._sigT || 0) + dt) > 0.25) { this._sigT = 0; this.updateSignals(); }
    this.updatePeds(dt, focus, cars || []);
    if (this.assets.screens && (this.screenTimer = (this.screenTimer || 0) + dt) > 1 / 12) { this.screenTimer = 0; this.assets.screens.draw(this.time); }
    const m = this._m || (this._m = new THREE.Matrix4()), q = this._q4 || (this._q4 = new THREE.Quaternion()), v = this._v || (this._v = new THREE.Vector3()), sc = this._sc || (this._sc = new THREE.Vector3(1, 1, 1)), up = new THREE.Vector3(0, 1, 0);
    if (this.trains) for (const t of this.trains) {
      const L = t.p.cum[t.p.cum.length - 1]; t.s += t.v * dt; const span = L + t.cars * t.len;
      t.s = ((t.s % span) + span) % span;
      for (let k = 0; k < t.cars; k++) { const s = t.s - k * t.len, a = sampleAt(t.p.pts, t.p.cum, s); const hide = s < 0 || s > L; v.set(a.x, hide ? -50 : t.p.y + 0.2, a.z); q.setFromAxisAngle(up, Math.atan2(a.tx, a.tz)); m.compose(v, q, sc); t.im.setMatrixAt(k, m); }
      t.im.instanceMatrix.needsUpdate = true;
    }
    if (this.fountain) {
      const { im, pts } = this.fountain, T = this.time;
      for (let i = 0; i < pts.length; i++) { const hgt = Math.max(0.1, (Math.sin(T * 1.7 + i * 0.45) * 0.5 + 0.5) * (20 + (i % 5) * 9)); v.set(pts[i][0], 0.05, pts[i][1]); q.identity(); sc.set(1, hgt, 1); m.compose(v, q, sc); im.setMatrixAt(i, m); }
      sc.set(1, 1, 1); im.instanceMatrix.needsUpdate = true;
    }
  }
  // extrude walls of a CCW (positive shoelace) footprint into a facade atlas array
  walls(arr, p, y0, y1, col, u = 0, vOff = 0) {
    const n = p.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = p[j * 2], az = p[j * 2 + 1], bx = p[i * 2], bz = p[i * 2 + 1];
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
      const nx = -(bz - az) / L, nz = (bx - ax) / L, du = L / (MOD_W * FAC_COLS);
      quadT(arr, [ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], [nx, 0, nz], [u, vOff + y0 / FLOOR_H / FAC_ROWS], [u + du, vOff + y0 / FLOOR_H / FAC_ROWS], [u + du, vOff + y1 / FLOOR_H / FAC_ROWS], [u, vOff + y1 / FLOOR_H / FAC_ROWS], col);
      u += du;
    }
    return u;
  }
  cap(arr, p, y, up = true, col = [1, 1, 1]) {
    const shape = []; for (let i = 0; i < p.length; i += 2) shape.push(new THREE.Vector2(p[i], p[i + 1]));
    for (const t of THREE.ShapeUtils.triangulateShape(shape, [])) for (const idx of (up ? [t[0], t[2], t[1]] : [t[0], t[1], t[2]])) { arr.pos.push(shape[idx].x, y, shape[idx].y); arr.nor.push(0, up ? 1 : -1, 0); arr.uv.push(shape[idx].x / 6, shape[idx].y / 6); arr.col.push(...col); }
  }
  // Burj Khalifa: Y-plan "desert flower" with 27 spiralling setbacks, core and 828 m spire
  buildBurj(fp) {
    let A = 0, cx = 0, cz = 0; const n = fp.length / 2;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n, x0 = fp[i * 2], z0 = fp[i * 2 + 1], x1 = fp[j * 2], z1 = fp[j * 2 + 1], c = x0 * z1 - x1 * z0; A += c; cx += (x0 + x1) * c; cz += (z0 + z1) * c; }
    cx /= 3 * A; cz /= 3 * A;
    let R = 0; const far = [];
    for (let i = 0; i < n; i++) { const d = Math.hypot(fp[i * 2] - cx, fp[i * 2 + 1] - cz); R = Math.max(R, d); far.push([d, Math.atan2(fp[i * 2 + 1] - cz, fp[i * 2] - cx)]); }
    const a0 = far.sort((a, b) => b[0] - a[0])[0][1];
    const L0 = R * 0.72, W0 = R * 0.36;
    const geo = this.geo.landmark = this.geo.landmark || newArr(), col = [1, 1, 1];
    const wing = (ang, l, w) => { // rect + rounded tip, CCW
      const ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux, pts = [];
      const add = (u, v) => pts.push(cx + ux * u + vx * v, cz + uz * u + vz * v);
      add(0, -w / 2); add(l - w / 2, -w / 2);
      for (let k = 1; k < 8; k++) { const t = -Math.PI / 2 + k / 8 * Math.PI; add(l - w / 2 + Math.cos(t) * w / 2, Math.sin(t) * w / 2); }
      add(l - w / 2, w / 2); add(0, w / 2);
      return ccw(pts);
    };
    let u = 0;
    for (let j = 0; j < 9; j++) for (let w = 0; w < 3; w++) {
      const l = L0 * (1 - j * 0.092), wd = W0 * (1 - j * 0.035), top = 32 + (3 * j + w) * 19.5, y0 = j === 0 ? 0 : 32 + (3 * (j - 1) + w) * 19.5 - 1;
      const p = wing(a0 + w * Math.PI * 2 / 3, l, wd);
      u = this.walls(geo, p, y0, top, col, u);
      this.cap(geo, p, top, true, [0.8, 0.82, 0.85]);
      // vertical stainless fins on the tip
      if (j % 2 === 0) { const ang = a0 + w * Math.PI * 2 / 3, tx = cx + Math.cos(ang) * (l + 0.3), tz = cz + Math.sin(ang) * (l + 0.3); box(this.geo.trim, tx - 0.3, y0, tz - 0.3, tx + 0.3, top + 4, tz + 0.3); }
    }
    // central hexagonal core and pinnacle stages
    const ring = (r, k = 6, off = a0) => { const pts = []; for (let i = 0; i < k; i++) { const t = off + i / k * Math.PI * 2; pts.push(cx + Math.cos(t) * r, cz + Math.sin(t) * r); } return ccw(pts); };
    const core = [[0, 585, W0 * 0.62, 6], [585, 640, W0 * 0.38, 12], [640, 690, W0 * 0.24, 12]];
    for (const [y0, y1, r, k] of core) { const p = ring(r, k); u = this.walls(geo, p, y0, y1, col, u); this.cap(geo, p, y1, true, [0.8, 0.82, 0.85]); }
    const spire = new THREE.CylinderGeometry(0.35, W0 * 0.12, 828 - 690, 12).translate(cx, (828 + 690) / 2, cz);
    this.root.add(new THREE.Mesh(spire, new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.95, roughness: 0.22 })));
    for (const y of [200, 400, 585, 690, 828]) this.blinkers.push(new THREE.Vector3(cx, y + 1, cz + (y < 600 ? W0 * 0.62 : 1)));
    this.burj = { x: cx, z: cz, R };
  }
  roofClutter(p, bb, h, area) {
    const r = this.rng, cx = (bb.minx + bb.maxx) / 2, cz = (bb.minz + bb.maxz) / 2;
    // parapet ring
    const n = p.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = p[j * 2], az = p[j * 2 + 1], bx = p[i * 2], bz = p[i * 2 + 1], L = Math.hypot(bx - ax, bz - az); if (L < 0.3) continue;
      const nx = -(bz - az) / L, nz = (bx - ax) / L;
      quadT(this.geo.trim, [ax, h, az], [bx, h, bz], [bx, h + 0.9, bz], [ax, h + 0.9, az], [nx, 0, nz], [0, 0], [L / 4, 0], [L / 4, 0.25], [0, 0.25], [0.9, 0.9, 0.9]);
      quadT(this.geo.trim, [ax - nx * 0.25, h + 0.9, az - nz * 0.25], [ax, h + 0.9, az], [bx, h + 0.9, bz], [bx - nx * 0.25, h + 0.9, bz - nz * 0.25], [0, 1, 0], [0, 0], [1, 0], [1, 0.1], [0, 0.1], [0.9, 0.9, 0.9]);
    }
    // CP7: tower crowns (Dubai) — slender vertical fins around the roof edge, the way Downtown towers finish their tops
    if (!this.driveLeft && h > 55) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = p[j * 2], az = p[j * 2 + 1], bx = p[i * 2], bz = p[i * 2 + 1], L = Math.hypot(bx - ax, bz - az); if (L < 3) continue;
      const fh = 3 + Math.min(8, h * 0.04); for (let t = 1; t < L - 0.5; t += 4) { const fx = ax + (bx - ax) * t / L, fz = az + (bz - az) * t / L; box(this.geo.trim, fx - 0.12, h + 0.9, fz - 0.12, fx + 0.12, h + 0.9 + fh, fz + 0.12); }
    }
    if (area < 80) return;
    const k = Math.min(6, 1 + Math.floor(area / 250));
    for (let i = 0; i < k; i++) {
      const x = bb.minx + (0.2 + 0.6 * r()) * (bb.maxx - bb.minx), z = bb.minz + (0.2 + 0.6 * r()) * (bb.maxz - bb.minz);
      if (!pointInPoly(x, z, p)) continue;
      const t = r();
      if (t < 0.3) { const w = 1 + r() * 1.4; box(this.geo.trim, x - w, h, z - 0.6, x + w, h + 1.2 + r() * 0.6, z + 0.6); box(this.geo.trim, x - w * 0.8, h + 1.2, z - 0.45, x + w * 0.8, h + 1.45, z + 0.45); } // plant room
      else if (t < 0.45) { const nU = 2 + ((r() * 2) | 0), ax = r() < 0.5; for (let u = 0; u < nU; u++) { const ox = ax ? u * 1.1 : 0, oz = ax ? 0 : u * 1.1; box(this.geo.trim, x + ox - 0.45, h + 0.15, z + oz - 0.4, x + ox + 0.45, h + 0.85, z + oz + 0.4); box(this.geo.trim, x + ox - 0.3, h + 0.85, z + oz - 0.3, x + ox + 0.3, h + 0.92, z + oz + 0.3); } } // row of AC condensers with fan tops
      else if (t < 0.65 && this.driveLeft) { // rooftop water tank on legs (Tokyo)
        box(this.geo.trim, x - 1.1, h + 1.2, z - 1.1, x + 1.1, h + 3.2, z + 1.1);
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(this.geo.trim, x + dx - 0.08, h, z + dz - 0.08, x + dx + 0.08, h + 1.2, z + dz + 0.08);
      } else if (t < 0.8) { const hh = 3 + r() * 9; box(this.geo.trim, x - 0.07, h, z - 0.07, x + 0.07, h + hh, z + 0.07); if (hh > 8) this.blinkers.push(new THREE.Vector3(x, h + hh + 0.2, z)); } // antenna
      else { box(this.geo.trim, x - 1.6, h, z - 1.6, x + 1.6, h + 2.6, z + 1.6); } // stair / lift housing
    }
  }

  // ------------------------------------------------------------- props
  buildStreetFurniture() {
    const A = this.assets, r = this.rng, b = this.build;
    const lampM = [], mastM = [], treePts = [], palmPts = [];
    const side = this.driveLeft ? -1 : 1;
    const mat = (x, z, ry, s = 1, y = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(s, s, s));
    for (const e of this.edges) {
      if (e.len < 25) continue;
      const big = /primary|secondary|trunk|tertiary|motorway/.test(e.t), step = big ? 28 : 36;
      for (let s = 10 + r() * 8; s < e.len - 8; s += step) {
        const p = sampleAt(e.pts, e.cum, s);
        for (const sg of (big ? [1, -1] : [r() < 0.5 ? 1 : -1])) {
          const off = e.w / 2 + 0.75; const x = p.x - p.tz * off * sg, z = p.z + p.tx * off * sg;
          if (this.nearRoadCentre(x, z, e)) continue;
          const ry = Math.atan2(p.tz * sg, -p.tx * sg) ;
          const lyaw = Math.atan2(-(-p.tz * sg), -(p.tx * sg)), M0 = mat(x, z, lyaw), pe = { x, z, r: 0.25 }, head = new THREE.Vector3(x + p.tz * sg * 2.2, 7.8, z - p.tx * sg * 2.2);
          lampM.push(M0); this.poles.push(pe); this.lampHeads.push(head); (this._lampBr = this._lampBr || []).push({ pe, M0, head, yaw: lyaw });
          // street trees between lamps (palms on Dubai boulevards)
          if (big || r() < 0.35) { const s2 = Math.min(e.len - 6, s + step / 2), q = sampleAt(e.pts, e.cum, s2); const off2 = e.w / 2 + 1.6; const tx = q.x - q.tz * off2 * sg, tz = q.z + q.tx * off2 * sg; if (!this.nearRoadCentre(tx, tz, e)) (this.driveLeft ? treePts : palmPts).push([tx, tz]); }
        }
      }
    }
    for (const [x, z] of this.data.trees) (this.driveLeft ? treePts : palmPts).push([x, z]);
    // traffic signal masts at signalised junctions, one per approach on the kerb side
    for (const n of this.nodes) {
      if (!n.signal) continue;
      for (const k of n.e) {
        const e = this.edges[k], into = e.b === n.i ? 1 : -1; if ((into > 0 ? e.lf : e.lb) === 0) continue;
        const s = into > 0 ? e.len - n.r - 2 : n.r + 2; if (s < 1 || s > e.len - 1) continue;
        const p = sampleAt(e.pts, e.cum, s), tx = p.tx * into, tz = p.tz * into;
        const off = e.w / 2 + 0.6; const x = p.x - tz * off * side, z = p.z + tx * off * side;
        if (this.roadDist(x, z) < 0.2) continue;
        const spe = { x, z, r: 0.3 }; this.poles.push(spe);
        (this.signalHeads = this.signalHeads || []).push({ pe: spe, n, e, x, z, tx, tz, ax: tz * side, az: -tx * side, reach: Math.min(e.w / 2 + 0.6, this.driveLeft ? 3.4 : 4.5) });
      }
    }
    const lampSrc = A.models['city-street-lamp'], mastSrc = A.models['traffic-signal-mast'];
    if (lampM.length) {
      // procedural street lamp (~120 tris): tapered pole, curved outreach arm, flat LED luminaire with glowing lens
      const tokyo = this.driveLeft, H = 8;
      const parts = [new THREE.CylinderGeometry(0.07, 0.12, H, 8).translate(0, H / 2, 0), new THREE.CylinderGeometry(0.16, 0.18, 0.5, 8).translate(0, 0.25, 0)];
      for (let k = 0; k < 4; k++) { const a0 = k / 4 * 0.9, a1 = (k + 1) / 4 * 0.9, R0 = 1.0, p0 = [Math.sin(a0) * R0, H - 1 + Math.cos(a0) * R0 * 0.0 + (1 - Math.cos(a0)) * 0, 0]; const seg = new THREE.CylinderGeometry(0.045, 0.05, 0.5, 6).rotateX(Math.PI / 2 - (k + 0.5) * 0.12).translate(0, H - 0.05 + k * 0.03, 0.25 + k * 0.48); parts.push(seg); }
      parts.push(new THREE.BoxGeometry(0.34, 0.12, 0.75).translate(0, H + 0.08, 2.2));
      const g = mergeGeos(parts); g.computeVertexNormals();
      const lens = new THREE.PlaneGeometry(0.28, 0.6).rotateX(Math.PI / 2).translate(0, H + 0.015, 2.2);
      const metal = new THREE.MeshStandardMaterial({ color: tokyo ? 0x7c8084 : 0x9a9a96, metalness: 0.7, roughness: 0.45 });
      const k = this.build.night ? 6 : 1.4, lensM = new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k * 0.85, k * 0.7) });
      const ca = chunked(this.root, g, metal, lampM, { cast: true }), cb = chunked(this.root, lens, lensM, lampM, { cast: false, recv: false });
      const deadLens = new THREE.MeshStandardMaterial({ color: 0x3a3c40, roughness: 0.5, metalness: 0.3 }), I4 = new THREE.Matrix4();
      for (const lb of this._lampBr) lb.pe.br = { kind: 'lamp', H, mass: 95, thr: 6.5, loss: 0.15, x: lb.pe.x, z: lb.pe.z, yaw: lb.yaw, head: lb.head, refs: [ca.refs.get(lb.M0), cb.refs.get(lb.M0)], parts: [{ geo: g, mat: metal, m: I4 }, { geo: lens, mat: deadLens, m: I4 }] };
    }
    this.buildTrees(treePts, palmPts);
    this.buildSignals();
    this.buildMinorProps();
    this.buildGantries();
    if (this.driveLeft) this.buildPowerLines();
    this.buildPeds();
  }
  // ------------------------------------------------------------- breakable minor street furniture
  // road-sign posts, bollards, litter bins and parking meters (instanced; each can be knocked over, see breakables.js)
  buildMinorProps() {
    const r = this.rng, tokyo = this.driveLeft, M4 = THREE.Matrix4, V3 = THREE.Vector3;
    const occ = new Set(); for (const p of this.poles) occ.add(Math.round(p.x / 3) + ',' + Math.round(p.z / 3));
    const lists = { pole: [], plateA: [], plateB: [], bol: [], bin: [], mpole: [], mhead: [] }, ents = [];
    const C = (x, y, z, yaw) => new M4().compose(new V3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), yaw), new V3(1, 1, 1));
    const add = (items, pe, spec) => { const refs = [], parts = []; for (const [name, m, geoMat] of items) { refs.push({ name, i: lists[name].length, m }); lists[name].push(m); parts.push({ name, m }); } ents.push({ pe, spec, refs, parts, x: pe.x, z: pe.z }); };
    const SPEC = { sign: { H: 2.7, mass: 12, thr: 2.6, loss: 0.04, r: 0.07 }, bol: { H: 0.85, mass: 35, thr: 5.0, loss: 0.1, r: 0.11 }, bin: { H: 0.95, mass: 28, thr: 2.2, loss: 0.06, r: 0.3 }, meter: { H: 1.4, mass: 22, thr: 3.0, loss: 0.05, r: 0.09 } };
    let total = 0;
    for (const e of this.edges) {
      if (e.len < 22 || /motorway|trunk_link|service/.test(e.t) || total > 520) continue;
      const n = Math.floor(e.len / (tokyo ? 38 : 52));
      for (let k = 0; k < n; k++) {
        const s = 6 + r() * (e.len - 12), p = sampleAt(e.pts, e.cum, s), sg = r() < 0.5 ? 1 : -1, off = e.w / 2 + 0.4 + r() * 0.5;
        const x = p.x - p.tz * off * sg, z = p.z + p.tx * off * sg;
        if (this.nearRoadCentre(x, z, e) || this.roadDist(x, z) < 0.25) continue;
        const key = Math.round(x / 3) + ',' + Math.round(z / 3); if (occ.has(key)) continue; occ.add(key);
        const u = r(), yaw = Math.atan2(p.tz * sg, -p.tx * sg), pe = { x, z, r: 0.1 };
        let kind;
        if (u < 0.38) { kind = 'sign'; const items = [['pole', C(x, 0, z, yaw)], [r() < 0.5 ? 'plateA' : 'plateB', C(x, 0, z, yaw)]]; add(items, pe, SPEC.sign); }
        else if (u < 0.62) { kind = 'bol'; pe.r = 0.11; add([['bol', C(x, 0, z, 0)]], pe, SPEC.bol); for (const d of [-0.9, 0.9]) { const bx = x + p.tx * d, bz = z + p.tz * d; if (this.roadDist(bx, bz) < 0.25) continue; const pb = { x: bx, z: bz, r: 0.11 }; add([['bol', C(bx, 0, bz, 0)]], pb, SPEC.bol); this.poles.push(pb); pb.br = null; ents[ents.length - 1].pe = pb; } }
        else if (u < 0.78) { kind = 'bin'; pe.r = 0.3; add([['bin', C(x, 0, z, yaw)]], pe, SPEC.bin); }
        else { kind = 'meter'; add([['mpole', C(x, 0, z, yaw)], ['mhead', C(x, 0, z, yaw)]], pe, SPEC.meter); }
        pe.r = SPEC[kind].r; this.poles.push(pe); total++;
      }
    }
    // geometry + materials
    const steel = new THREE.MeshStandardMaterial({ color: 0xa3a8ac, metalness: 0.7, roughness: 0.4 });
    const plate = (draw) => new THREE.MeshStandardMaterial({ map: this.signTex(128, 128, draw), roughness: 0.4, metalness: 0.2, side: THREE.DoubleSide });
    const ring = (x, w, c) => { x.fillStyle = '#fff'; x.beginPath(); x.arc(w / 2, w / 2, w / 2 - 2, 0, 7); x.fill(); x.strokeStyle = c; x.lineWidth = 14; x.beginPath(); x.arc(w / 2, w / 2, w / 2 - 12, 0, 7); x.stroke(); };
    const matA = plate((x, w) => { if (tokyo) { x.fillStyle = '#1b4fa0'; x.beginPath(); x.arc(w / 2, w / 2, w / 2 - 2, 0, 7); x.fill(); x.strokeStyle = '#d6232c'; x.lineWidth = 12; x.beginPath(); x.arc(w / 2, w / 2, w / 2 - 12, 0, 7); x.stroke(); x.beginPath(); x.moveTo(24, 104); x.lineTo(104, 24); x.stroke(); } else { ring(x, w, '#d6232c'); x.fillStyle = '#111'; x.font = 'bold 56px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('60', w / 2, w / 2 + 3); } });
    const matB = plate((x, w) => { if (tokyo) { ring(x, w, '#d6232c'); x.fillStyle = '#111'; x.font = 'bold 52px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('30', w / 2, w / 2 + 3); } else { x.fillStyle = '#1b4fa0'; x.beginPath(); x.arc(w / 2, w / 2, w / 2 - 2, 0, 7); x.fill(); x.fillStyle = '#fff'; x.font = 'bold 74px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('P', w / 2, w / 2 + 4); } });
    const bolMat = new THREE.MeshStandardMaterial({ color: tokyo ? 0xd8dadc : 0xe2c21a, metalness: 0.3, roughness: 0.5 }), binMat = new THREE.MeshStandardMaterial({ color: tokyo ? 0x35618f : 0x2f5d3a, roughness: 0.65, metalness: 0.15 });
    const meterMat = new THREE.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.5, metalness: 0.5 });
    const G = {
      pole: [new THREE.CylinderGeometry(0.04, 0.045, 2.7, 6).translate(0, 1.35, 0), steel], plateA: [new THREE.CircleGeometry(0.3, 20).translate(0, 2.4, 0.06), matA], plateB: [new THREE.CircleGeometry(0.3, 20).translate(0, 2.4, 0.06), matB],
      bol: [new THREE.CylinderGeometry(0.075, 0.08, 0.85, 10).translate(0, 0.425, 0), bolMat],
      bin: [tokyo ? new THREE.BoxGeometry(0.5, 0.9, 0.4).translate(0, 0.45, 0) : new THREE.CylinderGeometry(0.3, 0.26, 0.95, 12).translate(0, 0.475, 0), binMat],
      mpole: [new THREE.CylinderGeometry(0.035, 0.04, 1.15, 6).translate(0, 0.575, 0), steel], mhead: [new THREE.BoxGeometry(0.17, 0.3, 0.13).translate(0, 1.3, 0), meterMat],
    };
    const IM = {};
    for (const k of Object.keys(lists)) { const L = lists[k]; if (!L.length) continue; const im = new THREE.InstancedMesh(G[k][0], G[k][1], L.length); L.forEach((m, i) => im.setMatrixAt(i, m)); im.castShadow = k !== 'plateA' && k !== 'plateB'; im.receiveShadow = false; im.computeBoundingSphere(); this.root.add(im); IM[k] = im; }
    for (const en of ents) {
      const br = { kind: en.spec === SPEC.sign ? 'sign' : en.spec === SPEC.bol ? 'bol' : en.spec === SPEC.bin ? 'bin' : 'meter', H: en.spec.H, mass: en.spec.mass, thr: en.spec.thr, loss: en.spec.loss, x: en.x, z: en.z, yaw: 0, head: null,
        refs: en.refs.map((q) => ({ im: IM[q.name], i: q.i, m: q.m })), parts: en.parts.map((q) => ({ geo: G[q.name][0], mat: G[q.name][1], m: new M4().copy(q.m).setPosition(0, 0, 0) })) };
      // the instance matrices carry the yaw; keep it in the root and use identity part matrices
      const q = new THREE.Quaternion(), pos = new V3(), sc = new V3(); en.parts[0].m.decompose(pos, q, sc); br.yaw = new THREE.Euler().setFromQuaternion(q, 'YXZ').y; br.parts.forEach((pp) => { pp.m = new M4(); });
      en.pe.br = br;
    }
    this._minorCount = ents.length;
  }
  // ------------------------------------------------------------- traffic signals with live phases
  // Japan: horizontal heads (green-amber-red, red nearest the centre line) on a kerb pole with an arm;
  // UAE: vertical heads (red on top) on the pole and at the end of the arm.
  buildSignals() {
    const H = this.signalHeads || []; if (!H.length) return;
    const tokyo = this.driveLeft, up = new THREE.Vector3(0, 1, 0);
    const poleM = [], armM = [], headM = [], lamp = [[], [], []]; // 0 red, 1 amber, 2 green
    this.sigLamps = [];
    const C = (x, y, z, yaw, sx = 1, sy = 1, sz = 1, roll = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YXZ')), new THREE.Vector3(sx, sy, sz));
    for (const h of H) {
      const yaw = Math.atan2(-h.tx, -h.tz); // head faces approaching traffic
      h.ip = poleM.length; poleM.push(C(h.x, 0, h.z, 0)); h.ihs = []; h.ils = [];
      const armYaw = Math.atan2(h.ax, h.az); h.ia = armM.length;
      armM.push(new THREE.Matrix4().compose(new THREE.Vector3(h.x + h.ax * h.reach / 2, 5.6, h.z + h.az * h.reach / 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, armYaw, 0, 'YXZ')), new THREE.Vector3(1, h.reach, 1)));
      const hx = h.x + h.ax * h.reach, hz = h.z + h.az * h.reach, lx = Math.cos(yaw), lz = -Math.sin(yaw), fx = Math.sin(yaw), fz = Math.cos(yaw);
      const heads = tokyo ? [[hx, 5.25, hz, true]] : [[hx, 5.0, hz, false], [h.x + fx * 0.25, 3.2, h.z + fz * 0.25, false]];
      for (const [x, y, z, horiz] of heads) {
        h.ihs.push(headM.length); headM.push(C(x, y, z, yaw, horiz ? 1.3 : 0.42, horiz ? 0.42 : 1.3, 0.32));
        const dirToCentre = Math.sign(h.ax * lx + h.az * lz) || 1;
        for (let c = 0; c < 3; c++) {
          const o = (1 - c) * 0.4; // red 0.4, amber 0, green -0.4
          const px = horiz ? x + lx * o * dirToCentre + fx * 0.17 : x + fx * 0.17, py = horiz ? y : y + o, pz = horiz ? z + lz * o * dirToCentre + fz * 0.17 : z + fz * 0.17;
          h.ils.push([c, lamp[c].length]); lamp[c].push(C(px, py, pz, yaw));
        }
        this.sigLamps.push(h);
      }
    }
    const dark = new THREE.MeshStandardMaterial({ color: tokyo ? 0x8a8c8e : 0x2a2c2e, roughness: 0.5, metalness: 0.6 });
    const add = (g, M, mat) => { const im = new THREE.InstancedMesh(g, mat, M.length); M.forEach((m, i) => im.setMatrixAt(i, m)); im.castShadow = true; this.root.add(im); return im; };
    const poleG = new THREE.CylinderGeometry(0.1, 0.13, 5.8, 10).translate(0, 2.9, 0), armG = new THREE.CylinderGeometry(0.07, 0.07, 1, 8), headG = new THREE.BoxGeometry(1, 1, 1);
    const headMat = new THREE.MeshStandardMaterial({ color: tokyo ? 0x9a9c9e : 0x1a1a1c, roughness: 0.5, metalness: 0.4 });
    const pIM = add(poleG, poleM, dark), aIM = add(armG, armM, dark), hIM = add(headG, headM, headMat);
    const lg = new THREE.CircleGeometry(0.14, 14);
    this.lampMeshes = lamp.map((M) => { const im = add(lg, M, new THREE.MeshBasicMaterial({ color: 0xffffff })); im.castShadow = false; for (let i = 0; i < M.length; i++) im.setColorAt(i, new THREE.Color(0.05, 0.05, 0.05)); return im; });
    // breakable: every signal pole (pole + arm + heads) can be knocked over
    for (const h of H) {
      if (!h.pe) continue;
      const yaw0 = Math.atan2(h.ax, h.az), loc = new THREE.Matrix4().makeRotationY(-yaw0).multiply(new THREE.Matrix4().makeTranslation(-h.x, 0, -h.z));
      const L = (M) => loc.clone().multiply(M);
      const refs = [{ im: pIM, i: h.ip, m: poleM[h.ip] }, { im: aIM, i: h.ia, m: armM[h.ia] }];
      const parts = [{ geo: poleG, mat: dark, m: L(poleM[h.ip]) }, { geo: armG, mat: dark, m: L(armM[h.ia]) }];
      for (const i of h.ihs) { refs.push({ im: hIM, i, m: headM[i] }); parts.push({ geo: headG, mat: headMat, m: L(headM[i]) }); }
      for (const [c, i] of h.ils) refs.push({ im: this.lampMeshes[c], i, m: lamp[c][i] });
      h.pe.br = { kind: 'signal', H: 5.8, mass: 150, thr: 8.5, loss: 0.24, x: h.x, z: h.z, yaw: yaw0, head: null, refs, parts };
    }
    this._sigT = 0;
  }
  updateSignals() {
    if (!this.lampMeshes) return;
    const on = [new THREE.Color(9, 0.35, 0.2), new THREE.Color(9, 4.2, 0.2), this.driveLeft ? new THREE.Color(0.2, 6, 5) : new THREE.Color(0.3, 8, 1.2)], off = new THREE.Color(0.04, 0.04, 0.045);
    this.sigLamps.forEach((h, i) => {
      const into = h.e.b === h.n.i ? 1 : -1, st = this.signalFor(h.n.i, h.e, into), idx = st === 'red' ? 0 : st === 'amber' ? 1 : 2;
      for (let c = 0; c < 3; c++) this.lampMeshes[c].setColorAt(i, c === idx ? on[c] : off);
    });
    for (const m of this.lampMeshes) m.instanceColor.needsUpdate = true;
  }
  // ------------------------------------------------------------- overhead direction signs
  buildGantries() {
    const tokyo = this.driveLeft, r = this.rng;
    const mk = (lines) => this.signTex(1024, 384, (x, w, h) => {
      x.fillStyle = tokyo ? '#1d4fa0' : '#0f6b3a'; x.fillRect(0, 0, w, h); x.strokeStyle = '#fff'; x.lineWidth = 10; x.strokeRect(14, 14, w - 28, h - 28);
      x.fillStyle = '#fff'; x.textBaseline = 'middle';
      lines.forEach((ln, i) => {
        const y = 85 + i * 105;
        x.font = `bold 62px ${tokyo ? '"Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", sans-serif' : '"Noto Kufi Arabic", Tahoma, sans-serif'}`; x.textAlign = tokyo ? 'left' : 'right'; x.fillText(ln[0], tokyo ? 120 : w - 60, y - 14);
        x.font = 'bold 38px Arial, sans-serif'; x.textAlign = tokyo ? 'left' : 'left'; x.fillText(ln[1], tokyo ? 120 : 60, y + (tokyo ? 30 : -14));
        x.beginPath(); const ax = tokyo ? 70 : w / 2, dir = ln[2]; x.save(); x.translate(ax, y); x.rotate(dir); x.moveTo(0, -30); x.lineTo(18, -4); x.lineTo(6, -4); x.lineTo(6, 28); x.lineTo(-6, 28); x.lineTo(-6, -4); x.lineTo(-18, -4); x.closePath(); x.fill(); x.restore();
      });
    });
    const variants = tokyo
      ? [[['渋谷駅', 'Shibuya Sta.', 0], ['表参道', 'Omotesando', Math.PI / 2], ['恵比寿', 'Ebisu', -Math.PI / 2]], [['新宿', 'Shinjuku', 0], ['六本木', 'Roppongi', Math.PI / 2], ['代官山', 'Daikanyama', -Math.PI / 2]]]
      : [[['أبو ظبي', 'Abu Dhabi', 0], ['برج خليفة', 'Burj Khalifa', Math.PI / 2], ['دبي مول', 'Dubai Mall', -Math.PI / 2]], [['ديرة', 'Deira', 0], ['شارع الشيخ زايد', 'Sheikh Zayed Rd', Math.PI / 2], ['الخليج التجاري', 'Business Bay', -Math.PI / 2]]];
    const mats = variants.map((v) => new THREE.MeshStandardMaterial({ map: mk(v), roughness: 0.45, metalness: 0.1, emissiveMap: null, side: THREE.FrontSide }));
    const postMat = new THREE.MeshStandardMaterial({ color: 0x8e9296, metalness: 0.7, roughness: 0.4 });
    let n = 0;
    for (const e of this.edges) {
      if (!/trunk|primary|motorway/.test(e.t) || e.len < 90 || n > (tokyo ? 10 : 18)) continue;
      for (const dir of e.lb === 0 ? [1] : [1, -1]) {
        if ((dir > 0 ? e.lf : e.lb) === 0) continue;
        const sd = dir > 0 ? e.len * 0.5 : e.len * 0.5 + 8, q = this.lanePoint(e, dir, 0, sd);
        const p = sampleAt(e.pts, e.cum, dir > 0 ? sd : e.len - sd), tx = p.tx * dir, tz = p.tz * dir, side = this.driveLeft ? -1 : 1;
        const nx = -tz * side, nz = tx * side; // towards our kerb
        const half = e.lb === 0 ? e.w / 2 : e.w / 4, cx = e.lb === 0 ? p.x : p.x + nx * e.w / 4, cz = e.lb === 0 ? p.z : p.z + nz * e.w / 4;
        const span = half + 1.2;
        for (const sg of [-1, 1]) { const px = cx + nx * span * sg, pz = cz + nz * span * sg; if (this.roadDist(px, pz) < -0.3 && e.lb !== 0 && sg < 0) continue; const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 7.6, 10), postMat); post.position.set(px, 3.8, pz); this.root.add(post); this.poles.push({ x: px, z: pz, r: 0.35 }); }
        const beam = new THREE.Mesh(new THREE.BoxGeometry(span * 2 + 0.6, 0.5, 0.5), postMat); beam.position.set(cx, 7.2, cz); beam.rotation.y = Math.atan2(nx, nz) - Math.PI / 2; this.root.add(beam);
        const sw = Math.min(span * 1.6, 9), sign = new THREE.Mesh(new THREE.PlaneGeometry(sw, sw * 0.375), mats[n % mats.length]);
        sign.position.set(cx - tx * 0.3, 7.2 - 0.2, cz - tz * 0.3); sign.rotation.y = Math.atan2(-tx, -tz); this.root.add(sign);
        const back = new THREE.Mesh(new THREE.PlaneGeometry(sw, sw * 0.375), postMat); back.position.copy(sign.position).add(new THREE.Vector3(tx * 0.05, 0, tz * 0.05)); back.rotation.y = Math.atan2(tx, tz); this.root.add(back);
        n++;
      }
    }
  }
  // ------------------------------------------------------------- Tokyo utility poles + sagging wires
  buildPowerLines() {
    const r = this.rng, poleM = [], armM = [], canM = [], wire = [];
    const C = (x, y, z, yaw) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
    for (const e of this.edges) {
      if (e.w > 9 || e.len < 40) continue;
      const sg = e.k % 2 ? 1 : -1, off = e.w / 2 + 0.5, tops = [];
      for (let s = 6; s < e.len - 4; s += 28 + r() * 6) {
        const p = sampleAt(e.pts, e.cum, s), x = p.x - p.tz * off * sg, z = p.z + p.tx * off * sg;
        if (this.nearRoadCentre(x, z, e)) { tops.push(null); continue; }
        const yaw = Math.atan2(p.tx, p.tz);
        poleM.push(C(x, 0, z, yaw)); armM.push(C(x, 9.2, z, yaw)); armM.push(C(x, 8.2, z, yaw)); if (r() < 0.35) canM.push(C(x - p.tz * sg * 0.45, 7.0, z + p.tx * sg * 0.45, yaw));
        this.poles.push({ x, z, r: 0.22 });
        tops.push({ x, z, lx: -p.tz, lz: p.tx });
      }
      for (let i = 0; i < tops.length - 1; i++) {
        const a = tops[i], b = tops[i + 1]; if (!a || !b) continue;
        for (const [o, y] of [[-0.9, 9.3], [0, 9.3], [0.9, 9.3], [-0.6, 8.3], [0.6, 8.3], [0, 6.2]]) {
          const ax = a.x + a.lx * o, az = a.z + a.lz * o, bx = b.x + b.lx * o, bz = b.z + b.lz * o, L = Math.hypot(bx - ax, bz - az), sag = 0.012 * L + 0.15;
          let px = ax, py = y, pz = az;
          for (let k = 1; k <= 8; k++) { const t = k / 8, nx = ax + (bx - ax) * t, nz = az + (bz - az) * t, ny = y - sag * 4 * t * (1 - t); wire.push(px, py, pz, nx, ny, nz); px = nx; py = ny; pz = nz; }
        }
      }
    }
    const conc = new THREE.MeshStandardMaterial({ color: 0x9c9890, roughness: 0.9, map: this.assets.roofTex });
    const add = (g, M, mat) => { if (!M.length) return; chunked(this.root, g, mat, M); return; const im = new THREE.InstancedMesh(g, mat, M.length); M.forEach((m, i) => im.setMatrixAt(i, m)); im.castShadow = true; this.root.add(im); };
    add(new THREE.CylinderGeometry(0.14, 0.2, 10.5, 8).translate(0, 5.25, 0), poleM, conc);
    add(new THREE.BoxGeometry(2.2, 0.12, 0.12), armM, new THREE.MeshStandardMaterial({ color: 0x55585c, metalness: 0.6, roughness: 0.5 }));
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.9, 10), canM, new THREE.MeshStandardMaterial({ color: 0x6e7276, metalness: 0.5, roughness: 0.5 }));
    if (wire.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3)); this.root.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x0c0c0e }))); }
  }
  // ------------------------------------------------------------- pedestrians (instanced, animated)
  buildPeds() {
    const r = this.rng, Q = this.quality, n = Math.min(Q && Q.traffic ? Q.traffic * 7 : 140, 220);
    // body parts (instanced): tapered torso + hips, head, hair/headwear, arms and legs that swing from shoulder/hip pivots
    const lathe = (pts, seg = 10) => new THREE.LatheGeometry(pts.map(([r0, y]) => new THREE.Vector2(r0, y)), seg);
    // CP4 peds: smoother lathed bodies, two-tone parts via a per-vertex mask + per-instance second colour
    // (torso: jacket/top over trousers at the hips; arms: sleeves + skin hands; legs: trousers + shoes)
    const masked = (parts) => { // parts: [geometry, mask]
      const pos = [], nor = [], m = [];
      for (const [g, k] of parts) { g.computeVertexNormals(); const gg = g.index ? g.toNonIndexed() : g; pos.push(...gg.attributes.position.array); nor.push(...gg.attributes.normal.array); for (let i = 0; i < gg.attributes.position.count; i++) m.push(k); }
      const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setAttribute('aMask', new THREE.Float32BufferAttribute(m, 1)); return out; // smooth (per-part) normals
    };
    const torso = masked([
      [lathe([[0.001, 0.84], [0.14, 0.85], [0.165, 0.92], [0.17, 1.0]], 16).scale(1, 1, 0.64), 1],                                   // hips / belt (trouser colour)
      [lathe([[0.17, 1.0], [0.165, 1.08], [0.158, 1.18], [0.172, 1.28], [0.198, 1.37], [0.205, 1.42], [0.17, 1.47], [0.09, 1.51], [0.001, 1.51]], 16).scale(1, 1, 0.6), 0],
      [new THREE.SphereGeometry(0.06, 8, 6).scale(1.1, 0.8, 1).translate(-0.19, 1.43, 0), 0], [new THREE.SphereGeometry(0.06, 8, 6).scale(1.1, 0.8, 1).translate(0.19, 1.43, 0), 0], // shoulders
    ]);
    const head = mergeGeos([new THREE.SphereGeometry(0.105, 16, 12).scale(0.9, 1.12, 0.98).translate(0, 1.67, 0), new THREE.CylinderGeometry(0.042, 0.05, 0.1, 10).translate(0, 1.55, 0),
      new THREE.SphereGeometry(0.03, 6, 5).scale(0.6, 1, 1).translate(0, 1.66, 0.1)], true); // nose (keeps smooth normals)
    const hair = new THREE.SphereGeometry(0.113, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(0.94, 1.1, 1.04).translate(0, 1.685, -0.012);
    const arm = masked([[new THREE.CylinderGeometry(0.05, 0.04, 0.6, 10).translate(0, -0.3, 0), 0], [new THREE.CylinderGeometry(0.041, 0.034, 0.05, 10).translate(0, -0.62, 0), 1],
      [new THREE.SphereGeometry(0.04, 8, 6).scale(0.8, 1.25, 0.55).translate(0, -0.68, 0.005), 1]]);
    const leg = masked([[new THREE.CylinderGeometry(0.078, 0.052, 0.8, 10).translate(0, -0.4, 0), 0], [new THREE.CylinderGeometry(0.05, 0.048, 0.04, 10).translate(0, -0.82, 0), 1],
      [new THREE.BoxGeometry(0.1, 0.07, 0.26).translate(0, -0.86, 0.05), 1]]);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = 'attribute float aMask;\nattribute vec3 aCol2;\n' + sh.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n vColor.rgb = mix(vColor.rgb, aCol2, aMask);\n#endif');
    };
    for (const g of [torso, arm, leg]) g.setAttribute('aCol2', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3));
    for (const g of [head, hair]) { g.setAttribute('aMask', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count), 1)); g.setAttribute('aCol2', new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3)); }
    const mk = (g) => { const im = new THREE.InstancedMesh(g, mat, n); im.castShadow = true; im.frustumCulled = false; this.root.add(im); return im; };
    // CP4: rain in Shibuya -> umbrellas (clear vinyl convenience-store ones, black, navy) on ~55% of pedestrians
    if (this.build.wet > 0) {
      const ug = mergeGeos([new THREE.ConeGeometry(0.52, 0.22, 10, 1, true).translate(0.0, 2.02, 0.0), new THREE.CylinderGeometry(0.008, 0.008, 0.95, 5).translate(0, 1.55, 0), new THREE.SphereGeometry(0.02, 5, 4).translate(0, 2.14, 0)], false); ug.computeVertexNormals();
      this.umbMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25, metalness: 0.0, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false });
      this.umb = new THREE.InstancedMesh(ug, this.umbMat, n); this.umb.frustumCulled = false; this.umb.renderOrder = 4; this.root.add(this.umb);
      const uc = [0xf4f6f8, 0xf4f6f8, 0xeef2f6, 0x15161a, 0x1c2a48, 0x6a1820];
      for (let i = 0; i < n; i++) this.umb.setColorAt(i, new THREE.Color(uc[(r() * uc.length) | 0]));
      this.umbOn = Array.from({ length: n }, () => r() < 0.55);
    }
    this.peds = { list: [], torso: mk(torso), head: mk(head), hair: mk(hair), armL: mk(arm), armR: mk(arm), legL: mk(leg), legR: mk(leg) };
    const cloth = this.driveLeft ? [0x1a1a1c, 0x2b2d33, 0xe8e6e0, 0x5a6470, 0x3a2e28, 0x8c1c24, 0x223a5e, 0xc8b89a, 0x6b4e3a, 0xd8d2c4] : [0xf2f2ee, 0x101012, 0x1a1a1c, 0xc8b89a, 0x2a3d5c, 0x7a1e2a, 0xe0dccf, 0x5a6470];
    const skin = this.driveLeft ? [0xe8c8a8, 0xdcb594, 0xf0d2b6] : [0xc89a72, 0x9a6a48, 0xe0b894, 0x6e4a32, 0xe8c8a8];
    const hairC = [0x111111, 0x1c1610, 0x2a1e14, 0x3a2a1c, 0x6a5038];
    for (let i = 0; i < n; i++) {
      const p = { e: null, s: 0, sg: 1, f: 0, v: 1.1 + r() * 0.6, dir: r() < 0.5 ? 1 : -1, ph: r() * 6.28, x: 0, z: 0, h: 0, cross: null, dodge: 0, sc: 0.9 + r() * 0.17 };
      let top = cloth[(r() * cloth.length) | 0], legs = r() < 0.6 ? 0x1c1d22 : cloth[(r() * cloth.length) | 0], hc = hairC[(r() * hairC.length) | 0];
      if (!this.driveLeft && r() < 0.3) { top = legs = hc = 0xf6f6f2; } // kandura + ghutra
      else if (!this.driveLeft && r() < 0.15) { top = legs = hc = 0x0c0c0e; } // abaya + shayla
      const C = (h) => new THREE.Color(h);
      this.peds.torso.setColorAt(i, C(top)); this.peds.armL.setColorAt(i, C(top)); this.peds.armR.setColorAt(i, C(top));
      this.peds.head.setColorAt(i, C(skin[(r() * skin.length) | 0])); this.peds.hair.setColorAt(i, C(hc));
      this.peds.legL.setColorAt(i, C(legs)); this.peds.legR.setColorAt(i, C(legs));
      const sk = C(this.peds.head.instanceColor ? new THREE.Color().fromArray(this.peds.head.instanceColor.array, i * 3).getHex() : 0xe0b894);
      const shoe = C([0x0e0e10, 0x2a1c14, 0xe8e8e4, 0x1c1c22][(r() * 4) | 0]);
      torso.attributes.aCol2.setXYZ(i, ...C(top === legs ? top : legs).toArray()); arm.attributes.aCol2.setXYZ(i, ...sk.toArray()); leg.attributes.aCol2.setXYZ(i, ...shoe.toArray());
      this.peds.list.push(p);
    }
    const walkable = this.edges.filter((e) => e.len > 15 && e.w > 5);
    this.pedWalkable = walkable;
    // scramble crowd: corners of the Shibuya crossing
    if (this.scramble) {
      const c = this.scramble, corners = [];
      for (const k of c.e) { const e = this.edges[k], at = e.a === c.i ? 0 : e.len; const q = sampleAt(e.pts, e.cum, e.a === c.i ? Math.min(e.len, c.r + 3) : Math.max(0, e.len - c.r - 3)); for (const sg of [1, -1]) corners.push([q.x - q.tz * (e.w / 2 + 1.6) * sg, q.z + q.tx * (e.w / 2 + 1.6) * sg]); }
      this.scrambleCorners = corners;
    }
    for (const t of Object.values(this.peds)) if (t.isInstancedMesh) t.instanceColor.needsUpdate = true;
  }
  placePed(p, cx, cz) {
    const r = Math.random, W = this.pedWalkable;
    if (this.scrambleCorners && Math.hypot(cx - this.scramble.x, cz - this.scramble.z) < 250 && r() < 0.45) {
      const C = this.scrambleCorners, a = C[(r() * C.length) | 0]; p.cross = { a, b: C[(r() * C.length) | 0], t: 0, wait: true }; p.x = a[0] + (r() - 0.5) * 3; p.z = a[1] + (r() - 0.5) * 3; p.e = null; return true;
    }
    for (let k = 0; k < 12; k++) {
      const e = W[(r() * W.length) | 0], s = r() * e.len, q = sampleAt(e.pts, e.cum, s);
      if (Math.hypot(q.x - cx, q.z - cz) > 130 || Math.hypot(q.x - cx, q.z - cz) < 15) continue;
      const sg = e.lb === 0 ? (this.driveLeft ? -1 : 1) : (r() < 0.5 ? 1 : -1), f = 0.6 + r() * 1.4, off = (e.w / 2 + 0.24 + f) * sg;
      if (this.roadDist(q.x - q.tz * off, q.z + q.tx * off) < 0.3 || this.inJunction(q.x - q.tz * off, q.z + q.tx * off, 0.5)) continue;
      p.e = e; p.s = s; p.sg = sg; p.f = f; p.cross = null; return true;
    }
    return false;
  }
  updatePeds(dt, focus, cars) {
    const P = this.peds; if (!P || !focus) return; this._pf = ((this._pf || 0) + 1) % 6;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc3 = new THREE.Vector3(1, 1, 1), up3 = new THREE.Vector3(0, 1, 0), eu = new THREE.Euler();
    const scr = this.scramble ? ((this.time + this.scramble.sigOff) % 34) : -1, walkPhase = scr >= 26;
    // CP4: spatial hash of last positions so pedestrians step around each other instead of walking through
    const grid = new Map(), key = (x, z) => ((Math.floor(x / 1.2) * 73856093) ^ (Math.floor(z / 1.2) * 19349663));
    P.list.forEach((p, i) => { if (p.e || p.cross) { const k = key(p.x, p.z); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); } });
    P.list.forEach((p, i) => {
      if ((!p.e && !p.cross) || Math.hypot(p.x - focus.x, p.z - focus.z) > (p.cross ? 260 : 150)) { if (!this.placePed(p, focus.x, focus.z)) { p.e = null; p.cross = null; } }
      let moving = true, nx = p.x, nz = p.z;
      if (p.cross) {
        const c = p.cross;
        if (c.wait) { moving = false; if (walkPhase) c.wait = false; }
        else { const L = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]) || 1; c.t += p.v * 1.2 * dt / L; nx = c.a[0] + (c.b[0] - c.a[0]) * Math.min(1, c.t) + Math.sin(i) * 1.2; nz = c.a[1] + (c.b[1] - c.a[1]) * Math.min(1, c.t) + Math.cos(i) * 1.2; if (c.t >= 1) { c.a = c.b; c.b = this.scrambleCorners[(Math.random() * this.scrambleCorners.length) | 0]; c.t = 0; c.wait = true; } }
      } else if (p.e) {
        const sA = Math.min(p.e.len / 2, this.nodes[p.e.a].r + 3), sB = Math.max(p.e.len / 2, p.e.len - this.nodes[p.e.b].r - 3); p.s += p.v * p.dir * dt; if (p.s < sA || p.s > sB) { p.dir = -p.dir; p.s = clamp(p.s, sA, sB); }
        const a = sampleAt(p.e.pts, p.e.cum, p.s), off = (p.e.w / 2 + 0.24 + p.f) * p.sg; nx = a.x - a.tz * off; nz = a.z + a.tx * off; if ((i + this._pf) % 6 === 0 && this.inJunction(nx, nz, 0.3)) { p.dir = -p.dir; p.s += p.v * p.dir * dt * 2; }
      } else { m.makeTranslation(0, -60, 0); for (const t of [P.torso, P.head, P.hair, P.armL, P.armR, P.legL, P.legR]) t.setMatrixAt(i, m); if (this.umb) this.umb.setMatrixAt(i, m); return; }
      for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) { const a = grid.get(key(nx + gx * 1.2, nz + gz * 1.2)); if (!a) continue;
        for (const j of a) { if (j === i) continue; const o = P.list[j], dx = nx - o.x, dz = nz - o.z, d = Math.hypot(dx, dz);
          if (d < 0.62 && d > 1e-4) { const k = (0.62 - d) * 0.5; nx += dx / d * k; nz += dz / d * k; if (p.e) p.f = clamp(p.f + (i & 1 ? 0.9 : -0.9) * dt, 0.35, 3.2); } } }
      // dodge the player's car
      for (const c of cars) { const dx = nx - c.x, dz = nz - c.z, d = Math.hypot(dx, dz); if (d < 4.5 && c.speed > 2) { p.dodge = 0.6; nx += dx / (d || 1) * 3.5 * dt * 4; nz += dz / (d || 1) * 3.5 * dt * 4; if (p.e) p.f = clamp(p.f + 0.15, 0.4, 3.2); } else if (d < 2.9) { nx = c.x + dx / (d || 1) * 2.9; nz = c.z + dz / (d || 1) * 2.9; } }
      const mdx = nx - p.x, mdz = nz - p.z, sp = Math.hypot(mdx, mdz) / Math.max(dt, 1e-4);
      if (sp > 0.05) p.h = Math.atan2(mdx, mdz);
      p.x = nx; p.z = nz; p.ph += sp * dt * 3.2;
      const sw = moving && sp > 0.1 ? Math.sin(p.ph) * 0.45 : 0, bob = Math.abs(Math.sin(p.ph)) * 0.04 * (sw ? 1 : 0), y = CURB_H * (p.cross ? 0.2 : 1) + bob;
      const S = p.sc; sc3.set(S, S, S);
      q.setFromAxisAngle(up3, p.h); v.set(p.x, y, p.z); m.compose(v, q, sc3); P.torso.setMatrixAt(i, m); P.head.setMatrixAt(i, m); P.hair.setMatrixAt(i, m);
      if (this.umb) { if (this.umbOn[i]) { const ux = Math.cos(p.h) * -0.12, uz = -Math.sin(p.h) * -0.12; v.set(p.x + ux, y, p.z + uz); m.compose(v, q, sc3); } else m.makeScale(0, 0, 0); this.umb.setMatrixAt(i, m); }
      const lx = Math.cos(p.h), lz = -Math.sin(p.h);
      for (const [leg, sd] of [[P.legL, 1], [P.legR, -1]]) { eu.set(sw * sd, p.h, 0, 'YXZ'); q.setFromEuler(eu); v.set(p.x + lx * 0.09 * sd * S, y + 0.88 * S, p.z + lz * 0.09 * sd * S); m.compose(v, q, sc3); leg.setMatrixAt(i, m); }
      for (const [armM, sd] of [[P.armL, 1], [P.armR, -1]]) { eu.set(-sw * sd * 0.8, p.h, 0.08 * sd, 'YXZ'); q.setFromEuler(eu); v.set(p.x + lx * 0.215 * sd * S, y + 1.42 * S, p.z + lz * 0.215 * sd * S); m.compose(v, q, sc3); armM.setMatrixAt(i, m); }
    });
    for (const t of [P.torso, P.head, P.hair, P.armL, P.armR, P.legL, P.legR]) t.instanceMatrix.needsUpdate = true;
    if (this.umb) this.umb.instanceMatrix.needsUpdate = true;
  }
  // ------------------------------------------------------------- signage
  buildSigns() {
    const r = this.rng, b = this.build, tokyo = this.driveLeft, A = this.assets;
    const S = newArr(), BB = newArr(), SC = newArr(), LB = newArr(), GL = newArr();
    let boards = 0;
    // CP7 phone neon glow (no bloom pass on phones): a soft additive halo quad behind every lit sign, tinted per sign
    const glowOn = b.night && !!(this.quality && this.quality.direct);
    const neon = [[1, 0.25, 0.55], [0.25, 0.85, 1], [1, 0.75, 0.25], [1, 0.95, 0.9], [0.7, 0.4, 1], [1, 0.35, 0.25]];
    const glow = (P, n, k = 1.7, push = 0.06) => { if (!glowOn) return; const c = [0, 1, 2].map((i) => (P[0][i] + P[1][i] + P[2][i] + P[3][i]) / 4), col = neon[(r() * neon.length) | 0].map((v) => v * (0.75 + r() * 0.25));
      const Q = P.map((p) => [c[0] + (p[0] - c[0]) * k + n[0] * push, c[1] + (p[1] - c[1]) * (1 + (k - 1) * 0.8) + n[1] * push, c[2] + (p[2] - c[2]) * k + n[2] * push]);
      quadT(GL, Q[0], Q[1], Q[2], Q[3], n, [0, 0], [1, 0], [1, 1], [0, 1], col); };
    const blade = (f, t, y0, w, h, cell) => { // plane perpendicular to the facade, sticking out over the pavement
      const u0 = (cell % JP_SIGN_COLS) / JP_SIGN_COLS, v1 = 1 - Math.floor(cell / JP_SIGN_COLS) / JP_SIGN_ROWS, v0 = v1 - 1 / JP_SIGN_ROWS, u1 = u0 + 1 / JP_SIGN_COLS;
      const dx = (f.bx - f.ax) / f.L, dz = (f.bz - f.az) / f.L, px = f.ax + dx * t, pz = f.az + dz * t;
      const a = [px + f.nx * 0.3, pz + f.nz * 0.3], c = [px + f.nx * (0.3 + w), pz + f.nz * (0.3 + w)];
      quadT(S, [a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], y0 + h, c[1]], [a[0], y0 + h, a[1]], [dx, 0, dz], [u0, v0], [u1, v0], [u1, v1], [u0, v1], [1, 1, 1]);
      glow([[a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], y0 + h, c[1]], [a[0], y0 + h, a[1]]], [dx, 0, dz], 1.45, -0.02);
      quadT(S, [c[0], y0, c[1]], [a[0], y0, a[1]], [a[0], y0 + h, a[1]], [c[0], y0 + h, c[1]], [-dx, 0, -dz], [u0, v0], [u1, v0], [u1, v1], [u0, v1], [1, 1, 1]);
      box(this.geo.trim, px + f.nx * 0.05 - 0.05, y0 + h - 0.1, pz + f.nz * 0.05 - 0.05, px + f.nx * (0.35 + w) + 0.05, y0 + h + 0.05, pz + f.nz * (0.35 + w) + 0.05);
    };
    const flat = (arr, f, t0, t1, y0, y1, uv, off = 0.12) => {
      const dx = (f.bx - f.ax) / f.L, dz = (f.bz - f.az) / f.L, ox = f.nx * off, oz = f.nz * off;
      const p0 = [f.ax + dx * t0 + ox, f.az + dz * t0 + oz], p1 = [f.ax + dx * t1 + ox, f.az + dz * t1 + oz];
      // facade edges run a->b with the outward normal on the right; text must read left->right from outside
      quadT(arr, [p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]], [f.nx, 0, f.nz], [uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]], [uv[0], uv[3]], [1, 1, 1]);
      if (arr !== SC) glow([[p0[0], y0, p0[1]], [p1[0], y0, p1[1]], [p1[0], y1, p1[1]], [p0[0], y1, p0[1]]], [f.nx, 0, f.nz], arr === BB ? 1.25 : 1.6, -off * 0.6);
    };
    const screens = [];
    for (const f of this.facadeEdges) {
      const mx = (f.ax + f.bx) / 2 + f.nx * 5, mz = (f.az + f.bz) / 2 + f.nz * 5;
      const rd = this.roadDist(mx, mz); if (rd > 6) continue; // only street-facing facades
      if (tokyo && f.h > 9 && f.h < 70 && r() < 0.6) {
        // stacked per-floor lightbox signs at one end of the facade (the zakkyo-building look)
        const end = r() < 0.5 ? 0.6 : f.L - 3.6, floors = Math.min(9, Math.floor((f.h - 5) / 3.6));
        for (let fl = 1; fl < floors; fl++) { const cell = (r() * 64) | 0, u0 = (cell % 8) / 8, v0 = 1 - (Math.floor(cell / 8) + 1) / 8; flat(LB, f, end, end + 3, 5.2 + fl * 3.6 - 3.0, 5.2 + fl * 3.6 - 2.25, [u0, v0, u0 + 0.125, v0 + 0.125], 0.18); }
      }
      if (tokyo) {
        // vertical tategaki blade signs stacked up the facade (the Shibuya look)
        const n = Math.floor(f.L / 6);
        for (let k = 0; k < n; k++) if (r() < 0.55) {
          const t = 2.5 + k * 6 + r() * 2; if (t > f.L - 1.5) break;
          const h = Math.min(f.h - 6, 3.5 + r() * 6); if (h < 2.5) continue;
          blade(f, t, 5.4 + r() * 1.5, 0.9 + r() * 0.3, h, (r() * JP_SIGN_COLS * JP_SIGN_ROWS) | 0);
        }
        if (this.scramble && f.h > 18 && f.L > 14) { const d = Math.hypot(mx - this.scramble.x, mz - this.scramble.z); const facing = ((this.scramble.x - mx) * f.nx + (this.scramble.z - mz) * f.nz) / d; if (d < 110 && facing > 0.55) screens.push({ f, d }); }
      } else {
        // bilingual shop boards above storefronts on low/mid podiums
        if (f.h < 45 && f.L > 8) for (let t = 1; t < f.L - 7; t += 9 + r() * 4) if (r() < 0.6) { const cell = (r() * 8) | 0, u0 = (cell % 2) / 2, v1 = 1 - Math.floor(cell / 2) / 4; flat(S, f, t, t + 6, 5.15, 6.65, [u0, v1 - 0.25, u0 + 0.5, v1], 0.4); }
      }
      // rooftop / upper-facade billboards on tall buildings
      if (f.h > 30 && f.L > 16 && boards < 22 && r() < 0.18) { boards++; const w = Math.min(16, f.L - 4), t0 = (f.L - w) / 2, y0 = f.h - w / 2 - 3; const v0 = r() < 0.5 ? 0.5 : 0; flat(BB, f, t0, t0 + w, y0, y0 + w / 2, [0, v0, 1, v0 + 0.5], 0.3); }
    }
    // Shibuya scramble video walls (QFRONT-style) on the facades that face the crossing
    if (A.screens) {
      screens.sort((a, b) => a.d - b.d);
      this.screenSpots = [];
      screens.slice(0, 4).forEach(({ f }, i) => { const w = Math.min(24, f.L - 2), t0 = (f.L - w) / 2, y0 = Math.max(9, Math.min(f.h - w * 0.5 - 2, 14)); this.screenSpots.push({ x: (f.ax + f.bx) / 2, z: (f.az + f.bz) / 2, y: y0 + w / 4, nx: f.nx, nz: f.nz, w }); const u0 = (i % 2) / 2, v0 = 1 - (Math.floor(i / 2) + 1) / 2; flat(SC, f, t0, t0 + w, y0, y0 + w / 2, [u0, v0, u0 + 0.5, v0 + 0.5], 0.5); });
    }
    const k = b.night ? 1.6 : 1.0;
    if (S.pos.length) this.root.add(new THREE.Mesh(toGeo(S), b.night ? new THREE.MeshBasicMaterial({ map: A.signAtlas, color: new THREE.Color(k, k, k) }) : new THREE.MeshStandardMaterial({ map: A.signAtlas, roughness: 0.5, emissiveMap: A.signAtlas, emissive: 0xffffff, emissiveIntensity: 0.25 })));
    if (LB.pos.length) {
      const words = ['カラオケ', '居酒屋', '焼肉', 'ラーメン', 'バー', 'ネイル', '整体', '歯科', 'カフェ', '麻雀', '英会話', '中華', '寿司', 'スナック', '占い', '美容室', '学習塾', 'クリニック', 'ダーツ', 'ビリヤード', '焼鳥', '餃子', 'ホルモン', 'パブ', '漫画', '質屋', 'メガネ', '古着', '鍼灸', '保険', '不動産', 'ゲーム'];
      const pal = [['#ffffff', '#c8102e'], ['#ffd400', '#111111'], ['#c8102e', '#ffffff'], ['#0b3d91', '#ffffff'], ['#111111', '#ffcc00'], ['#00a651', '#ffffff'], ['#ff6a00', '#ffffff'], ['#f2f2f2', '#0b3d91']];
      const tex = this.signTex(2048, 512, (x, w, h) => { for (let i = 0; i < 64; i++) { const cx = (i % 8) * 256, cy = Math.floor(i / 8) * 64, [bg, fg] = pal[(r() * pal.length) | 0]; x.fillStyle = bg; x.fillRect(cx + 3, cy + 3, 250, 58); x.fillStyle = fg; x.font = 'bold 40px "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(words[(r() * words.length) | 0] + (r() < 0.4 ? ' ' + (2 + (r() * 7 | 0)) + 'F' : ''), cx + 128, cy + 34); } });
      const kk = b.night ? 1.25 : 0.95;
      this.root.add(new THREE.Mesh(toGeo(LB), b.night ? new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(kk, kk, kk) }) : new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.5 })));
    }
    if (BB.pos.length) { const kb = b.night ? 1.9 : 1.0; this.root.add(new THREE.Mesh(toGeo(BB), new THREE.MeshBasicMaterial({ map: A.billboards, color: new THREE.Color(kb, kb, kb) }))); }
    if (GL.pos.length) {
      const [gc, gx] = mkCanvas(64, 64), gg = gx.createRadialGradient(32, 32, 2, 32, 32, 32); gg.addColorStop(0, 'rgba(255,255,255,0.9)'); gg.addColorStop(0.35, 'rgba(255,255,255,0.45)'); gg.addColorStop(1, 'rgba(255,255,255,0)'); gx.fillStyle = gg; gx.fillRect(0, 0, 64, 64);
      const gt = new THREE.CanvasTexture(gc); gt.colorSpace = THREE.SRGBColorSpace;
      const gm = new THREE.Mesh(toGeo(GL), new THREE.MeshBasicMaterial({ map: gt, vertexColors: true, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: true }));
      gm.renderOrder = 5; gm.name = 'neonGlow'; this.root.add(gm);
    }
    if (SC.pos.length) { const ks = b.night ? 2.2 : 1.2; this.root.add(new THREE.Mesh(toGeo(SC), new THREE.MeshBasicMaterial({ map: A.screens.tex, color: new THREE.Color(ks, ks, ks) }))); this.screenTimer = 0; }
  }
  inJunction(x, z, pad = 0) {
    for (const h of this.junctionHulls || []) { const b = h.bb; if (x < b.minx - pad || x > b.maxx + pad || z < b.minz - pad || z > b.maxz + pad) continue; if (pointInPoly(x, z, h.p) || (pad && circlePoly(x, z, pad, h.p))) return true; }
    return false;
  }
  nearRoadCentre(x, z, skip) {
    // reject prop spots that land on any carriageway or junction mouth
    if (this.roadDist(x, z) < 0.35 || this.inJunction(x, z, 0.8)) return true;
    for (const n of this.nodes) if (n.r > 0 && Math.hypot(n.x - x, n.z - z) < n.r + 1.5) return true;
    if (this.data.crossings && this.scramble && Math.hypot(this.scramble.x - x, this.scramble.z - z) < 30) return true;
    return false;
  }
  foliageTex(kind) {
    const r = this.rng;
    if (kind === 'leaf') { // CP7: broadleaf cluster card (zelkova / plane tree): several sub-clumps, feathered so the card edge never shows
      const [c, x] = mkCanvas(256, 256);
      const clumps = []; for (let k = 0; k < 6; k++) { const a = r() * 6.28, d = 20 + r() * 50; clumps.push([128 + Math.cos(a) * d, 120 + Math.sin(a) * d * 0.8, 34 + r() * 22]); } clumps.push([128, 118, 52]);
      for (let i = 0; i < 900; i++) {
        const [cx, cy, cr] = clumps[(r() * clumps.length) | 0], a = r() * 6.28, d = Math.pow(r(), 0.7) * cr, px = cx + Math.cos(a) * d, py = cy + Math.sin(a) * d;
        if (Math.hypot(px - 128, py - 128) > 112) continue;
        const v = 0.45 + r() * 0.55, shade = (py - 60) / 200; // lighter on top, darker underneath
        x.fillStyle = `hsl(${88 + r() * 34},${38 + r() * 26}%,${Math.max(8, (16 + 30 * v) * (1 - shade * 0.45))}%)`;
        x.save(); x.translate(px, py); x.rotate(r() * 6.28); x.beginPath(); x.ellipse(0, 0, 5 + r() * 4, 2.6 + r() * 1.6, 0, 0, Math.PI * 2); x.fill(); x.restore();
      }
      x.strokeStyle = 'rgba(58,44,30,0.85)'; x.lineWidth = 2.4; for (let k = 0; k < 6; k++) { x.beginPath(); x.moveTo(128, 250); x.quadraticCurveTo(128 + (r() - 0.5) * 50, 170, 128 + (r() - 0.5) * 150, 80 + r() * 70); x.stroke(); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
    }
    if (kind === 'palmFar' || kind === 'treeFar') { // CP7: far impostor: whole tree painted on one card
      const [c, x] = mkCanvas(128, 256); const palm = kind === 'palmFar';
      x.strokeStyle = palm ? '#7d6a50' : '#4a3a2c'; x.lineWidth = palm ? 7 : 8; x.beginPath(); x.moveTo(64, 256); x.quadraticCurveTo(palm ? 70 : 64, 150, palm ? 70 : 64, palm ? 70 : 120); x.stroke();
      if (palm) { for (let k = 0; k < 18; k++) { const a = -Math.PI / 2 + (k / 17 - 0.5) * 3.6 + (r() - 0.5) * 0.2, L = 46 + r() * 14; x.strokeStyle = `hsl(${78 + r() * 20},${32 + r() * 16}%,${22 + r() * 12}%)`; x.lineWidth = 9; x.beginPath(); x.moveTo(70, 70); x.quadraticCurveTo(70 + Math.cos(a) * L * 0.6, 70 + Math.sin(a) * L * 0.6 - 10, 70 + Math.cos(a) * L, 70 + Math.sin(a) * L + 22); x.stroke(); } }
      else { for (let i = 0; i < 700; i++) { const a = r() * 6.28, d = Math.pow(r(), 0.6) * 52; x.fillStyle = `hsl(${90 + r() * 30},${36 + r() * 20}%,${14 + r() * 22}%)`; x.beginPath(); x.ellipse(64 + Math.cos(a) * d, 92 + Math.sin(a) * d * 0.85, 6, 4, r() * 3, 0, 6.28); x.fill(); } }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    }
    if (kind === 'palmBark') { // date-palm trunk: diamond pattern of old leaf bases
      const [c, x] = mkCanvas(64, 256); x.fillStyle = '#7a6448'; x.fillRect(0, 0, 64, 256);
      for (let y = 0; y < 256; y += 16) for (let k = 0; k < 4; k++) { const ox = k * 16 + ((y / 16) % 2) * 8; x.fillStyle = `hsl(30,${22 + r() * 12}%,${26 + r() * 14}%)`; x.beginPath(); x.moveTo(ox, y + 8); x.lineTo(ox + 8, y); x.lineTo(ox + 16, y + 8); x.lineTo(ox + 8, y + 16); x.closePath(); x.fill(); x.strokeStyle = 'rgba(30,20,10,0.6)'; x.lineWidth = 1.5; x.stroke(); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
    }
    // CP7 palm frond: solid rib with broad, overlapping leaflets (reads as a leaf, not a wire brush)
    const [c, x] = mkCanvas(128, 512);
    for (let y = 504; y > 10; y -= 5) {
      const len = 60 * Math.sin(Math.PI * (1 - y / 512) * 0.92 + 0.12), sh = 26 + r() * 12;
      for (const sd of [-1, 1]) { const l = 22 + r() * 16; x.fillStyle = `hsl(${76 + r() * 24},${34 + r() * 18}%,${l}%)`; x.beginPath(); x.moveTo(64, y + 3); x.quadraticCurveTo(64 + sd * len * 0.55, y - 8, 64 + sd * len, y - sh * 0.35 + 20); x.quadraticCurveTo(64 + sd * len * 0.5, y + 2, 64, y - 3); x.closePath(); x.fill(); }
    }
    x.strokeStyle = '#8a8350'; x.lineWidth = 4; x.beginPath(); x.moveTo(64, 512); x.lineTo(64, 4); x.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }
  buildTrees(treePts, palmPts) {
    const r = this.rng, night = this.build.night, phone = !!(this.quality && this.quality.direct);
    const a2c = !!(this.quality && this.quality.direct); // phones render with MSAA: alpha-to-coverage gives soft leaf edges
    const sets = [];
    const M = [];
    for (const [x, z] of treePts) { M.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.28), new THREE.Vector3(1, 1, 1).multiplyScalar(0.85 + r() * 0.45))); this.poles.push({ x, z, r: 0.25 }); }
    if (M.length) {
      const barkMat = new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95 });
      const parts = [new THREE.CylinderGeometry(0.11, 0.2, 3.4, 8).translate(0, 1.7, 0)];
      for (let k = 0; k < 4; k++) { const g = new THREE.CylinderGeometry(0.04, 0.09, 2.2, 5).translate(0, 1.1, 0).rotateZ(0.55 + r() * 0.3).rotateY(k * 1.57 + r() * 0.4).translate(0, 3.0, 0); parts.push(g); }
      const trunk = mergeGeos(parts); trunk.computeVertexNormals();
      const cards = [];
      for (let k = 0; k < 34; k++) {
        const u = r() * Math.PI * 2, v = Math.acos(1 - r() * 1.6), rad = 1.4 + r() * 0.7;
        const cx = Math.sin(v) * Math.cos(u) * rad * 1.2, cy = 4.6 + Math.cos(v) * rad * 0.95, cz = Math.sin(v) * Math.sin(u) * rad * 1.2;
        const g = new THREE.PlaneGeometry(1.7 + r() * 0.7, 1.7 + r() * 0.7);
        g.rotateX((r() - 0.5) * 1.2).rotateY(r() * Math.PI).translate(cx, cy, cz);
        const n = g.attributes.normal, pp = g.attributes.position; for (let i = 0; i < n.count; i++) { const dx = pp.getX(i), dy = pp.getY(i) - 4.4, dz = pp.getZ(i), l = Math.hypot(dx, dy, dz) || 1; n.setXYZ(i, dx / l, dy / l, dz / l); }
        cards.push(g);
      }
      const crown = mergeGeos(cards, true);
      const leafMat = new THREE.MeshStandardMaterial({ map: this.foliageTex('leaf'), alphaTest: 0.5, alphaToCoverage: a2c, side: THREE.DoubleSide, roughness: 0.8, color: night ? 0x8a9a88 : 0xffffff });
      const far = new THREE.PlaneGeometry(5.2, 7.4).translate(0, 3.7, 0), far2 = far.clone().rotateY(Math.PI / 2); const farG = mergeGeos([far, far2], true);
      const farMat = new THREE.MeshStandardMaterial({ map: this.foliageTex('treeFar'), alphaTest: 0.5, alphaToCoverage: a2c, side: THREE.DoubleSide, roughness: 0.9, color: night ? 0x8a9a88 : 0xffffff });
      sets.push({ M, near: [[trunk, barkMat], [crown, leafMat]], far: [farG, farMat] });
      const pit = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.04, 1.3).translate(0, CURB_H + 0.01, 0), new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.6, metalness: 0.5 }), M.length);
      M.forEach((m, i) => { const p = new THREE.Vector3().setFromMatrixPosition(m); pit.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, 0, p.z)); }); pit.receiveShadow = true; this.root.add(pit);
    }
    const P = [];
    for (const [x, z] of palmPts) { P.push(new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.28), new THREE.Vector3(1, 0.85 + r() * 0.4, 1))); this.poles.push({ x, z, r: 0.3 }); }
    if (P.length) {
      // date palm: gently curved trunk with a leaf-base bark texture (cheap geometry), 20 arched, V-folded fronds
      const trunk = new THREE.CylinderGeometry(0.22, 0.3, 7, 9, 7, true); const tp = trunk.attributes.position; for (let i = 0; i < tp.count; i++) { const y = tp.getY(i) + 3.5; tp.setXYZ(i, tp.getX(i) + Math.pow(y / 7, 2) * 0.45, y, tp.getZ(i)); } trunk.computeVertexNormals();
      const bark = this.foliageTex('palmBark'); bark.repeat.set(2, 6);
      const fr = []; const fg = new THREE.PlaneGeometry(1.7, 4.2, 2, 7); const fp = fg.attributes.position;
      for (let i = 0; i < fp.count; i++) { const v = fp.getY(i) + 2.1, xx = fp.getX(i); fp.setXYZ(i, xx, -0.095 * v * v + 0.34 * v - Math.abs(xx) * 0.35, v); } // arch + V fold along the rib
      for (let k = 0; k < 20; k++) { const tilt = k < 7 ? -0.7 : k < 14 ? -0.2 : 0.3; const g = fg.clone().rotateX(tilt + (r() - 0.5) * 0.2).rotateY(k * 2.4 + r() * 0.2).translate(0.45, 7.0, 0); fr.push(g); }
      fr.push(new THREE.SphereGeometry(0.42, 7, 5).scale(1, 1.3, 1).translate(0.45, 6.9, 0));
      const crown = mergeGeos(fr, true); crown.computeVertexNormals();
      const frondMat = new THREE.MeshStandardMaterial({ map: this.foliageTex('frond'), alphaTest: 0.45, alphaToCoverage: a2c, side: THREE.DoubleSide, roughness: 0.7, color: night ? 0x9aa48a : 0xffffff });
      const far = new THREE.PlaneGeometry(6.4, 9.6).translate(0, 4.8, 0), far2 = far.clone().rotateY(Math.PI / 2); const farG = mergeGeos([far, far2], true);
      const farMat = new THREE.MeshStandardMaterial({ map: this.foliageTex('palmFar'), alphaTest: 0.45, alphaToCoverage: a2c, side: THREE.DoubleSide, roughness: 0.85, color: night ? 0x9aa48a : 0xffffff });
      sets.push({ M: P, near: [[trunk, new THREE.MeshStandardMaterial({ map: bark, color: 0xd8cbb4, roughness: 1 })], [crown, frondMat]], far: [farG, farMat] });
    }
    // CP7 tree LOD: full trees only for the nearest ones, crossed-card impostors further out, nothing past the fog
    const capN = phone ? 140 : 320, capF = phone ? 700 : 1400;
    this.treeLOD = sets.map((S) => {
      S.pos = new Float32Array(S.M.length * 2); S.M.forEach((m, i) => { S.pos[i * 2] = m.elements[12]; S.pos[i * 2 + 1] = m.elements[14]; });
      S.nearIM = S.near.map(([g, mat], j) => { const im = new THREE.InstancedMesh(g, mat, Math.min(capN, S.M.length)); im.count = 0; im.castShadow = true; im.receiveShadow = j === 1; im.frustumCulled = false; this.root.add(im); return im; });
      S.farIM = new THREE.InstancedMesh(S.far[0], S.far[1], Math.min(capF, S.M.length)); S.farIM.count = 0; S.farIM.frustumCulled = false; S.farIM.castShadow = false; this.root.add(S.farIM);
      S.capN = capN; S.capF = capF; S.idx = new Uint32Array(S.M.length); S.d2 = new Float32Array(S.M.length); return S;
    });
    this.treeR = phone ? [70, 330] : [110, 520];
  }
  updateTrees(focus, force) {
    if (!this.treeLOD || !focus) return;
    const fx = focus.x, fz = focus.z;
    if (!force && this._trX !== undefined && Math.hypot(fx - this._trX, fz - this._trZ) < 6) return;
    this._trX = fx; this._trZ = fz;
    const [rn, rf] = this.treeR, rn2 = rn * rn, rf2 = rf * rf;
    for (const S of this.treeLOD) {
      let n = 0; const N = S.M.length;
      for (let i = 0; i < N; i++) { const dx = S.pos[i * 2] - fx, dz = S.pos[i * 2 + 1] - fz, d = dx * dx + dz * dz; if (d < rf2) { S.d2[n] = d; S.idx[n++] = i; } }
      const order = Array.from(S.idx.subarray(0, n)).map((i, k) => [S.d2[k], i]).sort((a, b) => a[0] - b[0]);
      let nn = 0, nf = 0;
      for (const [d, i] of order) {
        if (d < rn2 && nn < S.capN) { for (const im of S.nearIM) im.setMatrixAt(nn, S.M[i]); nn++; }
        else if (nf < S.capF) { S.farIM.setMatrixAt(nf++, S.M[i]); }
      }
      for (const im of S.nearIM) { im.count = nn; im.instanceMatrix.needsUpdate = true; }
      S.farIM.count = nf; S.farIM.instanceMatrix.needsUpdate = true;
    }
  }
  // ------------------------------------------------------------- objectives
  placeObjectives() {
    const sf = this.nearestEdge(...this.data.safe);
    // start: on a main road ~150 m out, facing the district's landmark (Shibuya scramble / Burj Khalifa)
    const focus = this.scramble || this.burj;
    let st = null;
    if (focus) {
      let best = -1e9;
      for (const e of this.mainEdges) {
        if (!/primary|secondary|tertiary/.test(e.t)) continue;
        for (const dir of [1, -1]) {
          if ((dir > 0 ? e.lf : e.lb) === 0) continue;
          for (let s = 8; s < e.len - 8; s += 6) {
            const q = this.lanePoint(e, dir, 0, s), dx = focus.x - q.x, dz = focus.z - q.z, d = Math.hypot(dx, dz);
            if (d < 90 || d > 260) continue;
            const dot = (dx * q.tx + dz * q.tz) / d; if (dot < 0.8) continue;
            const ahead = Math.min(e.len - (dir > 0 ? s : e.len - s), 80);
            const score = dot * 40 + ahead * 0.6 - Math.abs(d - 160) * 0.1 + (this.lineOfSight(q.x, q.z, q.x + q.tx * 60, q.z + q.tz * 60) ? 30 : 0);
            if (score > best) { best = score; st = { e, s: dir > 0 ? s : e.len - s, dir }; }
          }
        }
      }
    }
    if (!st) { st = this.nearestEdge(...this.data.start); st.dir = st.e.lf > 0 ? 1 : -1; }
    this.startEdge = st;
    const sdir = st.dir; const p = this.lanePoint(st.e, sdir, 0, sdir > 0 ? Math.min(st.e.len - 4, Math.max(4, st.s)) : Math.min(st.e.len - 4, Math.max(4, st.e.len - st.s)));
    this.startPos = { x: p.x, z: p.z, h: p.h, e: st.e };
    this.bankFront = new THREE.Vector3(p.x, 0, p.z);
    const q = sampleAt(sf.e.pts, sf.e.cum, sf.s); this.safePos = new THREE.Vector3(q.x, 0, q.z);
    // alarm strobes on the nearest facade to the start
    let best = null, bd = 1e9; for (const f of this.facadeEdges) { const mx = (f.ax + f.bx) / 2, mz = (f.az + f.bz) / 2, d = Math.hypot(mx - p.x, mz - p.z); if (d < bd) { bd = d; best = f; } }
    this.bankAlarm = best ? [new THREE.Vector3(best.ax + best.nx * 0.4, 6.5, best.az + best.nz * 0.4), new THREE.Vector3(best.bx + best.nx * 0.4, 6.5, best.bz + best.nz * 0.4)] : [];
  }

  // ------------------------------------------------------------- queries
  query(x, z, r, out) { return City.prototype.query.call(this, x, z, r, out); }
  queryPoles(x, z) { return City.prototype.queryPoles.call(this, x, z); }
  lineOfSight(x0, z0, x1, z1) {
    const minx = Math.min(x0, x1), maxx = Math.max(x0, x1), minz = Math.min(z0, z1), maxz = Math.max(z0, z1);
    const out = this._los || (this._los = []);
    this.query((x0 + x1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) / 2 + 2, out);
    for (const c of out) {
      if (c.water || c.maxx < minx || c.minx > maxx || c.maxz < minz || c.minz > maxz) continue;
      if (segPoly(x0, z0, x1, z1, c.poly) >= 0) return false;
    }
    return true;
  }
  // distance from (x,z) to the nearest carriageway edge (negative = on the road); 99 if nothing within ~12 m
  roadDist(x, z) {
    const a = this.segGrid.get(Math.floor(x / 24) + ',' + Math.floor(z / 24)); if (!a) return 99;
    let best = 99;
    for (const [ax, az, bx, bz, hw] of a) { const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1, t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1); const d = Math.hypot(x - ax - dx * t, z - az - dz * t) - hw; if (d < best) best = d; }
    return best;
  }
  onRoad(x, z) { const n = this.nearestEdge(x, z, false); return n && n.d < n.e.w / 2 + 1; }
  // minimap image
  drawMap(x, Tx, Tz, k) {
    x.fillStyle = '#121822'; x.fillRect(0, 0, x.canvas.width, x.canvas.height);
    for (const a of this.data.areas) { x.fillStyle = a.k === 'water' ? '#1d3e66' : a.k === 'park' ? '#1d3a26' : '#262c36'; poly(x, a.p, Tx, Tz); x.fill(); }
    x.lineCap = 'round'; x.lineJoin = 'round';
    for (const e of this.edges) { x.strokeStyle = /primary|trunk|motorway|secondary/.test(e.t) ? '#7a8aa4' : '#56637a'; x.lineWidth = Math.max(2, e.w * k); x.beginPath(); for (let i = 0; i < e.pts.length; i += 2) { const px = Tx(e.pts[i]), pz = Tz(e.pts[i + 1]); i ? x.lineTo(px, pz) : x.moveTo(px, pz); } x.stroke(); }
    x.fillStyle = '#2b374d'; for (const c of this.colliders) if (!c.water) { poly(x, c.poly, Tx, Tz); x.fill(); }
  }
}

function poly(x, p, Tx, Tz) { x.beginPath(); for (let i = 0; i < p.length; i += 2) i ? x.lineTo(Tx(p[i]), Tz(p[i + 1])) : x.moveTo(Tx(p[i]), Tz(p[i + 1])); x.closePath(); }
// split instances into ~160 m spatial chunks so three.js can frustum-cull them (main, shadow and reflection passes)
function chunked(root, geo, mat, M, { cast = true, recv = true, cell = 160 } = {}) {
  const buckets = new Map(), v = new THREE.Vector3();
  for (const m of M) { v.setFromMatrixPosition(m); const k = Math.floor(v.x / cell) + ',' + Math.floor(v.z / cell); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(m); }
  const out = [], refs = new Map();
  for (const list of buckets.values()) { const im = new THREE.InstancedMesh(geo, mat, list.length); list.forEach((m, i) => { im.setMatrixAt(i, m); refs.set(m, { im, i, m }); }); im.castShadow = cast; im.receiveShadow = recv; im.computeBoundingSphere(); root.add(im); out.push(im); }
  out.refs = refs; return out;
}
function hull2(P) { // monotone chain convex hull of [x,z] points
  const p = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function ring(cx, cz, r, k) { const p = []; for (let i = 0; i < k; i++) { const t = i / k * Math.PI * 2; p.push(cx + Math.cos(t) * r, cz + Math.sin(t) * r); } return ccw(p); }
function ccw(p) { let a = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1]; if (a < 0) { const q = []; for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]); return q; } return p; }
function bbox(p) { let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9; for (let i = 0; i < p.length; i += 2) { minx = Math.min(minx, p[i]); maxx = Math.max(maxx, p[i]); minz = Math.min(minz, p[i + 1]); maxz = Math.max(maxz, p[i + 1]); } return { minx, maxx, minz, maxz }; }
function fixUp(arr) { // make horizontal quads face up
  const p = arr.pos;
  for (let i = 0; i < p.length; i += 9) {
    if (arr.nor[i + 1] < 0.5) continue;
    const ax = p[i + 3] - p[i], az = p[i + 5] - p[i + 2], bx = p[i + 6] - p[i], bz = p[i + 8] - p[i + 2];
    if (az * bx - ax * bz < 0) for (const A of [p, arr.uv.length ? null : null]) { if (!A) continue; for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; } }
  }
}
function mergeGeos(list, keepNormals = false) {
  const pos = [], uv = [], nor = [];
  for (const g of list) { const gg = g.index ? g.toNonIndexed() : g; pos.push(...gg.attributes.position.array); uv.push(...gg.attributes.uv.array); if (keepNormals) nor.push(...gg.attributes.normal.array); }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (keepNormals) out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
