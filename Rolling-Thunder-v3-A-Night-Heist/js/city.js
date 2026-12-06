import * as THREE from 'three';
import { instanceModel, MOD_W, FLOOR_H, FAC_COLS, FAC_ROWS, SHOP_W, SHOP_H, NEON_CELLS } from './assets.js?v=cp7';
import { mulberry32, segAABB, clamp } from './util.js?v=cp7';

export const N = 6;              // blocks per side (inside the drivable grid)
export const BLOCK = 64;
export const ROAD = 20;
export const PITCH = BLOCK + ROAD;
export const HALF_ROAD = ROAD / 2;
export const WORLD = N * PITCH + ROAD; // 524
export const SIDEWALK = 5;
export const CURB_H = 0.18;
export const LANES = [1.9, 5.5];   // lane centre offsets from road centre line
export const roadC = (i) => i * PITCH + HALF_ROAD;
export const blockX0 = (b) => b * PITCH + ROAD;
export const CENTER = WORLD / 2;

export class City {
  constructor(scene, assets, build, quality) {
    this.scene = scene; this.assets = assets; this.build = build; this.quality = quality;
    this.rng = mulberry32(20261111);
    this.colliders = [];   // building AABBs
    this.poles = [];       // {x,z,r}
    this.lampHeads = [];   // Vector3
    this.groundGroup = new THREE.Group(); // hidden during planar reflection
    this.root = new THREE.Group();
    scene.add(this.root); this.root.add(this.groundGroup);
    this.reflUniforms = {
      tRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflOn: { value: 0 },
      uWet: { value: build.wet }, uRainT: { value: 0 }, uPuddle: { value: build.puddles }, uReflStrength: { value: build.night ? 0.75 : 0.4 },
    };
    this.blinkers = [];
    this.makeMaterials();
    this.buildRoads();
    this.buildBlocks();
    this.buildProps();
    this.finalizeBuildings();
    this.buildSigns();
    this.buildLightPools();
    this.buildGrid();
  }

  // -------------------------------------------------------------------
  makeMaterials() {
    const A = this.assets, b = this.build;
    const t = A.textures;
    const asphalt = t.asphalt.clone(); asphalt.repeat.set(1, 1); asphalt.needsUpdate = true;
    this.roadMat = new THREE.MeshStandardMaterial({
      map: t.asphalt, normalMap: t.asphaltN, roughnessMap: t.asphaltR,
      color: b.night ? 0x8c8c96 : (this.quality && this.quality.direct ? 0x56534f : 0x6a6662), roughness: 1.0, metalness: 0.0,
      normalScale: new THREE.Vector2(0.8, 0.8), envMapIntensity: b.night ? 0.45 : 0.6,
    });
    // CP6: phones get plain (un-injected) road/marking shaders: nothing custom can fail to compile and drop the road on a mobile GPU
    const plainRoad = !!(this.quality && this.quality.direct);
    if (plainRoad && b.wet) { // CP7 phone wet look with a stock shader: puddle roughness map + low roughness, so the HDR city lights and the
      // street lamps actually reflect in the asphalt (no planar reflection pass, nothing custom to compile)
      const [pc, px] = mkCanvas(256, 256), pr = mulberry32(77); px.fillStyle = 'rgb(150,150,150)'; px.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 70; i++) { const x = pr() * 256, y = pr() * 256, rr = 10 + pr() * 34, g = px.createRadialGradient(x, y, 0, x, y, rr); g.addColorStop(0, 'rgba(25,25,25,0.95)'); g.addColorStop(0.6, 'rgba(40,40,40,0.6)'); g.addColorStop(1, 'rgba(150,150,150,0)'); px.fillStyle = g; for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) { px.save(); px.translate(ox, oy); px.beginPath(); px.ellipse(x, y, rr * 1.6, rr, 0, 0, 6.28); px.fill(); px.restore(); } }
      const pt = new THREE.CanvasTexture(pc); pt.wrapS = pt.wrapT = THREE.RepeatWrapping; pt.repeat.copy(t.asphalt.repeat).multiplyScalar(0.25);
      this.roadMat.roughnessMap = pt; this.roadMat.color.setHex(0x55555e); this.roadMat.roughness = 0.62; this.roadMat.metalness = 0.12; this.roadMat.envMapIntensity = 1.25; this.roadMat.normalScale.set(0.45, 0.45);
    }
    if (!plainRoad) injectWet(this.roadMat, this.reflUniforms, true, 0.62);
    // CP5: markings stay bright when wet (no wet darkening) and carry a little emissive so they read on phones at night
    this.markMat = new THREE.MeshStandardMaterial({ color: 0xf2f0e8, roughness: b.night ? 0.45 : 0.6, metalness: 0, emissive: 0xf2f0e8, emissiveIntensity: b.night ? 0.32 : 0.14, envMapIntensity: 0.8 });
    this.yellowMat = new THREE.MeshStandardMaterial({ color: 0xf0b000, roughness: b.night ? 0.45 : 0.6, metalness: 0, emissive: 0xe8a000, emissiveIntensity: b.night ? 0.32 : 0.12 });
    if (!plainRoad) { injectWet(this.markMat, this.reflUniforms, false, 0.9); injectWet(this.yellowMat, this.reflUniforms, false, 0.9); }
    this.sidewalkMat = new THREE.MeshStandardMaterial({
      map: t.pavers, normalMap: t.paversN, roughnessMap: t.paversR, color: b.night ? 0x8e8e94 : 0xb5aca2,
      roughness: b.night ? 0.75 : 1.0, envMapIntensity: b.night ? 0.45 : 0.5,
    });
    this.curbMat = new THREE.MeshStandardMaterial({ color: b.night ? 0xb4b4bc : 0xc4c0b8, emissive: b.night ? 0x1a1a20 : 0x000000, roughness: 0.8, map: A.roofTex });
    this.facadeMats = A.facades.map((f) => new THREE.MeshStandardMaterial({
      map: f.map, emissiveMap: f.emissiveMap, emissive: 0xffffff, emissiveIntensity: b.windowEmissive,
      roughnessMap: f.orm, metalnessMap: f.orm, roughness: 1, metalness: 1, vertexColors: true,
      envMapIntensity: b.night ? 0.4 : 1.0,
    }));
    // CP4: break up the repeating atlas — each window cell (in unwrapped facade UV space, so every repeat of the
    // tile differs) is switched on/off and colour-shifted by a hash; occupancy also varies per floor band.
    this.facadeMats.forEach((m, i) => {
      const cols = A.facades[i].style === 'glass' ? 4 : 8, lit = b.night ? 0.5 : 0.14;
      m.onBeforeCompile = (sh) => {
        // daytime/albedo variety: every window cell gets its own glass tone + per-floor-band shading so tall glass towers don't read as one grid
        sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
          { vec2 c0 = floor(vMapUv * vec2(${cols}.0, 8.0)); float a1 = fract(sin(dot(c0, vec2(91.7, 17.3))) * 43758.5453); float a2 = fract(sin(floor(vMapUv.y * 8.0 / 3.0) * 7.7 + floor(vMapUv.x / 2.0) * 3.1) * 9137.7);
            diffuseColor.rgb *= (0.84 + 0.3 * a1) * (0.88 + 0.2 * a2); } `);
        sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          { vec2 cell = floor(vEmissiveMapUv * vec2(${cols}.0, 8.0));
            float h1 = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
            float h2 = fract(sin(dot(cell + 19.17, vec2(39.3468, 11.135))) * 24634.6345);
            float band = fract(sin(floor(vEmissiveMapUv.y * 8.0) * 3.7 + floor(vEmissiveMapUv.x * 0.5) * 1.3) * 9187.31);
            float on = step(h1, ${lit.toFixed(2)} * (0.55 + 0.9 * band));
            vec3 tint = h2 < 0.5 ? vec3(1.08, 0.9, 0.72) : (h2 < 0.82 ? vec3(0.95, 1.0, 1.05) : vec3(0.78, 0.92, 1.18));
            totalEmissiveRadiance *= on * (0.5 + 0.9 * h2) * tint; }`);
      };
      m.customProgramCacheKey = () => 'fac2' + cols + b.night;
    });
    this.shopMat = new THREE.MeshStandardMaterial({
      map: A.storefront.map, emissiveMap: A.storefront.emissiveMap, emissive: 0xffffff, emissiveIntensity: b.storefrontEmissive,
      roughnessMap: A.storefront.orm, metalnessMap: A.storefront.orm, roughness: 1, metalness: 1, envMapIntensity: 1.2,
    });
    this.roofMat = new THREE.MeshStandardMaterial({ map: A.roofTex, color: b.locale === 'dubai' ? 0xc4bcae : 0x77787c, roughness: 0.92 }); // Dubai: pale reflective roofs
    this.trimMat = new THREE.MeshStandardMaterial({ map: A.roofTex, color: b.night ? 0x5e6066 : 0x8d8a84, roughness: 0.75, metalness: 0.1 });
    this.stoneMat = new THREE.MeshStandardMaterial({ map: A.stoneTex, color: b.night ? 0xc8c0b0 : 0xffffff, roughness: 0.7, side: THREE.DoubleSide });
    this.redBlink = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.2, 0.1) });
    this.geo = { facade: this.facadeMats.map(() => newArr()), shop: newArr(), roof: newArr(), trim: newArr(), stone: newArr() };
  }

  // -------------------------------------------------------------------
  buildRoads() {
    const ext = 120;
    const g = new THREE.PlaneGeometry(WORLD + ext * 2, WORLD + ext * 2, 1, 1);
    g.rotateX(-Math.PI / 2); g.translate(CENTER, 0, CENTER);
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 7, pos.getZ(i) / 7);
    const road = new THREE.Mesh(g, this.roadMat);
    road.receiveShadow = true;
    this.groundGroup.add(road);
    this.road = road;

    // Markings
    const W = newArr(), Y = newArr();
    const y = 0.012;
    const strip = (arr, x0, z0, x1, z1, w) => { // along segment, width w
      const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz), nx = -dz / L * w / 2, nz = dx / L * w / 2;
      quad(arr, [x0 + nx, y, z0 + nz], [x1 + nx, y, z1 + nz], [x1 - nx, y, z1 - nz], [x0 - nx, y, z0 - nz], [0, 1, 0], 1);
    };
    for (let i = 0; i <= N; i++) {
      const c = roadC(i);
      for (let k = 0; k < N; k++) {
        const s0 = roadC(k) + HALF_ROAD, s1 = roadC(k + 1) - HALF_ROAD;
        for (const axis of [0, 1]) {
          const P = (along, off) => axis === 0 ? [c + off, along] : [along, c + off];
          // double yellow centre line
          for (const off of [-0.18, 0.18]) { const a = P(s0 + 4, off), bq = P(s1 - 4, off); strip(Y, a[0], a[1], bq[0], bq[1], 0.13); }
          // dashed lane dividers
          for (const off of [-3.7, 3.7]) for (let s = s0 + 5; s < s1 - 6; s += 9) { const a = P(s, off), bq = P(s + 3.2, off); strip(W, a[0], a[1], bq[0], bq[1], 0.14); }
          // solid edge lines
          for (const off of [-8.9, 8.9]) { const a = P(s0, off), bq = P(s1, off); strip(W, a[0], a[1], bq[0], bq[1], 0.16); }
          // crosswalks + stop lines at both ends
          for (const [end, dir] of [[s0, 1], [s1, -1]]) {
            for (let off = -8.4; off <= 8.4; off += 1.25) { const a = P(end + dir * 0.6, off), bq = P(end + dir * 3.6, off); strip(W, a[0], a[1], bq[0], bq[1], 0.6); }
            // stop line on the approaching (right-hand) half
            const side = dir === 1 ? 1 : -1; // approaching traffic toward 'end' drives on right side
            const sgn = axis === 0 ? -dir : dir;
            const a = P(end + dir * 4.6, 0.4 * sgn), bq = P(end + dir * 4.6, 8.8 * sgn); strip(W, a[0], a[1], bq[0], bq[1], 0.45);
          }
        }
      }
    }
    const wm = new THREE.Mesh(toGeo(W), this.markMat); wm.receiveShadow = true;
    const ym = new THREE.Mesh(toGeo(Y), this.yellowMat); ym.receiveShadow = true;
    this.groundGroup.add(wm, ym);
  }

  // -------------------------------------------------------------------
  buildBlocks() {
    const S = newArr(), C = newArr();
    for (let bi = -1; bi <= N; bi++) for (let bj = -1; bj <= N; bj++) {
      const x0 = blockX0(bi), z0 = blockX0(bj), x1 = x0 + BLOCK, z1 = z0 + BLOCK;
      // sidewalk slab top
      quadUV(S, [x0, CURB_H, z0], [x0, CURB_H, z1], [x1, CURB_H, z1], [x1, CURB_H, z0], [0, 1, 0], (p) => [p[0] / 2.6, p[2] / 2.6]);
      // curbs
      const sides = [[[x0, z0], [x1, z0], [0, 0, -1]], [[x1, z0], [x1, z1], [1, 0, 0]], [[x1, z1], [x0, z1], [0, 0, 1]], [[x0, z1], [x0, z0], [-1, 0, 0]]];
      for (const [a, bq, n] of sides) quadUV(C, [bq[0], 0, bq[1]], [a[0], 0, a[1]], [a[0], CURB_H, a[1]], [bq[0], CURB_H, bq[1]], n, (p) => [(p[0] + p[2]) / 2, p[1] / 2]);
      this.layoutBlock(bi, bj, x0 + SIDEWALK, z0 + SIDEWALK, x1 - SIDEWALK, z1 - SIDEWALK);
    }
    const sm = new THREE.Mesh(toGeo(S), this.sidewalkMat); sm.receiveShadow = true;
    const cm = new THREE.Mesh(toGeo(C), this.curbMat); cm.receiveShadow = true;
    this.root.add(sm, cm);
  }

  layoutBlock(bi, bj, ax0, az0, ax1, az1) {
    const r = this.rng;
    const outer = bi < 0 || bj < 0 || bi >= N || bj >= N;
    if (bi === 1 && bj === 2) return this.buildBank(ax0, az0, ax1, az1);
    if (bi === 5 && bj === 5) return this.buildSafehouse(ax0, az0, ax1, az1);
    const cx = (ax0 + ax1) / 2, cz = (az0 + az1) / 2;
    const d = Math.hypot(cx - CENTER, cz - CENTER) / (CENTER * 1.2);
    const lots = [];
    const t = r();
    const gap = 3;
    if (t < 0.28) lots.push([ax0, az0, ax1, az1]);
    else if (t < 0.66) {
      if (r() < 0.5) { const m = (ax0 + ax1) / 2; lots.push([ax0, az0, m - gap / 2, az1], [m + gap / 2, az0, ax1, az1]); }
      else { const m = (az0 + az1) / 2; lots.push([ax0, az0, ax1, m - gap / 2], [ax0, m + gap / 2, ax1, az1]); }
    } else {
      const mx = (ax0 + ax1) / 2, mz = (az0 + az1) / 2;
      lots.push([ax0, az0, mx - gap / 2, mz - gap / 2], [mx + gap / 2, az0, ax1, mz - gap / 2], [ax0, mz + gap / 2, mx - gap / 2, az1], [mx + gap / 2, mz + gap / 2, ax1, az1]);
    }
    for (const [lx0, lz0, lx1, lz1] of lots) {
      let floors = Math.round((outer ? 4 + r() * 10 : (6 + (1 - clamp(d, 0, 1)) * 26) * (0.45 + r() * 0.9)));
      floors = clamp(floors, 3, 46);
      const style = (r() * 5) | 0;
      this.addBuilding(lx0, lz0, lx1, lz1, floors, style, { outer });
    }
  }

  addBuilding(lx0, lz0, lx1, lz1, floors, style, opts = {}) {
    const r = this.rng;
    // snap footprint to module widths, centred in lot
    const w = Math.max(2, Math.floor((lx1 - lx0 - 0.4) / MOD_W)) * MOD_W;
    const dpt = Math.max(2, Math.floor((lz1 - lz0 - 0.4) / MOD_W)) * MOD_W;
    const x0 = (lx0 + lx1) / 2 - w / 2, x1 = x0 + w, z0 = (lz0 + lz1) / 2 - dpt / 2, z1 = z0 + dpt;
    const tint = 0.8 + r() * 0.3;
    const col = style === 1 || style === 4 ? [tint, tint * (0.96 + r() * 0.06), tint * (0.9 + r() * 0.08)] : [tint, tint, tint];
    const setback = floors > 18 && r() < 0.65;
    const lowF = setback ? Math.round(floors * (0.45 + r() * 0.2)) : floors;
    const vOff = Math.floor(r() * FAC_ROWS) / FAC_ROWS;
    this.boxFacade(x0, z0, x1, z1, SHOP_H, lowF, style, col, vOff, true);
    let top = SHOP_H + lowF * FLOOR_H;
    if (setback) {
      const ins = MOD_W * (1 + ((r() * 2) | 0));
      const sx0 = x0 + ins, sx1 = x1 - ins, sz0 = z0 + ins, sz1 = z1 - ins;
      if (sx1 - sx0 > 6 && sz1 - sz0 > 6) {
        this.boxFacade(sx0, sz0, sx1, sz1, top, floors - lowF, style, col, vOff, false);
        this.cornice(x0, z0, x1, z1, top);
        const top2 = top + (floors - lowF) * FLOOR_H;
        this.roofAndStuff(sx0, sz0, sx1, sz1, top2, floors);
      } else this.roofAndStuff(x0, z0, x1, z1, top, floors);
    } else this.roofAndStuff(x0, z0, x1, z1, top, floors);
    this.colliders.push({ minx: x0, maxx: x1, minz: z0, maxz: z1, h: top });
    // remember street-facing faces for signs
    this.facadesForSigns = this.facadesForSigns || [];
    if (!opts.outer) this.facadesForSigns.push({ x0, z0, x1, z1, h: top });
  }

  boxFacade(x0, z0, x1, z1, y0, floors, style, col, vOff, withShop) {
    const arr = this.geo.facade[style];
    const yTop = y0 + floors * FLOOR_H;
    const faces = [
      [[x0, z1], [x1, z1], [0, 0, 1]], [[x1, z1], [x1, z0], [1, 0, 0]],
      [[x1, z0], [x0, z0], [0, 0, -1]], [[x0, z0], [x0, z1], [-1, 0, 0]],
    ];
    for (const [a, b, n] of faces) {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u1 = L / (MOD_W * FAC_COLS);
      const v0 = vOff, v1 = vOff + floors / FAC_ROWS;
      quadT(arr, [a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], yTop, b[1]], [a[0], yTop, a[1]], n, [0, v0], [u1, v0], [u1, v1], [0, v1], col);
      if (withShop) {
        const su = L / (SHOP_W * 4);
        const so = Math.floor(this.rng() * 4) / 4;
        const rv = Math.random() < 0.5 ? 0 : 0.5; quadT(this.geo.shop, [a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], SHOP_H, b[1]], [a[0], SHOP_H, a[1]], n, [so, rv], [so + su, rv], [so + su, rv + 0.5], [so, rv + 0.5], [1, 1, 1]);
      }
    }
    if (withShop) this.ring(x0, z0, x1, z1, SHOP_H - 0.1, SHOP_H + 0.35, 0.35); // ledge
  }
  ring(x0, z0, x1, z1, ya, yb, o) {
    box(this.geo.trim, x0 - o, ya, z0 - o, x1 + o, yb, z0 + 0.2);
    box(this.geo.trim, x0 - o, ya, z1 - 0.2, x1 + o, yb, z1 + o);
    box(this.geo.trim, x0 - o, ya, z0, x0 + 0.2, yb, z1);
    box(this.geo.trim, x1 - 0.2, ya, z0, x1 + o, yb, z1);
  }
  cornice(x0, z0, x1, z1, top) { this.ring(x0, z0, x1, z1, top - 0.2, top + 0.9, 0.3); }
  roofAndStuff(x0, z0, x1, z1, top, floors) {
    const r = this.rng;
    quadUV(this.geo.roof, [x0, top, z0], [x0, top, z1], [x1, top, z1], [x1, top, z0], [0, 1, 0], (p) => [p[0] / 6, p[2] / 6]);
    this.cornice(x0, z0, x1, z1, top);
    const n = 1 + ((r() * 3) | 0);
    for (let i = 0; i < n; i++) {
      const w = 3 + r() * 6, d = 3 + r() * 6, h = 1.5 + r() * 3;
      const cx = x0 + 2 + r() * Math.max(0.1, x1 - x0 - 4 - w), cz = z0 + 2 + r() * Math.max(0.1, z1 - z0 - 4 - d);
      box(this.geo.trim, cx, top, cz, cx + w, top + h, cz + d);
    }
    if (floors > 24) {
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, h = 8 + r() * 10;
      box(this.geo.trim, cx - 0.25, top, cz - 0.25, cx + 0.25, top + h, cz + 0.25);
      this.blinkers.push(new THREE.Vector3(cx, top + h + 0.3, cz));
    }
  }

  buildBank(ax0, az0, ax1, az1) {
    // Bank faces +x (toward road roadC(2)).
    const x0 = ax0 + 8, x1 = ax1 - 6, z0 = az0 + 8, z1 = az1 - 8, H = 17;
    const S = this.geo.stone;
    const faces = [[[x0, z1], [x1, z1], [0, 0, 1]], [[x1, z1], [x1, z0], [1, 0, 0]], [[x1, z0], [x0, z0], [0, 0, -1]], [[x0, z0], [x0, z1], [-1, 0, 0]]];
    for (const [a, b, n] of faces) quadUV(S, [a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], H, b[1]], [a[0], H, a[1]], n, (p) => [(p[0] + p[2]) / 8, p[1] / 8]);
    quadUV(this.geo.roof, [x0, H, z0], [x0, H, z1], [x1, H, z1], [x1, H, z0], [0, 1, 0], (p) => [p[0] / 6, p[2] / 6]);
    this.ring(x0, z0, x1, z1, H - 0.3, H + 1.2, 0.6);
    // steps + portico
    for (let s = 0; s < 4; s++) box(S, x1, 0, z0 + 3 - s * 0.0, x1 + 3.2 - s * 0.7, 0.3 * (s + 1), z1 - 3);
    const colGeo = new THREE.CylinderGeometry(0.62, 0.72, 11.2, 20);
    const colMat = this.stoneMat;
    const cols = new THREE.InstancedMesh(colGeo, colMat, 7);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 7; i++) { m.makeTranslation(x1 + 1.6, 1.2 + 5.6, z0 + 4 + i * ((z1 - z0 - 8) / 6)); cols.setMatrixAt(i, m); }
    cols.castShadow = cols.receiveShadow = true; this.root.add(cols);
    box(S, x1 - 0.2, 12.4, z0 + 2.5, x1 + 2.8, 14.0, z1 - 2.5); // entablature
    // pediment (triangular prism)
    const pz0 = z0 + 2.5, pz1 = z1 - 2.5, pm = (pz0 + pz1) / 2, px = x1 + 2.8, py = 14.0;
    tri(S, [px, py, pz0], [px, py, pz1], [px, py + 3.6, pm], [1, 0, 0]);
    quadUV(S, [px, py, pz1], [px - 3, py, pz1], [px - 3, py + 3.6, pm], [px, py + 3.6, pm], [0, 0.7, 0.7], (p) => [p[0] / 4, p[1] / 4]);
    quadUV(S, [px - 3, py, pz0], [px, py, pz0], [px, py + 3.6, pm], [px - 3, py + 3.6, pm], [0, 0.7, -0.7], (p) => [p[0] / 4, p[1] / 4]);
    // sign
    const [c, x] = mkCanvas(1024, 128);
    x.fillStyle = '#120d06'; x.fillRect(0, 0, 1024, 128);
    x.font = 'bold 78px Georgia, "Times New Roman", serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.shadowColor = '#ffcf6b'; x.shadowBlur = 18; x.fillStyle = '#ffe2a3'; x.fillText('FIRST NATIONAL BANK', 512, 68);
    const st = new THREE.CanvasTexture(c); st.colorSpace = THREE.SRGBColorSpace;
    const sm = new THREE.Mesh(new THREE.PlaneGeometry(z1 - z0 - 8, 1.25), new THREE.MeshBasicMaterial({ map: st, color: new THREE.Color(1, 1, 1).multiplyScalar(this.build.night ? 2.6 : 1.3) }));
    sm.position.set(x1 + 2.83, 13.2, (z0 + z1) / 2); sm.rotation.y = Math.PI / 2; this.root.add(sm);
    // dark doors
    const door = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshStandardMaterial({ color: 0x0b0b0c, emissive: 0xffc070, emissiveIntensity: this.build.night ? 0.6 : 0.15 }));
    door.position.set(x1 + 0.02, 4.2, (z0 + z1) / 2); door.rotation.y = Math.PI / 2; this.root.add(door);
    this.colliders.push({ minx: x0, maxx: x1 + 3.4, minz: z0, maxz: z1, h: H });
    this.bankFront = new THREE.Vector3(x1 + 3, 0, (z0 + z1) / 2);
    this.bankAlarm = [new THREE.Vector3(x1 + 0.4, 8.5, z0 + 1.5), new THREE.Vector3(x1 + 0.4, 8.5, z1 - 1.5)];
    // side buildings in the bank block
    this.addBuilding(ax0, az0, x0 - 2, az1, 9, 1, {});
  }

  buildSafehouse(ax0, az0, ax1, az1) {
    // Garage facing -x toward road roadC(5)
    const x0 = ax0 + 1, x1 = ax0 + 34, z0 = az0 + 13, z1 = az1 - 13, H = 9;
    const arr = this.geo.facade[3];
    const faces = [[[x0, z1], [x1, z1], [0, 0, 1]], [[x1, z1], [x1, z0], [1, 0, 0]], [[x1, z0], [x0, z0], [0, 0, -1]], [[x0, z0], [x0, z1], [-1, 0, 0]]];
    for (const [a, b, n] of faces) quadT(arr, [a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], H, b[1]], [a[0], H, a[1]], n, [0, 0.0], [1, 0], [1, 0.3], [0, 0.3], [0.6, 0.6, 0.6]);
    this.roofAndStuff(x0, z0, x1, z1, H, 3);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(9, 5.5), new THREE.MeshStandardMaterial({ color: 0x050605, emissive: 0x30ff80, emissiveIntensity: this.build.night ? 0.25 : 0.1 }));
    door.position.set(x0 - 0.03, 2.75, (z0 + z1) / 2); door.rotation.y = -Math.PI / 2; this.root.add(door);
    this.colliders.push({ minx: x0, maxx: x1, minz: z0, maxz: z1, h: H });
    this.safePos = new THREE.Vector3(roadC(5) + 3.5, 0, (z0 + z1) / 2);
    this.addBuilding(x1 + 3, az0, ax1, az1, 22, 0, {});
    this.addBuilding(ax0, az0, x1, z0 - 2.5, 4, 2, {});
    this.addBuilding(ax0, z1 + 2.5, x1, az1, 5, 4, {});
  }

  finalizeBuildings() {
    const add = (arr, mat, cast = true) => {
      if (!arr.pos.length) return;
      const m = new THREE.Mesh(toGeo(arr), mat); m.castShadow = cast; m.receiveShadow = true; this.root.add(m); return m;
    };
    this.geo.facade.forEach((a, i) => add(a, this.facadeMats[i]));
    add(this.geo.shop, this.shopMat); add(this.geo.roof, this.roofMat); add(this.geo.trim, this.trimMat); add(this.geo.stone, this.stoneMat);
    this.geo.trim = newArr(); // later passes (landmarks, plant) collect into a fresh array, flushed by the city
    // aviation blinkers
    if (this.blinkers.length) {
      const g = new THREE.SphereGeometry(0.35, 8, 6);
      const im = new THREE.InstancedMesh(g, this.redBlink, this.blinkers.length);
      const m = new THREE.Matrix4(); this.blinkers.forEach((p, i) => { m.makeTranslation(p.x, p.y, p.z); im.setMatrixAt(i, m); });
      this.root.add(im);
    }
  }

  // -------------------------------------------------------------------
  buildProps() {
    const A = this.assets, b = this.build, r = this.rng;
    const lampM = [], mastM = [], hydM = [], bolM = [], kioskM = [], conM = [], coneM = [], barM = [];
    const mat = (x, z, ry, s = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, CURB_H, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(s, s, s));
    for (let bi = -1; bi <= N; bi++) for (let bj = -1; bj <= N; bj++) {
      const x0 = blockX0(bi), z0 = blockX0(bj), x1 = x0 + BLOCK, z1 = z0 + BLOCK;
      const sides = [
        { n: [0, -1], a: [x0, z0], d: [1, 0], ok: bj >= 0 }, { n: [0, 1], a: [x0, z1], d: [1, 0], ok: bj < N },
        { n: [-1, 0], a: [x0, z0], d: [0, 1], ok: bi >= 0 }, { n: [1, 0], a: [x1, z0], d: [0, 1], ok: bi < N },
      ];
      for (const s of sides) {
        if (!s.ok) continue;
        const ry = Math.atan2(s.n[0], s.n[1]);
        for (let t = 9; t < BLOCK - 4; t += 27.5) {
          const x = s.a[0] + s.d[0] * t - s.n[0] * 0.9, z = s.a[1] + s.d[1] * t - s.n[1] * 0.9;
          lampM.push(mat(x, z, ry));
          this.poles.push({ x, z, r: 0.3 });
          this.lampHeads.push(new THREE.Vector3(x + s.n[0] * 3.0, 8.75, z + s.n[1] * 3.0));
        }
        // hydrant / bollards / kiosk
        const tt = 18 + r() * 28;
        const hx = s.a[0] + s.d[0] * tt - s.n[0] * 1.0, hz = s.a[1] + s.d[1] * tt - s.n[1] * 1.0;
        if (r() < 0.55) { hydM.push(mat(hx, hz, ry)); this.poles.push({ x: hx, z: hz, r: 0.3 }); }
        if (r() < 0.18 && bi >= 0 && bi < N && bj >= 0 && bj < N) {
          const kx = s.a[0] + s.d[0] * (BLOCK / 2 + 6) - s.n[0] * 2.6, kz = s.a[1] + s.d[1] * (BLOCK / 2 + 6) - s.n[1] * 2.6;
          kioskM.push(mat(kx, kz, ry + Math.PI));
        }
        if (r() < 0.12) { // roadworks: barriers + cones on the road edge
          const t0 = 20 + r() * 20;
          for (let k = 0; k < 3; k++) {
            const px = s.a[0] + s.d[0] * (t0 + k * 2.0) + s.n[0] * 1.6, pz = s.a[1] + s.d[1] * (t0 + k * 2.0) + s.n[1] * 1.6;
            const m = mat(px, pz, ry + Math.PI / 2); m.elements[13] = 0; conM.push(m);
            this.poles.push({ x: px, z: pz, r: 0.8 });
          }
          for (let k = 0; k < 4; k++) {
            const px = s.a[0] + s.d[0] * (t0 - 3 + k * 3) + s.n[0] * 3.4, pz = s.a[1] + s.d[1] * (t0 - 3 + k * 3) + s.n[1] * 3.4;
            const m = mat(px, pz, r() * 6); m.elements[13] = 0; coneM.push(m);
          }
        }
      }
    }
    // Traffic signal masts at interior intersections (two diagonal corners)
    for (let i = 1; i < N; i++) for (let j = 1; j < N; j++) {
      const cx = roadC(i), cz = roadC(j), o = HALF_ROAD + 1.2;
      const ms = [[cx + o, cz + o, Math.PI], [cx - o, cz - o, 0], [cx + o, cz - o, Math.PI / 2], [cx - o, cz + o, -Math.PI / 2]];
      const pick = (i + j) % 2 ? [0, 1] : [2, 3];
      for (const k of pick) { const [x, z, ry] = ms[k]; mastM.push(mat(x, z, ry)); this.poles.push({ x, z, r: 0.35 }); }
    }
    // Bollards + crowd barriers at bank
    if (this.bankFront) {
      const bx = this.bankFront.x + 1.6;
      for (let k = -3; k <= 3; k++) { if (k === 0) continue; bolM.push(mat(bx + 0.8, this.bankFront.z + k * 3.2, 0)); }
      for (let k = 0; k < 3; k++) barM.push(mat(bx + 2.2, this.bankFront.z - 24 + k * 2.6, Math.PI / 2));
    }

    const lampLed = (m) => {
      if (/lamp_led/.test(m.name)) { m = m.clone(); m.emissive = new THREE.Color(1, 0.82, 0.6); m.emissiveIntensity = b.lampHead; m.color = new THREE.Color(1, 0.9, 0.8); }
      return m;
    };
    const signal = (m) => {
      if (/lamp_1_(red|green|amber)/.test(m.name)) { m = m.clone(); m.emissiveIntensity = /amber/.test(m.name) ? 0.2 : (b.night ? 5 : 2.2); }
      return m;
    };
    const add = (name, ms, opts) => { if (ms.length && A.models[name]) this.root.add(instanceModel(A.models[name], ms, opts)); };
    add('city-street-lamp', lampM, { tweak: lampLed });
    add('traffic-signal-mast', mastM, { tweak: signal });
    add('fire-hydrant', hydM, { castShadow: false });
    add('black-steel-street-bollard', bolM, { castShadow: false });
    add('newsstand-kiosk', kioskM, { tweak: (m) => { if (/glow/.test(m.name)) { m = m.clone(); m.emissiveIntensity = b.night ? 3 : 1; } return m; } });
    add('concrete-block-barricade', conM);
    add('traffic-cone', coneM, { castShadow: false });
    add('steel-crowd-control-barrier', barM, { castShadow: false });
  }

  // -------------------------------------------------------------------
  buildSigns() {
    const r = this.rng, b = this.build;
    const S = newArr(), B = newArr();
    const cells = NEON_CELLS;
    let billboards = 0;
    for (const f of this.facadesForSigns || []) {
      const faces = [
        { n: [0, 1], a: [f.x0, f.z1], d: [1, 0], L: f.x1 - f.x0 }, { n: [0, -1], a: [f.x1, f.z0], d: [-1, 0], L: f.x1 - f.x0 },
        { n: [1, 0], a: [f.x1, f.z1], d: [0, -1], L: f.z1 - f.z0 }, { n: [-1, 0], a: [f.x0, f.z0], d: [0, 1], L: f.z1 - f.z0 },
      ];
      for (const fc of faces) {
        // only faces near a road
        const px = fc.a[0] + fc.n[0] * 8, pz = fc.a[1] + fc.n[1] * 8;
        if (!isOnRoad(px + fc.d[0] * fc.L / 2, pz + fc.d[1] * fc.L / 2)) continue;
        // blade neon sign
        if (r() < 0.55 * b.neon + 0.15) {
          const t = 2 + r() * (fc.L - 4);
          const cell = (r() * cells) | 0;
          const u0 = (cell % 2) * 0.5, v0 = 1 - (Math.floor(cell / 2) + 1) * 0.25;
          const bx = fc.a[0] + fc.d[0] * t + fc.n[0] * 1.9, bz = fc.a[1] + fc.d[1] * t + fc.n[1] * 1.9;
          const y0 = 6.2 + r() * 3, w = 3.0, h = 1.5;
          // plane perpendicular to facade: spans along normal
          for (const side of [1, -1]) {
            const ex = fc.n[0] * w / 2 * side, ez = fc.n[1] * w / 2 * side;
            quadT(S, [bx - ex, y0, bz - ez], [bx + ex, y0, bz + ez], [bx + ex, y0 + h, bz + ez], [bx - ex, y0 + h, bz - ez], [fc.d[0] * side, 0, fc.d[1] * side], [u0, v0], [u0 + 0.5, v0], [u0 + 0.5, v0 + 0.25], [u0, v0 + 0.25], [1, 1, 1]);
          }
        }
        // big billboard on tall buildings
        if (f.h > 40 && billboards < 9 && r() < 0.35 && fc.L > 18) {
          billboards++;
          const w = Math.min(18, fc.L - 4), h = w / 2, t = fc.L / 2;
          const cx = fc.a[0] + fc.d[0] * t + fc.n[0] * 0.35, cz = fc.a[1] + fc.d[1] * t + fc.n[1] * 0.35;
          const y0 = f.h - h - 4;
          const v0 = r() < 0.5 ? 0.5 : 0;
          const ex = fc.d[0] * w / 2, ez = fc.d[1] * w / 2;
          quadT(B, [cx - ex, y0, cz - ez], [cx + ex, y0, cz + ez], [cx + ex, y0 + h, cz + ez], [cx - ex, y0 + h, cz - ez], [fc.n[0], 0, fc.n[1]], [0, v0], [1, v0], [1, v0 + 0.5], [0, v0 + 0.5], [1, 1, 1]);
        }
      }
    }
    const k = b.signIntensity;
    if (S.pos.length) { const m = new THREE.Mesh(toGeo(S), new THREE.MeshBasicMaterial({ map: this.assets.neon, color: new THREE.Color(k, k, k), side: THREE.FrontSide })); this.root.add(m); }
    if (B.pos.length) { const kb = b.night ? 1.9 : 1.0; const m = new THREE.Mesh(toGeo(B), new THREE.MeshBasicMaterial({ map: this.assets.billboards, color: new THREE.Color(kb, kb, kb) })); this.root.add(m); }
  }

  buildLightPools() {
    const P = newArr();
    const y = 0.03, s = 10;
    for (const h of this.lampHeads) quadT(P, [h.x - s, y, h.z - s], [h.x - s, y, h.z + s], [h.x + s, y, h.z + s], [h.x + s, y, h.z - s], [0, 1, 0], [0, 0], [0, 1], [1, 1], [1, 0], [1, 1, 1]);
    const k = this.build.lampIntensity * (this.build.night ? 0.34 : 0.06);
    const m = new THREE.Mesh(toGeo(P), new THREE.MeshBasicMaterial({ map: this.assets.glow, color: new THREE.Color(1.0 * k, 0.72 * k, 0.45 * k), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }));
    m.renderOrder = 2;
    this.groundGroup.add(m);
  }

  // -------------------------------------------------------------------
  buildGrid() {
    this.cell = 42; this.grid = new Map();
    const add = (key, o) => { let a = this.grid.get(key); if (!a) this.grid.set(key, a = []); a.push(o); };
    for (const c of this.colliders) {
      for (let gx = Math.floor(c.minx / this.cell); gx <= Math.floor(c.maxx / this.cell); gx++)
        for (let gz = Math.floor(c.minz / this.cell); gz <= Math.floor(c.maxz / this.cell); gz++) add(gx + ',' + gz, c);
    }
    this.poleGrid = new Map();
    for (const p of this.poles) { const k = Math.floor(p.x / this.cell) + ',' + Math.floor(p.z / this.cell); let a = this.poleGrid.get(k); if (!a) this.poleGrid.set(k, a = []); a.push(p); }
  }
  query(x, z, r, out) {
    out.length = 0;
    const g0x = Math.floor((x - r) / this.cell), g1x = Math.floor((x + r) / this.cell), g0z = Math.floor((z - r) / this.cell), g1z = Math.floor((z + r) / this.cell);
    for (let gx = g0x; gx <= g1x; gx++) for (let gz = g0z; gz <= g1z; gz++) { const a = this.grid.get(gx + ',' + gz); if (a) for (const c of a) if (!out.includes(c)) out.push(c); }
    return out;
  }
  queryPoles(x, z) { return this.poleGrid.get(Math.floor(x / this.cell) + ',' + Math.floor(z / this.cell)) || EMPTY; }
  lineOfSight(x0, z0, x1, z1) {
    const minx = Math.min(x0, x1), maxx = Math.max(x0, x1), minz = Math.min(z0, z1), maxz = Math.max(z0, z1);
    for (const c of this.colliders) {
      if (c.maxx < minx || c.minx > maxx || c.maxz < minz || c.minz > maxz) continue;
      if (segAABB(x0, z0, x1, z1, c) >= 0) return false;
    }
    return true;
  }
  // nearest intersection index for a world coordinate
  nodeIndex(v) { return clamp(Math.round((v - HALF_ROAD) / PITCH), 0, N); }
}
const EMPTY = [];

export function isOnRoad(x, z) {
  if (x < 0 || z < 0 || x > WORLD || z > WORLD) return false;
  const lx = ((x % PITCH) + PITCH) % PITCH, lz = ((z % PITCH) + PITCH) % PITCH;
  return lx < ROAD || lz < ROAD;
}

// --------------------------------------------------------------------------
// Wet road shader injection (puddles, darkening, planar reflections)
// --------------------------------------------------------------------------
export function injectWet(mat, U, withRefl, dark = 0.5) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = 'varying vec3 vWPosRT;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vWPosRT = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = `varying vec3 vWPosRT;
uniform sampler2D tRefl; uniform mat4 uReflMat; uniform float uReflOn; uniform float uWet; uniform float uPuddle; uniform float uReflStrength; uniform float uRainT;
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float a=0.5, s=0.0; for(int i=0;i<4;i++){ s+=a*vnoise(p); p*=2.03; a*=0.5; } return s; }
` + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float puddleN = fbm(vWPosRT.xz * 0.09);
  float wetMask = uWet * (0.5 + 0.5 * smoothstep(0.48, 0.62, puddleN) * uPuddle);
  diffuseColor.rgb *= mix(1.0, ${dark.toFixed(2)}, wetMask);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.09, smoothstep(0.55, 0.95, wetMask));
  roughnessFactor = mix(roughnessFactor, roughnessFactor*0.45, wetMask);`)
      .replace('#include <opaque_fragment>', (withRefl ? `
  if (uReflOn > 0.5) {
    vec4 rc = uReflMat * vec4(vWPosRT, 1.0);
    vec2 ruv = rc.xy / rc.w;
    vec2 dst = normal.xy * mix(0.035, 0.008, wetMask);
    // rain ripples on standing water (expanding rings per 0.7 m cell)
    if (uWet > 0.5) {
      vec2 cp = vWPosRT.xz / 0.7; vec2 ci = floor(cp); vec2 cf = fract(cp) - 0.5 - (vec2(h21(ci), h21(ci + 7.1)) - 0.5) * 0.5;
      float ph = fract(uRainT * (0.7 + h21(ci + 3.3) * 0.6) + h21(ci + 1.7)); float rr = length(cf);
      float ring = sin((rr - ph * 0.45) * 60.0) * smoothstep(0.08, 0.0, abs(rr - ph * 0.45)) * (1.0 - ph);
      dst += normalize(cf + 1e-4) * ring * 0.006 * wetMask;
    }
    // anisotropic streaks: reflections smear vertically (toward the viewer) like real wet asphalt
    vec3 refl = texture2D(tRefl, ruv + dst).rgb * 0.26;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.006)).rgb * 0.18;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.013)).rgb * 0.15;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.022)).rgb * 0.12;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.034)).rgb * 0.1;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.05)).rgb * 0.08;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.07)).rgb * 0.06;
    refl += texture2D(tRefl, ruv + dst + vec2(0.0, 0.095)).rgb * 0.05;
    vec3 Vd = normalize(cameraPosition - vWPosRT);
    float fres = 0.06 + 0.94 * pow(1.0 - clamp(Vd.y, 0.0, 1.0), 3.0);
    outgoingLight += refl * fres * mix(0.12, 1.0, wetMask) * uReflStrength;
  }
` : '') + '#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'wet' + (withRefl ? 1 : 0) + dark;
}

// --------------------------------------------------------------------------
// Tiny geometry builders
// --------------------------------------------------------------------------
export function newArr() { return { pos: [], nor: [], uv: [], col: [] }; }
export function quadT(arr, a, b, c, d, n, ua, ub, uc, ud, col) {
  for (const [p, u] of [[a, ua], [b, ub], [c, uc], [a, ua], [c, uc], [d, ud]]) {
    arr.pos.push(p[0], p[1], p[2]); arr.nor.push(n[0], n[1], n[2]); arr.uv.push(u[0], u[1]); arr.col.push(col[0], col[1], col[2]);
  }
}
export function quadUV(arr, a, b, c, d, n, f) { quadT(arr, a, b, c, d, n, f(a), f(b), f(c), f(d), [1, 1, 1]); }
function quad(arr, a, b, c, d, n) { quadT(arr, a, b, c, d, n, [0, 0], [1, 0], [1, 1], [0, 1], [1, 1, 1]); }
function tri(arr, a, b, c, n) { for (const p of [a, b, c]) { arr.pos.push(...p); arr.nor.push(...n); arr.uv.push(p[2] / 4, p[1] / 4); arr.col.push(1, 1, 1); } }
export function box(arr, x0, y0, z0, x1, y1, z1) {
  const f = (p) => [(p[0] + p[2]) / 4, p[1] / 4];
  quadUV(arr, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], f);
  quadUV(arr, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], f);
  quadUV(arr, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], f);
  quadUV(arr, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], f);
  quadUV(arr, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], (p) => [p[0] / 4, p[2] / 4]);
}
export function toGeo(arr) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(arr.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(arr.nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(arr.uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(arr.col, 3));
  g.computeBoundingSphere();
  return g;
}
export function mkCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
