import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mulberry32 } from './util.js?v=cp7';
import { ASSET_Q } from './config.js?v=cp7';

export class Assets {
  constructor(renderer) {
    this.renderer = renderer;
    this.manager = new THREE.LoadingManager();
    this.ktx2 = new KTX2Loader(this.manager).setTranscoderPath('vendor/jsm/libs/basis/').detectSupport(renderer);
    this.gltf = new GLTFLoader(this.manager).setKTX2Loader(this.ktx2).setMeshoptDecoder(MeshoptDecoder);
    this.tex = new THREE.TextureLoader(this.manager);
    this.hdr = new HDRLoader(this.manager);
    this.models = {};
    this.textures = {};
    this.done = 0; this.total = 0;
  }
  track(p, onProgress) {
    this.total++;
    return p.then((r) => { this.done++; onProgress && onProgress(this.done / this.total); return r; });
  }
  async loadAll(build, quality, onProgress) {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const modelNames = new Set([
      'concept-car', 'family-sedan_lod1', 'hatchback_lod1', 'suv_lod1', 'yellow-taxi_lod1',
      quality.policeLod0 ? 'police-car' : 'police-car_lod1',
      'city-street-lamp', 'traffic-signal-mast', 'concrete-block-barricade', 'traffic-cone', 'fire-hydrant',
      'black-steel-street-bollard', 'newsstand-kiosk', 'steel-crowd-control-barrier',
    ]);
    const jobs = [];
    for (const n of modelNames) {
      const file = n === 'concept-car' && quality.lowCar ? 'concept-car_low' : n; // Low: 40% triangle player car
      jobs.push(this.track(this.gltf.loadAsync(`assets/models/${file}.glb${ASSET_Q}`), onProgress).then((g) => { this.models[n] = g.scene; }));
    }
    const texList = {
      asphalt: 'asphalt_02_diff_1k.jpg', asphaltN: 'asphalt_02_nor_gl_1k.jpg', asphaltR: 'asphalt_02_rough_1k.jpg',
      pavers: 'patterned_concrete_pavers_diff_1k.jpg', paversN: 'patterned_concrete_pavers_nor_gl_1k.jpg', paversR: 'patterned_concrete_pavers_rough_1k.jpg',
    };
    for (const [k, f] of Object.entries(texList)) {
      jobs.push(this.track(this.tex.loadAsync(`assets/textures/${f}${ASSET_Q}`), onProgress).then((t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = Math.min(8, maxAniso);
        if (k === 'asphalt' || k === 'pavers') t.colorSpace = THREE.SRGBColorSpace;
        this.textures[k] = t;
      }));
    }
    if (build.osm) jobs.push(this.track(fetch(build.osm + ASSET_Q).then((r) => r.json()), onProgress).then((d) => { this.osm = d; }));
    this.hdr.setDataType(THREE.FloatType);
    jobs.push(this.track(this.hdr.loadAsync(build.hdri + ASSET_Q), onProgress).then((t) => {
      // tame HDR hot spots (sun disc / floodlights) so glossy wet roads don't explode in bloom
      const d = t.image.data, cap = build.hdrClamp || 50;
      let peak = 0;
      for (let i = 0; i < d.length; i += 4) { const m = Math.max(d[i], d[i + 1], d[i + 2]); if (m > peak) peak = m; if (m > cap) { const k = cap / m; d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; } }
      this.hdrPeak = peak;
      t.needsUpdate = true;
      t.mapping = THREE.EquirectangularReflectionMapping;
      this.hdrTex = t;
    }));
    await Promise.all(jobs);
    this.policeModel = this.models['police-car'] || this.models['police-car_lod1'];
    if (this.models['concept-car']) this.models['concept-car'] = prepConcept(this.models['concept-car'], build);
    this.applyLiveries(build);
    this.makeProcedural(build);
  }
  // local police / taxi liveries (procedural): Tokyo Metropolitan Police (white over black, red bar) vs Dubai Police
  // (white + green); Tokyo black taxi vs Dubai RTA cream taxi with red roof sign.
  applyLiveries(build) {
    const tokyo = build.locale === 'tokyo';
    const set = (root, map) => { if (!root) return; root.traverse((o) => { if (!o.isMesh) return; const ms = Array.isArray(o.material) ? o.material : [o.material]; for (const m of ms) { const c = map[m.name]; if (c !== undefined && m.color) m.color.setHex(c); } }); };
    const pol = tokyo
      ? { paint_body: 0xf4f4f2, paint: 0xf4f4f2, livery_blue_body: 0x0b0b0d, livery_yellow_body: 0x0b0b0d, bar_blue: 0xb01010, bar_white: 0xd8d8d8 }
      : { paint_body: 0xf6f6f4, paint: 0xf6f6f4, livery_blue_body: 0x0a5a37, livery_yellow_body: 0x0a5a37, bar_blue: 0x1030c0 };
    set(this.models['police-car'], pol); set(this.models['police-car_lod1'], pol);
    const taxi = tokyo ? { paint_body: 0x1b2340, paint: 0x1b2340, checker: 0xd8b04a, sign_shell: 0xf0e2b0 } : { paint_body: 0xe6dcc2, paint: 0xe6dcc2, checker: 0xe6dcc2, sign_shell: 0xc4161c, sign_glow: 0xffe6c0 };
    set(this.models['yellow-taxi_lod1'], taxi); set(this.models['yellow-taxi'], taxi);
    // roof andon / taxi sign: soft glow, not a bloom blob
    for (const r of [this.models['yellow-taxi_lod1'], this.models['yellow-taxi']]) if (r) r.traverse((o) => { if (o.isMesh && o.material && o.material.name === 'sign_glow') { o.material.emissive.setHex(tokyo ? 0xffd890 : 0xfff0d8); o.material.emissiveIntensity = build.night ? 0.9 : 0.5; } });
    // side door decal textures
    const mk = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); draw(x, w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
    this.decals = {
      police: mk(1024, 256, (x, w, h) => {
        x.clearRect(0, 0, w, h); x.textAlign = 'center'; x.textBaseline = 'middle';
        if (tokyo) { x.fillStyle = '#0b0b0d'; x.font = 'bold 150px "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif'; x.fillText('警視庁', w / 2, h / 2 + 6); }
        else {
          x.fillStyle = '#0a5a37'; x.fillRect(0, h * 0.78, w, h * 0.12);
          x.font = 'bold 92px "Noto Kufi Arabic", "Geeza Pro", "Segoe UI", Tahoma, sans-serif'; x.fillText('شرطة دبي', w / 2, h * 0.3);
          x.font = 'bold 74px Arial, sans-serif'; x.fillText('DUBAI POLICE', w / 2, h * 0.62);
        }
      }),
      taxi: mk(1024, 256, (x, w, h) => {
        x.clearRect(0, 0, w, h); x.textAlign = 'center'; x.textBaseline = 'middle';
        if (tokyo) { x.fillStyle = '#d8b04a'; x.font = 'bold 110px "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif'; x.fillText('東京タクシー', w / 2, h / 2); }
        else { x.fillStyle = '#c4161c'; x.font = 'bold 96px "Noto Kufi Arabic", "Geeza Pro", "Segoe UI", Tahoma, sans-serif'; x.fillText('تاكسي دبي', w * 0.3, h / 2); x.font = 'bold 84px Arial'; x.fillText('DUBAI TAXI', w * 0.73, h / 2); }
      }),
    };
  }

  // ---------------------------------------------------------------------
  // Procedural textures
  // ---------------------------------------------------------------------
  makeProcedural(build) {
    const rng = mulberry32(1337);
    this.facades = [];
    const styles = ['glass', 'concrete', 'brick', 'dark', 'stone'];
    for (const s of styles) this.facades.push(makeFacade(s, rng, build));
    this.storefront = makeStorefront(rng, build);
    this.neon = makeNeonAtlas();
    this.signAtlas = makeSignAtlas(build.locale);
    this.screens = build.locale === 'tokyo' ? makeScreens() : null;
    this.billboards = makeBillboardAtlas();
    this.glow = makeRadial(128, [[0, 'rgba(255,255,255,1)'], [0.35, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']]);
    this.softDot = makeRadial(64, [[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']]);
    this.smoke = makeSmoke();
    this.spark = makeRadial(32, [[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(255,230,180,0.9)'], [1, 'rgba(255,120,20,0)']]);
    this.roofTex = makeRoof(rng);
    this.stoneTex = makeStone(rng);
  }
}

function canvasTex(c, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
function mk(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; }
function noise(ctx, w, h, amt, rng, alpha = 0.08) {
  const img = ctx.getImageData(0, 0, w, h); const d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (rng() - 0.5) * amt; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  ctx.putImageData(img, 0, 0);
}

// Facade tile = COLS windows x ROWS floors. Each window module is MOD_W x FLOOR_H metres.
export const MOD_W = 3.2, FLOOR_H = 3.6, FAC_COLS = 4, FAC_ROWS = 8;
function makeFacade(style, rng, build) {
  const W = 512, H = 1024, cw = W / FAC_COLS, rh = H / FAC_ROWS;
  const [c, x] = mk(W, H);       // albedo
  const [e, ex] = mk(W, H);      // emissive
  const [r, rx] = mk(W, H);      // ORM: G=roughness, B=metalness
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  const pal = {
    glass:    { wall: '#2b3138', frame: '#9aa3ab', glass: '#1a2733', winW: 0.94, winH: 0.84, rough: 40, metal: 200, wallRough: 120, wallMetal: 160 },
    concrete: { wall: '#b9b1a3', frame: '#6c6a66', glass: '#1d2630', winW: 0.62, winH: 0.58, rough: 30, metal: 60, wallRough: 225, wallMetal: 0 },
    brick:    { wall: '#7a3b2c', frame: '#e3ddd2', glass: '#1b2129', winW: 0.46, winH: 0.56, rough: 30, metal: 40, wallRough: 235, wallMetal: 0 },
    dark:     { wall: '#16181c', frame: '#30343a', glass: '#141c26', winW: 0.78, winH: 0.72, rough: 25, metal: 170, wallRough: 90, wallMetal: 210 },
    stone:    { wall: '#cdbf9f', frame: '#8a7a5c', glass: '#1c232c', winW: 0.42, winH: 0.66, rough: 35, metal: 40, wallRough: 215, wallMetal: 0 },
  }[style];
  if (build.locale === 'dubai') Object.assign(pal, { glass: { glass: '#2e5866', frame: '#b8c2c8', wall: '#3a4e58' }, concrete: { wall: '#d9c8a6', frame: '#8c7c62', glass: '#24404c' }, stone: { wall: '#e4d4b4', frame: '#a08a66', glass: '#2a4652' }, brick: { wall: '#c8a47a', frame: '#efe6d6', glass: '#22323c' }, dark: { glass: '#1e3640', wall: '#1d262c' } }[style] || {});
  if (build.locale === 'tokyo') Object.assign(pal, { concrete: { wall: '#c7c2b8' }, brick: { wall: '#8c6a58', frame: '#d8d2c6' }, stone: { wall: '#bdb6a8', frame: '#6e6a62' } }[style] || {});
  x.fillStyle = pal.wall; x.fillRect(0, 0, W, H);
  rx.fillStyle = `rgb(0,${pal.wallRough},${pal.wallMetal})`; rx.fillRect(0, 0, W, H);
  if (style === 'brick') {
    for (let yy = 0; yy < H; yy += 8) for (let xx = (yy / 8) % 2 ? -10 : 0; xx < W; xx += 22) {
      const v = 0.8 + rng() * 0.35; x.fillStyle = `rgb(${122 * v | 0},${58 * v | 0},${44 * v | 0})`; x.fillRect(xx + 1, yy + 1, 20, 6);
    }
  }
  if (style === 'stone') {
    x.strokeStyle = 'rgba(80,65,45,0.35)'; x.lineWidth = 2;
    for (let yy = 0; yy < H; yy += 32) { x.beginPath(); x.moveTo(0, yy); x.lineTo(W, yy); x.stroke(); }
  }
  if (style === 'concrete' || style === 'stone') noise(x, W, H, 26, rng);
  // floor slabs
  for (let j = 0; j < FAC_ROWS; j++) {
    const y0 = j * rh;
    if (style === 'glass') { x.fillStyle = '#3d454e'; x.fillRect(0, y0 + rh - 10, W, 10); }
    if (style === 'dark') { x.fillStyle = '#272b31'; x.fillRect(0, y0 + rh - 6, W, 6); }
    if (style === 'concrete') { x.fillStyle = '#a49c8e'; x.fillRect(0, y0 + rh - 14, W, 14); }
    for (let i = 0; i < FAC_COLS; i++) {
      // each module holds 1-2 window openings; curtain walls get 3 mullions + a transom
      const sub = style === 'glass' ? 1 : 2;
      for (let m = 0; m < sub; m++) {
      const mw = cw / sub, ww = mw * (sub === 2 ? Math.min(0.78, pal.winW + 0.2) : pal.winW), wh = rh * pal.winH;
      const wx = i * cw + m * mw + (mw - ww) / 2, wy = y0 + (rh - wh) * 0.42;
      // frame + sill
      x.fillStyle = pal.frame; x.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
      if (sub === 2) { x.fillStyle = shade(pal.wall, 1.25); x.fillRect(wx - 6, wy + wh + 3, ww + 12, 5); x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(wx - 6, wy + wh + 8, ww + 12, 3); }
      // glass gradient with a sky-reflection streak
      const g = x.createLinearGradient(0, wy, 0, wy + wh);
      g.addColorStop(0, shade(pal.glass, 1.45)); g.addColorStop(0.5, shade(pal.glass, 1.0)); g.addColorStop(1, shade(pal.glass, 0.75));
      x.fillStyle = g; x.fillRect(wx, wy, ww, wh);
      x.fillStyle = 'rgba(255,255,255,0.06)'; x.beginPath(); x.moveTo(wx + ww * 0.15, wy); x.lineTo(wx + ww * 0.4, wy); x.lineTo(wx + ww * 0.1, wy + wh); x.lineTo(wx, wy + wh); x.lineTo(wx, wy + wh * 0.6); x.fill();
      rx.fillStyle = `rgb(0,${pal.rough},${pal.metal})`; rx.fillRect(wx, wy, ww, wh);
      // mullions / transoms
      x.fillStyle = pal.frame;
      if (style === 'glass' || style === 'dark') { for (let q = 1; q < 3; q++) x.fillRect(wx + ww * q / 3 - 1, wy, 2, wh); x.fillRect(wx, wy + wh * 0.28, ww, 2); }
      else { x.fillRect(wx + ww / 2 - 1.5, wy, 3, wh); if (style !== 'concrete') x.fillRect(wx, wy + wh * 0.32, ww, 3); }
      // lit windows (per opening, so the night skyline gets twice the granularity)
      const lit = true; // CP4: every opening is lit in the atlas; the facade shader switches windows on/off per world cell
      if (lit) {
        const warm = rng();
        const col = warm < 0.55 ? [255, 196, 120] : warm < 0.85 ? [215, 230, 255] : [170, 210, 255];
        const lvl = 0.35 + rng() * 0.65;
        const eg = ex.createLinearGradient(0, wy, 0, wy + wh);
        eg.addColorStop(0, `rgba(${col[0] * lvl | 0},${col[1] * lvl | 0},${col[2] * lvl | 0},1)`);
        eg.addColorStop(1, `rgba(${col[0] * lvl * 0.5 | 0},${col[1] * lvl * 0.5 | 0},${col[2] * lvl * 0.5 | 0},1)`);
        ex.fillStyle = eg; ex.fillRect(wx, wy, ww, wh);
        // blinds / curtains / ceiling-light strip / silhouettes
        if (rng() < 0.5) { ex.fillStyle = 'rgba(0,0,0,0.55)'; const bh = wh * (0.2 + rng() * 0.5); ex.fillRect(wx, wy, ww, bh); for (let yy = wy; yy < wy + bh; yy += 4) { ex.fillStyle = 'rgba(0,0,0,0.35)'; ex.fillRect(wx, yy, ww, 1); } }
        else if (rng() < 0.4) { ex.fillStyle = 'rgba(0,0,0,0.5)'; ex.fillRect(wx, wy, ww * 0.22, wh); ex.fillRect(wx + ww * 0.78, wy, ww * 0.22, wh); }
        if (rng() < 0.35) { ex.fillStyle = 'rgba(0,0,0,0.6)'; ex.fillRect(wx + ww * rng() * 0.7, wy + wh * 0.45, ww * 0.18, wh * 0.55); }
        if (style === 'glass' || style === 'dark') { ex.fillStyle = 'rgba(255,255,240,0.35)'; ex.fillRect(wx, wy + 2, ww, 3); }
        ex.fillStyle = 'rgba(0,0,0,1)';
        if (style === 'glass' || style === 'dark') { for (let q = 1; q < 3; q++) ex.fillRect(wx + ww * q / 3 - 1, wy, 2, wh); ex.fillRect(wx, wy + wh * 0.28, ww, 2); }
        else ex.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
      }
      // Tokyo-style AC condenser units / balcony rails under some openings
      if (sub === 2 && rng() < 0.18) { const ax = wx + ww * 0.15, ay = wy + wh + 10; x.fillStyle = '#d8d6d0'; x.fillRect(ax, ay, ww * 0.55, 18); x.fillStyle = '#7a7a78'; x.beginPath(); x.arc(ax + ww * 0.2, ay + 9, 7, 0, Math.PI * 2); x.fill(); }
      }
      if (style === 'concrete' && j % 2 === 1 && rng() < 0.3) { x.fillStyle = 'rgba(40,40,44,0.85)'; x.fillRect(i * cw, y0 + rh * 0.86, cw, 3); for (let q = 0; q < cw; q += 8) x.fillRect(i * cw + q, y0 + rh * 0.72, 2, rh * 0.14); x.fillRect(i * cw, y0 + rh * 0.72, cw, 2); }
    }
  }
  const map = canvasTex(c), emissiveMap = canvasTex(e), orm = canvasTex(r, false);
  return { style, map, emissiveMap, orm };
}
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) * f), g = Math.min(255, ((n >> 8) & 255) * f), b = Math.min(255, (n & 255) * f);
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

// Storefront tile: 4 shops across, 5 m tall.
export const SHOP_W = 6.4, SHOP_H = 5.0;
function makeStorefrontRow(rng, build) {
  // 4 shops across (6.4 m each) x 5 m tall: fascia sign, framed glazing with a lit interior (shelves, ceiling
  // lights, goods, shoppers), a glass door with push bar, stall riser and pillars between units.
  const W = 2048, H = 512, sw = W / 4, ppm = H / SHOP_H;
  const [c, x] = mk(W, H), [e, ex] = mk(W, H), [r, rx] = mk(W, H);
  const night = build.night, tokyo = build.locale === 'tokyo';
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  x.fillStyle = '#2a2a2e'; x.fillRect(0, 0, W, H);
  rx.fillStyle = 'rgb(0,200,40)'; rx.fillRect(0, 0, W, H);
  const signCols = ['#ff3b6b', '#36e0ff', '#ffd23f', '#9cff57', '#ff8a2a', '#c86bff', '#ffffff'];
  const names = tokyo ? ['ラーメン', 'コンビニ', '薬局', 'カフェ', '居酒屋', 'ドラッグ', '本屋', '焼肉', '寿司', '牛丼', 'パン屋', '花屋', '携帯ショップ', '100円ショップ', '古着屋', 'カラオケ']
    : build.locale === 'dubai' ? ['CAFE مقهى', 'PHARMACY', 'BOUTIQUE', 'GOLD ذهب', 'EXCHANGE', 'BAKERY', 'PERFUME عطور', 'SHAWARMA', 'MOBILES', 'SALON', 'DATES تمور', 'GROCERY', 'TAILOR', 'OPTICS', 'JUICE عصير', 'SPICES']
    : ['DELI', 'PHARMACY', 'CAFE', 'BOOKS', 'NAILS', 'LIQUOR', 'TAILOR', 'RAMEN', 'GYM', 'BAKERY', 'DINER', 'PHONES', 'FLORIST', 'GROCER', 'TATTOO', 'LAUNDRY'];
  const fasciaH = 0.95 * ppm, wy = fasciaH + 0.12 * ppm, wb = H - 0.32 * ppm, wh = wb - wy;
  for (let i = 0; i < 4; i++) {
    const x0 = i * sw + 12, x1 = (i + 1) * sw - 12, sc = signCols[(rng() * signCols.length) | 0];
    const facade = ['#1a1b1f', '#3b3e44', '#d9d4c8', '#26323a', '#5a2a24'][(rng() * 5) | 0];
    // fascia with sign text and a thin edge light
    x.fillStyle = facade; x.fillRect(x0 - 12, 0, sw, wy);
    x.fillStyle = '#121214'; x.fillRect(x0 + 8, 10, x1 - x0 - 16, fasciaH - 20);
    const nm = names[(rng() * names.length) | 0];
    x.font = `bold ${nm.length > 8 ? 44 : 56}px ${tokyo ? JP_FONT : '"Arial Black", Arial, ' + AR_FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = sc; x.fillText(nm, (x0 + x1) / 2, fasciaH / 2);
    ex.font = x.font; ex.textAlign = 'center'; ex.textBaseline = 'middle';
    ex.shadowColor = sc; ex.shadowBlur = 10; ex.fillStyle = sc; ex.globalAlpha = 0.85; ex.fillText(nm, (x0 + x1) / 2, fasciaH / 2); ex.shadowBlur = 0; ex.globalAlpha = 1;
    rx.fillStyle = 'rgb(0,120,40)'; rx.fillRect(x0 + 8, 10, x1 - x0 - 16, fasciaH - 20);
    // CP7 interior seen through the glass: a one-point-perspective room (floor, ceiling, side walls, back wall) so the shop has
    // depth, furnished by type: shelved store, cafe, boutique, or closed with the shutter half down
    const lit = rng() < 0.88, warm = rng() < 0.55, type = ['store', 'store', 'cafe', 'boutique', 'cafe', 'store', 'boutique', 'closed'][(rng() * 8) | 0];
    const doorW = 1.0 * ppm, dx0 = rng() < 0.5 ? x0 + 16 : x1 - 16 - doorW;
    const L = (k) => (night ? 1 : 0.35) * k; // emissive scale: soft at night, faint by day
    const top = warm ? [255, 206, 150] : [220, 234, 255];
    const vpx = x0 + (x1 - x0) * (0.35 + rng() * 0.3), vpy = wy + wh * 0.42, bw = (x1 - x0) * 0.42, bh = wh * 0.46; // back wall rect around the vanishing point
    const bx0 = vpx - bw / 2, bx1 = vpx + bw / 2, by0 = vpy - bh * 0.45, by1 = vpy + bh * 0.55;
    const wall = warm ? [120, 92, 70] : [96, 108, 122], floorC = type === 'cafe' ? [96, 70, 50] : [150, 150, 146];
    const poly = (C, pts, fill) => { C.fillStyle = fill; C.beginPath(); pts.forEach(([px, py], i) => (i ? C.lineTo(px, py) : C.moveTo(px, py))); C.closePath(); C.fill(); };
    const rgb = (c, k) => `rgb(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0})`;
    x.save(); x.beginPath(); x.rect(x0, wy, x1 - x0, wh); x.clip(); ex.save(); ex.beginPath(); ex.rect(x0, wy, x1 - x0, wh); ex.clip();
    poly(x, [[x0, wb], [x1, wb], [bx1, by1], [bx0, by1]], rgb(floorC, 0.55)); // floor
    poly(x, [[x0, wy], [x1, wy], [bx1, by0], [bx0, by0]], rgb(wall, 0.42)); // ceiling
    poly(x, [[x0, wy], [bx0, by0], [bx0, by1], [x0, wb]], rgb(wall, 0.5)); poly(x, [[x1, wy], [bx1, by0], [bx1, by1], [x1, wb]], rgb(wall, 0.46));
    x.fillStyle = rgb(wall, 0.62); x.fillRect(bx0, by0, bw, by1 - by0);
    for (let k = 1; k < 6; k++) { const t = k / 6; x.strokeStyle = 'rgba(0,0,0,0.12)'; x.lineWidth = 1; x.beginPath(); x.moveTo(x0 + (bx0 - x0) * t, wb + (by1 - wb) * t); x.lineTo(x1 + (bx1 - x1) * t, wb + (by1 - wb) * t); x.stroke(); } // floor tile lines
    if (lit && type !== 'closed') {
      const g = ex.createLinearGradient(0, wy, 0, wb); g.addColorStop(0, rgb(top, L(0.55))); g.addColorStop(0.5, rgb(top, L(0.3))); g.addColorStop(1, rgb(top, L(0.2)));
      ex.fillStyle = g; ex.fillRect(x0, wy, x1 - x0, wh);
      for (let k = 0; k < 3; k++) { const t = 0.15 + k * 0.3, ly = wy + (by0 - wy) * t, lx0 = x0 + (bx0 - x0) * t + 10, lx1 = x1 + (bx1 - x1) * t - 10; // ceiling light rows receding
        for (const C of [x, ex]) { C.fillStyle = `rgba(255,252,240,${C === x ? 0.9 : L(0.95)})`; C.fillRect(lx0 + (lx1 - lx0) * 0.15, ly, (lx1 - lx0) * 0.7, Math.max(2, 7 * (1 - t))); } }
    }
    const goods = (gx0, gy, gw, gh, C2) => { for (let q = gx0; q < gx0 + gw - 4; q += 5 + rng() * 6) { const gc = `hsl(${(rng() * 360) | 0},${45 + rng() * 40}%,${40 + rng() * 25}%)`, h2 = gh * (0.5 + rng() * 0.5); x.fillStyle = gc; x.fillRect(q, gy - h2, 4 + rng() * 3, h2); if (C2) { ex.fillStyle = gc; ex.globalAlpha = L(0.12); ex.fillRect(q, gy - h2, 4, h2); ex.globalAlpha = 1; } } };
    if (type === 'store') { // shelving units receding toward the back wall, goods on 4 levels; back wall chillers
      for (let k = 0; k < 4; k++) { const sy = by0 + (by1 - by0) * (0.2 + k * 0.22); x.fillStyle = '#d8d8d4'; x.fillRect(bx0 + 4, sy, bw - 8, 3); goods(bx0 + 6, sy, bw - 12, (by1 - by0) * 0.18, lit); }
      for (const side of [0, 1]) { const ax = side ? x1 - 4 : x0 + 4, axb = side ? bx1 : bx0; for (let k = 0; k < 4; k++) { const t0 = k * 0.25, t1 = t0 + 0.22; const ya = wy + wh * 0.25, yb = wb - 6; const pa = [ax + (axb - ax) * t0, ya + (by0 + (by1 - by0) * 0.2 - ya) * t0], pb = [ax + (axb - ax) * t1, yb + (by1 - yb) * t1]; x.fillStyle = k % 2 ? '#3a3a3e' : '#46464b'; x.fillRect(Math.min(pa[0], pb[0]), pa[1], Math.abs(pb[0] - pa[0]), pb[1] - pa[1]); goods(Math.min(pa[0], pb[0]) + 2, pa[1] + (pb[1] - pa[1]) * 0.5, Math.abs(pb[0] - pa[0]) - 4, (pb[1] - pa[1]) * 0.35, lit); goods(Math.min(pa[0], pb[0]) + 2, pb[1] - 4, Math.abs(pb[0] - pa[0]) - 4, (pb[1] - pa[1]) * 0.35, lit); } }
      // checkout counter in front
      x.fillStyle = '#2a2a2e'; x.fillRect(x0 + (x1 - x0) * 0.08, wb - wh * 0.2, (x1 - x0) * 0.3, wh * 0.2); x.fillStyle = '#e4e4e0'; x.fillRect(x0 + (x1 - x0) * 0.08, wb - wh * 0.2, (x1 - x0) * 0.3, 4);
    } else if (type === 'cafe') { // counter with espresso machine, pendant lamps, small round tables
      x.fillStyle = '#3a2618'; x.fillRect(bx0, by1 - (by1 - by0) * 0.35, bw, (by1 - by0) * 0.35); x.fillStyle = '#b8b8bc'; x.fillRect(bx0 + bw * 0.6, by1 - (by1 - by0) * 0.55, bw * 0.18, (by1 - by0) * 0.2);
      x.fillStyle = '#1a1410'; for (let k = 0; k < 5; k++) x.fillRect(bx0 + 6 + k * bw / 5, by0 + 6, bw / 7, (by1 - by0) * 0.25); // menu boards
      for (let k = 0; k < 4; k++) { const px = x0 + (x1 - x0) * (0.15 + k * 0.23), py = wy + wh * (0.12 + rng() * 0.08); x.strokeStyle = '#111'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(px, wy); x.lineTo(px, py); x.stroke(); for (const C of lit ? [x, ex] : [x]) { C.fillStyle = C === x ? '#ffd9a0' : rgb([255, 200, 130], L(1)); C.beginPath(); C.arc(px, py + 6, 9, Math.PI, 0); C.fill(); } }
      for (let k = 0; k < 3; k++) { const tx = x0 + (x1 - x0) * (0.18 + k * 0.3), ty = wb - wh * (0.18 + rng() * 0.06), tw = (x1 - x0) * 0.11; x.fillStyle = '#d8d2c4'; x.beginPath(); x.ellipse(tx, ty, tw, tw * 0.22, 0, 0, 6.28); x.fill(); x.fillStyle = '#222'; x.fillRect(tx - 2, ty, 4, wb - ty); }
    } else if (type === 'boutique') { // clothes rails along the side walls, mannequins in the window, spot lights
      for (const side of [0, 1]) { const ax = side ? x1 - 8 : x0 + 8, axb = side ? bx1 : bx0; for (let t = 0.05; t < 0.95; t += 0.06) { const px = ax + (axb - ax) * t, py0 = wy + wh * 0.3 + (by0 + (by1 - by0) * 0.25 - wy - wh * 0.3) * t, len = (wh * 0.35) * (1 - t * 0.55); x.fillStyle = `hsl(${(rng() * 360) | 0},${20 + rng() * 50}%,${25 + rng() * 45}%)`; x.fillRect(px - 3 * (1 - t * 0.5), py0, 6 * (1 - t * 0.5), len); } }
      for (let k = 0; k < 2; k++) { const px = x0 + (x1 - x0) * (0.3 + k * 0.4), ph = wh * 0.62, py = wb - ph; x.fillStyle = '#e8e2d8'; x.beginPath(); x.arc(px, py + ph * 0.08, ph * 0.06, 0, 6.28); x.fill(); x.fillStyle = `hsl(${(rng() * 360) | 0},40%,${30 + rng() * 30}%)`; x.fillRect(px - ph * 0.1, py + ph * 0.16, ph * 0.2, ph * 0.45); x.fillStyle = '#888'; x.fillRect(px - 2, py + ph * 0.6, 4, ph * 0.4); }
      if (lit) for (let k = 0; k < 5; k++) { const px = x0 + (x1 - x0) * (0.1 + k * 0.2); const g2 = ex.createRadialGradient(px, wy + 6, 0, px, wy + 6, wh * 0.5); g2.addColorStop(0, rgb([255, 240, 220], L(0.5))); g2.addColorStop(1, 'rgba(0,0,0,0)'); ex.fillStyle = g2; ex.fillRect(px - wh * 0.5, wy, wh, wh); }
    } else { // closed: roller shutter pulled two-thirds down
      const sh = wh * (0.55 + rng() * 0.3); x.fillStyle = '#7d8084'; x.fillRect(x0, wy, x1 - x0, sh); for (let yy = wy; yy < wy + sh; yy += 6) { x.fillStyle = 'rgba(0,0,0,0.18)'; x.fillRect(x0, yy, x1 - x0, 2); }
      ex.fillStyle = '#000'; ex.fillRect(x0, wy, x1 - x0, sh);
    }
    // people inside (not in closed shops), drawn with a bit of colour rather than pure silhouettes
    if (type !== 'closed') for (let k = 0; k < 1 + ((rng() * 3) | 0); k++) {
      const t = rng() * 0.6, px = x0 + 30 + rng() * (x1 - x0 - 60), ph = (1.6 + rng() * 0.25) * ppm * 0.9 * (1 - t * 0.5), py = wb - (wb - by1) * t - ph;
      const cloth = `hsl(${(rng() * 360) | 0},${20 + rng() * 40}%,${18 + rng() * 25}%)`;
      x.fillStyle = '#c9a888'; x.beginPath(); x.arc(px, py + ph * 0.09, ph * 0.07, 0, Math.PI * 2); x.fill(); x.fillStyle = '#1a1414'; x.beginPath(); x.arc(px, py + ph * 0.075, ph * 0.072, Math.PI, 0); x.fill();
      x.fillStyle = cloth; x.fillRect(px - ph * 0.11, py + ph * 0.17, ph * 0.22, ph * 0.46); x.fillStyle = '#22252c'; x.fillRect(px - ph * 0.085, py + ph * 0.62, ph * 0.17, ph * 0.38);
      if (lit) { ex.fillStyle = '#000'; ex.globalAlpha = 0.6; ex.fillRect(px - ph * 0.11, py + ph * 0.02, ph * 0.22, ph * 0.98); ex.globalAlpha = 1; }
    }
    x.restore(); ex.restore();
    // glazing: reflection streaks + mullions + door
    x.fillStyle = 'rgba(200,220,255,0.08)'; for (let k = 0; k < 3; k++) { const sx = x0 + rng() * (x1 - x0); x.beginPath(); x.moveTo(sx, wy); x.lineTo(sx + 40, wy); x.lineTo(sx - 30, wb); x.lineTo(sx - 70, wb); x.fill(); }
    rx.fillStyle = 'rgb(0,14,30)'; rx.fillRect(x0, wy, x1 - x0, wh);
    const frame = ['#9ea4aa', '#1c1c1f', '#6b5a44'][(rng() * 3) | 0];
    x.fillStyle = frame; x.fillRect(x0 - 2, wy - 6, x1 - x0 + 4, 8); x.fillRect(x0 - 2, wb - 2, x1 - x0 + 4, 6);
    for (let q = 1; q < 3; q++) x.fillRect(x0 + (x1 - x0) * q / 3 - 3, wy, 6, wh);
    ex.fillStyle = '#000'; for (let q = 1; q < 3; q++) ex.fillRect(x0 + (x1 - x0) * q / 3 - 3, wy, 6, wh);
    x.fillStyle = frame; x.fillRect(dx0 - 5, wy, 10, wh); x.fillRect(dx0 + doorW - 5, wy, 10, wh); x.fillRect(dx0 + 12, wy + wh * 0.5, doorW - 24, 6);
    ex.fillRect(dx0 - 5, wy, 10, wh); ex.fillRect(dx0 + doorW - 5, wy, 10, wh);
    // stall riser + opening-hours sticker
    x.fillStyle = shade(facade.length === 7 ? facade : '#333333', 0.8); x.fillRect(x0 - 12, wb, sw, H - wb);
    x.fillStyle = '#e8e8e8'; x.fillRect(dx0 + doorW - 40, wy + wh * 0.62, 22, 14);
    // roller-shutter box
    x.fillStyle = '#55575c'; x.fillRect(x0, wy - 14, x1 - x0, 10);
  }
  // pillars between units with grime
  for (let i = 0; i <= 4; i++) { x.fillStyle = '#4b4b50'; x.fillRect(i * sw - 12, 0, 24, H); x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(i * sw - 12, H - 40, 24, 40); }
  noise(x, W, H, 10, rng);
  return { c, e, r };
}
// CP4: two independent rows of four shops (8 distinct units) so neighbouring frontages don't repeat
export const SHOP_ROWS = 2;
function makeStorefront(rng, build) {
  const rows = []; for (let k = 0; k < SHOP_ROWS; k++) rows.push(makeStorefrontRow(rng, build));
  const W = rows[0].c.width, H = rows[0].c.height;
  const out = ['c', 'e', 'r'].map((key) => { const [cv, cx] = mk(W, H * SHOP_ROWS); rows.forEach((R, k) => cx.drawImage(R[key], 0, k * H)); return cv; });
  return { map: canvasTex(out[0]), emissiveMap: canvasTex(out[1]), orm: canvasTex(out[2], false) };
}

// Neon sign atlas: 2 cols x 4 rows, each cell 512x256.
export const NEON_CELLS = 8;
function makeNeonAtlas() {
  const W = 1024, H = 1024, cw = 512, ch = 256;
  const [c, x] = mk(W, H);
  const items = [
    ['HOTEL', '#ff2a6d'], ['BAR', '#05d9e8'], ['NOODLES', '#ff9f1c'], ['24 HR', '#7cff4f'],
    ['CASINO', '#d16bff'], ['PAWN', '#ffd23f'], ['CLUB', '#ff4fd8'], ['MOTEL', '#2af5ff'],
  ];
  items.forEach(([txt, col], i) => {
    const cx = (i % 2) * cw, cy = Math.floor(i / 2) * ch;
    x.fillStyle = '#07070a'; roundRect(x, cx + 10, cy + 10, cw - 20, ch - 20, 26); x.fill();
    x.lineWidth = 8; x.strokeStyle = col; x.shadowColor = col; x.shadowBlur = 22;
    roundRect(x, cx + 26, cy + 26, cw - 52, ch - 52, 18); x.stroke();
    x.font = 'bold 118px "Arial Black", Impact, Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = '#fff'; x.shadowBlur = 30; x.fillText(txt, cx + cw / 2, cy + ch / 2 + 6);
    x.lineWidth = 5; x.strokeStyle = col; x.strokeText(txt, cx + cw / 2, cy + ch / 2 + 6);
    x.shadowBlur = 0;
  });
  const t = canvasTex(c, true, false);
  return t;
}
// Locale sign atlas. Tokyo: 16 vertical tategaki blade signs (128x512 each, 2 rows). Dubai: 8 bilingual
// Arabic/English shop boards (1024x256, 2 cols x 4 rows).
export const JP_SIGN_COLS = 16, JP_SIGN_ROWS = 2, AE_SIGN_COLS = 2, AE_SIGN_ROWS = 4;
const JP_FONT = '"Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", "Noto Serif CJK JP", sans-serif';
const AR_FONT = '"Noto Kufi Arabic", "Noto Sans Arabic", "Geeza Pro", "Segoe UI", Tahoma, "Kufam", sans-serif';
function makeSignAtlas(locale) {
  const [c, x] = mk(2048, 1024);
  x.fillStyle = '#000'; x.fillRect(0, 0, 2048, 1024);
  if (locale === 'tokyo') {
    const words = ['カラオケ', 'ラーメン', '居酒屋', '焼肉', '薬局', 'ホテル', '寿司', '漫画喫茶', '牛丼', '歯科', '美容室', '珈琲', '中華料理', '天ぷら', 'ゲーム', '古着', 'パチンコ', '餃子', '酒場', 'ネイル', '整体', '質屋', 'うどん', 'バー', 'カフェ', '焼鳥', 'そば', 'メガネ', '書店', '靴', 'クリニック', '英会話'];
    const pals = [['#ffffff', '#d0101a'], ['#d0101a', '#ffffff'], ['#ffd400', '#111111'], ['#111111', '#ffffff'], ['#0a3a8a', '#ffffff'], ['#ffffff', '#0a3a8a'], ['#1a1a1a', '#ff3b8b'], ['#0b7a3b', '#ffffff']];
    for (let i = 0; i < JP_SIGN_COLS * JP_SIGN_ROWS; i++) {
      const cx = (i % JP_SIGN_COLS) * 128, cy = Math.floor(i / JP_SIGN_COLS) * 512, [bg, fg] = pals[i % pals.length], w = words[i % words.length];
      x.fillStyle = '#2a2a2e'; x.fillRect(cx + 4, cy + 4, 120, 504);
      x.fillStyle = bg; x.fillRect(cx + 10, cy + 10, 108, 492);
      x.strokeStyle = fg; x.lineWidth = 3; x.strokeRect(cx + 16, cy + 16, 96, 480);
      const n = [...w].length, fs = Math.min(84, 440 / n);
      x.font = `bold ${fs}px ${JP_FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = fg;
      [...w].forEach((ch, k) => x.fillText(ch, cx + 64, cy + 256 + (k - (n - 1) / 2) * fs * 1.05));
    }
  } else {
    const items = [['صيدلية', 'PHARMACY', '#0b8a4a'], ['مطعم', 'RESTAURANT', '#b3121b'], ['مقهى', 'CAFE', '#6b3b1b'], ['مجوهرات', 'JEWELLERY', '#a8842c'], ['صرافة', 'EXCHANGE', '#0b4a8a'], ['عطور', 'PERFUMES', '#5a1a6a'], ['سوبرماركت', 'SUPERMARKET', '#c4161c'], ['حلويات', 'SWEETS', '#d26a00']];
    items.forEach(([ar, en, col], i) => {
      const cx = (i % 2) * 1024, cy = Math.floor(i / 2) * 256;
      x.fillStyle = '#f4f1ea'; x.fillRect(cx + 8, cy + 8, 1008, 240);
      x.fillStyle = col; x.fillRect(cx + 8, cy + 8, 1008, 18); x.fillRect(cx + 8, cy + 230, 1008, 18);
      x.textBaseline = 'middle'; x.fillStyle = col;
      x.textAlign = 'right'; x.font = `bold 104px ${AR_FONT}`; x.fillText(ar, cx + 990, cy + 128);
      x.textAlign = 'left'; x.font = 'bold 76px "Arial Narrow", Arial, sans-serif'; x.fillText(en, cx + 34, cy + 132);
    });
  }
  return canvasTex(c, true, false);
}
// Animated Shibuya-style giant video screens: 4 channels in one 1024x512 canvas, redrawn by the city at ~12 fps
function makeScreens() {
  const [c, x] = mk(1024, 512);
  const tex = canvasTex(c, true, false);
  const ads = [
    { bg: ['#ff0066', '#ffb000'], t1: 'サンダー', t2: 'THUNDER COLA' },
    { bg: ['#00c6ff', '#0072ff'], t1: '新発売', t2: 'NEO PHONE 9' },
    { bg: ['#111', '#5b2bff'], t1: '渋谷', t2: 'LIVE TONIGHT' },
    { bg: ['#00b16a', '#d4ff00'], t1: '夏セール', t2: 'SALE 50% OFF' },
  ];
  const draw = (t) => {
    for (let i = 0; i < 4; i++) {
      const cx = (i % 2) * 512, cy = Math.floor(i / 2) * 256, a = ads[(i + Math.floor(t / 6)) % 4], ph = (t * 0.8 + i) % 6;
      const g = x.createLinearGradient(cx, cy, cx + 512, cy + 256 * (0.5 + 0.5 * Math.sin(t + i)));
      g.addColorStop(0, a.bg[0]); g.addColorStop(1, a.bg[1]); x.fillStyle = g; x.fillRect(cx, cy, 512, 256);
      x.fillStyle = 'rgba(255,255,255,0.12)'; for (let k = 0; k < 6; k++) { x.beginPath(); x.arc(cx + ((k * 97 + t * 60) % 600) - 40, cy + 128 + Math.sin(t * 2 + k) * 60, 30 + k * 9, 0, Math.PI * 2); x.fill(); }
      x.save(); x.beginPath(); x.rect(cx, cy, 512, 256); x.clip();
      x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
      const s = 1 + Math.max(0, 0.5 - ph) * 0.6;
      x.font = `bold ${Math.round(92 * s)}px ${JP_FONT}`; x.fillText(a.t1, cx + 256, cy + 100);
      x.font = 'bold 46px "Arial Black", Impact, sans-serif'; x.fillText(a.t2, cx + 256 + Math.sin(t) * 6, cy + 190);
      x.restore();
      // scanlines
      x.fillStyle = 'rgba(0,0,0,0.12)'; for (let y = cy; y < cy + 256; y += 4) x.fillRect(cx, y, 512, 1);
    }
    tex.needsUpdate = true;
  };
  draw(0);
  return { tex, draw };
}
function roundRect(x, a, b, w, h, r) { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath(); }

function makeBillboardAtlas() {
  // 2 billboards stacked vertically, each 1024x512
  const [c, x] = mk(1024, 1024);
  // Ad 1: Thunder Cola
  let g = x.createLinearGradient(0, 0, 1024, 512); g.addColorStop(0, '#ff0844'); g.addColorStop(1, '#ffb199');
  x.fillStyle = g; x.fillRect(0, 0, 1024, 512);
  x.fillStyle = 'rgba(255,255,255,0.15)'; for (let i = 0; i < 12; i++) { x.beginPath(); x.arc(700 + i * 30, 260, 300 - i * 22, 0, Math.PI * 2); x.fill(); }
  x.fillStyle = '#fff'; x.font = 'bold 120px "Arial Black", Impact, sans-serif'; x.textAlign = 'left'; x.fillText('THUNDER', 60, 220); x.fillText('COLA', 60, 350);
  x.font = 'bold 40px Arial'; x.fillText('TASTE THE STORM', 66, 430);
  // Ad 2: Neo-bank / tech
  g = x.createLinearGradient(0, 512, 1024, 1024); g.addColorStop(0, '#0f2027'); g.addColorStop(0.5, '#203a43'); g.addColorStop(1, '#2c5364');
  x.fillStyle = g; x.fillRect(0, 512, 1024, 512);
  x.strokeStyle = '#3ef0ff'; x.lineWidth = 6; for (let i = 0; i < 8; i++) { x.beginPath(); x.moveTo(0, 900 - i * 40); x.lineTo(1024, 700 - i * 40); x.stroke(); }
  x.fillStyle = '#3ef0ff'; x.font = 'bold 110px "Arial Black", Impact, sans-serif'; x.textAlign = 'right'; x.fillText('VAULT', 980, 700);
  x.fillStyle = '#fff'; x.font = 'bold 44px Arial'; x.fillText('YOUR MONEY. SAFE.*', 980, 780); x.font = '22px Arial'; x.fillText('*terms and conditions apply', 980, 830);
  return canvasTex(c, true, false);
}

function makeRadial(size, stops) {
  const [c, x] = mk(size, size);
  const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) g.addColorStop(o, col);
  x.fillStyle = g; x.fillRect(0, 0, size, size);
  const t = canvasTex(c, true, false); return t;
}
function makeSmoke() {
  const s = 128; const [c, x] = mk(s, s); const rng = mulberry32(7);
  for (let i = 0; i < 26; i++) {
    const px = s / 2 + (rng() - 0.5) * s * 0.4, py = s / 2 + (rng() - 0.5) * s * 0.4, rr = s * (0.15 + rng() * 0.25);
    const g = x.createRadialGradient(px, py, 0, px, py, rr);
    g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, s, s);
  }
  return canvasTex(c, true, false);
}
function makeRoof(rng) {
  const [c, x] = mk(256, 256); x.fillStyle = '#3a3b3e'; x.fillRect(0, 0, 256, 256); noise(x, 256, 256, 40, rng);
  return canvasTex(c);
}
function makeStone(rng) {
  const [c, x] = mk(512, 512); x.fillStyle = '#d8ccb0'; x.fillRect(0, 0, 512, 512);
  x.strokeStyle = 'rgba(90,75,50,0.45)'; x.lineWidth = 2;
  for (let y = 0; y < 512; y += 48) { x.beginPath(); x.moveTo(0, y); x.lineTo(512, y); x.stroke(); for (let xx = (y / 48) % 2 ? 0 : 64; xx < 512; xx += 128) { x.beginPath(); x.moveTo(xx, y); x.lineTo(xx, y + 48); x.stroke(); } }
  noise(x, 512, 512, 22, rng);
  return canvasTex(c);
}

// ---------------------------------------------------------------------------
// Instancing helper: turn a loaded glTF scene into InstancedMeshes.
// ---------------------------------------------------------------------------
export function instanceModel(src, matrices, { castShadow = true, receiveShadow = true, tweak } = {}) {
  const group = new THREE.Group();
  src.updateMatrixWorld(true);
  const tmp = new THREE.Matrix4();
  src.traverse((o) => {
    if (!o.isMesh) return;
    const mat = tweak ? tweak(o.material) : o.material;
    const im = new THREE.InstancedMesh(o.geometry, mat, matrices.length);
    for (let i = 0; i < matrices.length; i++) { tmp.multiplyMatrices(matrices[i], o.matrixWorld); im.setMatrixAt(i, tmp); }
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = castShadow; im.receiveShadow = receiveShadow;
    im.computeBoundingSphere();
    im.frustumCulled = false;
    group.add(im);
  });
  return group;
}

// Khronos "Car Concept" (CC BY 4.0) -> game conventions: y-up on the ground, front +z,
// wheel pivots at hub centres, material names the Car class understands, detached cluster.
export function prepConcept(src, build = {}) {
  const root = new THREE.Group(); root.name = 'concept-root';
  root.add(src); src.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(src);
  src.position.y -= bb.min.y; src.position.z -= (bb.min.z + bb.max.z) / 2;
  root.updateMatrixWorld(true);
  const ren = { 'Paint 1 Carmine': 'paint_body', 'Paint 2 Carmine': 'trim_paint2', Headlight: 'light_front', Brakelight: 'light_rear', Signallight: 'signal_light', Glass: 'glass', Mirror: 'mirror_trim' };
  const seen = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material; if (seen.has(m)) return; seen.add(m);
    if (ren[m.name]) m.name = ren[m.name];
    if (m.name === 'glass') { m.transmission = 0; m.transparent = true; m.opacity = 0.35; m.color = new THREE.Color(0x0a0d12); m.roughness = 0.02; m.depthWrite = false; }
    if (m.name === 'Interior 3 Carmine') m.color.setHex(build.night ? 0x2a2b30 : 0x7a4422);
    if (m.name === 'trim_paint2') { m.color.setHex(0x0c0c0e); if ('clearcoat' in m) m.clearcoat = 1; }
    if (m.name === 'paint_body' && m.normalMap) { m.normalMap.magFilter = THREE.NearestFilter; m.normalScale.set(0.15, 0.15); }
  });
  const map = { WheelFrontL: 'wheel_FL', WheelFrontR: 'wheel_FR', WheelRearL: 'wheel_RL', WheelRearR: 'wheel_RR' };
  for (const [from, to] of Object.entries(map)) {
    const w = src.getObjectByName(from); if (!w) continue;
    const c = new THREE.Box3().setFromObject(w).getCenter(new THREE.Vector3());
    const parent = w.parent; parent.updateMatrixWorld(true);
    const local = parent.worldToLocal(c.clone());
    const piv = new THREE.Group(); piv.name = to; piv.position.copy(local); parent.add(piv); piv.updateMatrixWorld(true);
    piv.attach(w); w.name = from + '_geo';
  }
  const col = src.getObjectByName('InteriorSteeringCylinder');
  if (col) {
    const dash = col.getObjectByName('InteriorSteeringDash');
    if (dash) col.parent.attach(dash);
    col.name = 'steering_wheel'; col.userData.axis = [0, 1, 0]; col.userData.eye = [0, 0.36, -0.86];
  }
  for (const n of ['License Plate', 'InteriorSteeringEmblem']) { const o = src.getObjectByName(n); if (o) o.visible = n !== 'InteriorSteeringEmblem'; }
  root.updateMatrixWorld(true);
  return root;
}
