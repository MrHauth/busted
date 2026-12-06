import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { BUILDS, CAR_TYPES, CIVILIAN_TYPES, CIVILIAN_COLORS, getBuildId, getQuality, QUALITY, IS_PHONE, BUILD_VERSION } from './config.js?v=cp7';
import { clamp, lerp, damp, wrapAngle, mulberry32, segAABB, fmtMoney, fmtTime } from './util.js?v=cp7';
import { Assets } from './assets.js?v=cp7';
import { OsmCity, circlePoly, segPoly } from './osmcity.js?v=cp7';
import { Car, addLightBar } from './vehicle.js?v=cp7';
import { TrafficDriver, PoliceDriver } from './ai.js?v=cp7';
import { Particles, Skids, Rain } from './fx.js?v=cp7';
import { Post } from './post.js?v=cp7';
import { AudioFX } from './audio.js?v=cp7';
import { Breakables } from './breakables.js?v=cp7';
import { Cockpit } from './cockpit.js?v=cp7';
import { Walker } from './walker.js?v=cp7';
import { HUD } from './hud.js?v=cp7';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const COPS_BY_HEAT = [0, 2, 3, 4, 6, 8];
const RUN_TIME = 180;
const WALK_CAM = { dist: 3.6, height: 1.9, lookH: 1.45, lag: 6, fov: 58, fovMax: 62, roll: 0, lookAhead: 2.5 };
const $ = (id) => document.getElementById(id);

class Game {
  constructor() {
    this.buildId = getBuildId();
    this.build = BUILDS[this.buildId];
    this.qName = getQuality();
    this.Q = QUALITY[this.qName];
    this.state = 'loading';
    this.time = 0;
    this.rng = mulberry32(1234);
    this.keys = new Set();
    this.touch = { throttle: 0, brake: 0, left: 0, right: 0, hb: 0, nitro: 0, lookback: 0 };
    this.onFoot = false; this.nitroBurst = 0; this.hazards = false; this.lookToggle = false;
    this.camMode = 'chase';
    this.nextId = 1;
    this.traffic = []; this.police = []; this.loose = [];
    this._q = [];
    document.body.classList.add('build-' + this.buildId.toLowerCase());
    this.Q = { ...this.Q };
    this.initRenderer();
    if (new URLSearchParams(location.search).get('debug') === '1') { const d = this.debugEl = document.createElement('div'); d.id = 'rtDebug'; document.body.appendChild(d); }
    document.querySelectorAll('.buildVer').forEach((e) => (e.textContent = BUILD_VERSION));
    this.hud = new HUD(this.build);
    this.audio = new AudioFX(this.buildId, this.build.wet > 0);
    if (IS_PHONE) document.body.classList.add('phone');
    this.bindInput();
    this.bindUI();
    this.load();
  }

  // ------------------------------------------------------------------ setup
  initRenderer() {
    const prec = new URLSearchParams(location.search).get('prec'); // ?prec=mediump: mobile-GPU precision test
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: !!this.Q.direct, depth: true, stencil: false, precision: prec === 'mediump' || prec === 'lowp' ? prec : 'highp', powerPreference: 'high-performance', preserveDrawingBuffer: !!window.__RT_TEST });
    this.dprCap = Math.min(window.devicePixelRatio || 1, this.Q.pixelRatio, 2); this.dprNow = this.dprCap; r.setPixelRatio(this.dprNow); // CP6: native device pixels (capped at 2x), never reduced at runtime
    this.perfTier = 0;
    r.setSize(innerWidth, innerHeight);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = this.build.exposure;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    $('game').appendChild(r.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.build.camera.fov, innerWidth / innerHeight, 0.5, 3000);
    window.addEventListener('resize', () => this.onResize());
  }
  onResize() {
    this.renderer.setSize(innerWidth, innerHeight);
    this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix();
    if (this.post) { const s = this.renderer.getDrawingBufferSize(new THREE.Vector2()); this.post.setSize(innerWidth, innerHeight); if (this.reflector) this.reflector.getRenderTarget().setSize(Math.round(s.x * this.Q.reflScale), Math.round(s.y * this.Q.reflScale)); }
  }

  async load() {
    const bar = $('loadFill'), txt = $('loadPct');
    this.assets = new Assets(this.renderer);
    try {
      await this.assets.loadAll(this.build, this.Q, (f) => { bar.style.transform = `scaleX(${f * 0.85})`; txt.textContent = Math.round(f * 85) + '%'; });
    } catch (e) {
      console.error(e); $('loadMsg').textContent = 'Failed to load assets — run via start script (local server).'; return;
    }
    txt.textContent = 'Building city…';
    await new Promise((r) => setTimeout(r, 30));
    this.setupScene();
    bar.style.transform = 'scaleX(0.95)'; txt.textContent = 'Compiling shaders…';
    await new Promise((r) => setTimeout(r, 30));
    this.resetRun(true);
    this.updateCamera(0.016, true);
    try { await this.renderer.compileAsync(this.scene, this.camera); } catch (e) { /* older drivers */ }
    bar.style.transform = 'scaleX(1)'; txt.textContent = '100%';
    this.toTitle();
    this.last = performance.now();
    if (window.__RT_TEST) {
      // deterministic stepping for automated tests: __rt.tick(frames, dt, render)
      window.__rt.tick = (n = 1, dt = 1 / 30, render = true) => {
        window.__rt.fixedDt = dt;
        for (let i = 0; i < n; i++) { this.noRender = !(render && i === n - 1); this.frame(); }
        this.noRender = false; window.__rt.fixedDt = 0;
        return { state: this.state, fps: this.fps, x: this.player.x, z: this.player.z, speed: this.player.speed, stars: this.stars, cops: this.police.length };
      };
    }
    if (!window.__RT_TEST || new URLSearchParams(location.search).get('loop') === '1') this.renderer.setAnimationLoop(() => this.frame());
    window.__rt.THREE = THREE; window.__rt.ready = true;
  }

  setupScene() {
    const b = this.build, s = this.scene, A = this.assets;
    s.background = A.hdrTex; s.environment = A.hdrTex;
    s.backgroundIntensity = b.bgIntensity; s.environmentIntensity = b.envIntensity;
    s.backgroundBlurriness = b.bgBlur;
    s.backgroundRotation.set(0, b.bgRotation, 0); s.environmentRotation.set(0, b.bgRotation, 0);
    // CP4 sky dome: the HDRI photo has foreign buildings / hills below ~10 deg elevation (Shanghai Bund, the
    // sunset hills). Draw it on a dome that fades into the district's haze colour toward the horizon so aerial
    // and street views only ever show sky above the generated skyline.
    if (!new URLSearchParams(location.search).has('rawsky')) {
      const hc = new THREE.Color(b.fog.color); if (!b.night) hc.lerp(new THREE.Color(0xf6d2b0), 0.45); else hc.multiplyScalar(1.6);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1500, 64, 32), new THREE.ShaderMaterial({
        uniforms: { tSky: { value: A.hdrTex }, uRot: { value: b.bgRotation }, uInt: { value: b.bgIntensity }, uHaze: { value: hc }, uE0: { value: b.night ? 0.03 : 0.05 }, uE1: { value: b.night ? 0.2 : 0.24 }, uSign: { value: window.__rtSkySign || 1 }, uProc: { value: b.night ? 1 : 0 }, uT: { value: 0 } },
        vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz - cameraPosition; gl_Position = projectionMatrix * viewMatrix * w; gl_Position.z = gl_Position.w * 0.99995; }`,
        fragmentShader: `uniform sampler2D tSky; uniform float uRot, uInt, uE0, uE1, uSign, uProc, uT; uniform vec3 uHaze; varying vec3 vW;
          void main(){
            vec3 d = normalize(vW); float c = cos(uRot * uSign), s = sin(uRot * uSign);
            vec3 r = vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z);
            vec2 uv = vec2(atan(r.z, r.x) * 0.15915494 + 0.5, asin(clamp(r.y, -1.0, 1.0)) * 0.31830989 + 0.5);
            vec3 sky = texture2D(tSky, uv).rgb * uInt;
            float e = asin(clamp(d.y, -1.0, 1.0)); float k = smoothstep(uE0, uE1, e);
            if (uProc > 0.5) { // night: procedural overcast sky lit from below by the city (no foreign skyline in the photo)
              vec2 p = d.xz / max(d.y + 0.12, 0.05) * 1.4 + vec2(uT * 0.004, 0.0);
              float n = 0.0, a = 0.5; vec2 q = p; for (int i = 0; i < 5; i++) { n += a * (sin(q.x * 1.7 + sin(q.y * 1.3)) * 0.5 + 0.5) * (sin(q.y * 1.9 + sin(q.x * 0.7)) * 0.5 + 0.5); q = q * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
              float glow = exp(-max(e, 0.0) * 5.0);
              vec3 zen = vec3(0.012, 0.016, 0.03), hor = vec3(0.09, 0.07, 0.11);
              vec3 cityGlow = vec3(0.16, 0.08, 0.12) * glow + vec3(0.03, 0.06, 0.1) * glow * glow;
              sky = mix(zen, hor, glow) + cityGlow * (0.6 + 0.8 * n) + vec3(0.05, 0.045, 0.06) * n * (1.0 - glow) * 0.6;
              k = smoothstep(uE0, uE1, e);
            }
            gl_FragColor = vec4(mix(uHaze, sky, k), 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        side: THREE.BackSide, depthWrite: false, fog: false,
      }));
      dome.renderOrder = -10; dome.frustumCulled = false; dome.name = 'skyDome'; s.add(dome); this.skyDome = dome; s.background = null;
    }
    s.fog = new THREE.FogExp2(b.fog.color, b.fog.density);
    this.hemi = new THREE.HemisphereLight(b.hemi.sky, b.hemi.ground, b.hemi.intensity); s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(b.sun.color, b.sun.intensity);
    this.sunDir = new THREE.Vector3(...b.sun.dir).normalize();
    sun.castShadow = true;
    sun.shadow.mapSize.set(this.Q.shadowSize, this.Q.shadowSize);
    const sc = sun.shadow.camera; sc.left = -75; sc.right = 75; sc.top = 75; sc.bottom = -75; sc.near = 5; sc.far = 450;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04; sun.shadow.radius = 3;
    s.add(sun, sun.target);

    this.city = new OsmCity(s, A, b, this.Q, A.osm);
    this.hud.setBuildings(this.city);
    this.breakables = new Breakables(this);
    this.safePos = this.city.safePos; this.bankPos = this.city.bankFront;

    // pooled street lights
    this.lampPool = [];
    const lampCol = b.night ? 0xffb070 : 0xffcf9a;
    for (let i = 0; i < this.Q.lampLights; i++) { const l = new THREE.PointLight(lampCol, 0, 30, 1.7); s.add(l); this.lampPool.push(l); }
    this.lampTimer = 0;
    // pooled siren lights
    this.sirenPool = [];
    for (let i = 0; i < this.Q.sirenLights; i++) { const l = new THREE.PointLight(i % 2 ? 0x2a5cff : 0xff1a22, 0, 26, 1.6); s.add(l); this.sirenPool.push(l); }
    // headlights (re-parented to the player car)
    this.heads = [];
    for (let i = 0; i < 2; i++) {
      const sp = new THREE.SpotLight(0xfff1dc, 0, 75, 0.46, 0.6, 1.3);
      sp.target = new THREE.Object3D();
      this.heads.push(sp);
    }
    // bank alarm strobes
    this.alarmMeshes = this.city.bankAlarm.map((p) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(10, 0.3, 0.2) })); m.position.copy(p); s.add(m); return m; });
    // safehouse beacon
    const beamMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 1.6, 0.6), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 3.2, 120, 24, 1, true), beamMat); beam.position.set(this.safePos.x, 60, this.safePos.z); s.add(beam); this.beam = beam;
    const ring = new THREE.Mesh(new THREE.RingGeometry(5.2, 6.0, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 3, 1.1), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(this.safePos.x, 0.06, this.safePos.z); this.city.groundGroup.add(ring); this.safeRing = ring;

    // FX
    this.sparks = new Particles(s, Math.round(700 * this.Q.particles), A.spark, true);
    this.smoke = new Particles(s, Math.round(900 * this.Q.particles), A.smoke, false);
    if (b.wet > 0) this.rain = new Rain(s, this.Q.rain);
    this.flames = new Particles(s, 240, A.softDot, true);
    this.skids = new Skids(this.city.groundGroup, 2200, b.skidAlpha);
    this.skids.mesh.parent.remove(this.skids.mesh); this.city.groundGroup.add(this.skids.mesh);

    // planar reflections for wet roads
    if (this.Q.reflection && b.wet > 0) {
      const sz = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      this.reflector = new Reflector(new THREE.PlaneGeometry(10, 10), { textureWidth: Math.round(sz.x * this.Q.reflScale), textureHeight: Math.round(sz.y * this.Q.reflScale), clipBias: 0.02, multisample: 0 });
      this.reflector.rotation.x = -Math.PI / 2; this.reflector.updateMatrixWorld(true);
      this._invRefl = this.reflector.matrixWorld.clone().invert();
      this.city.reflUniforms.tRefl.value = this.reflector.getRenderTarget().texture;
      this.city.reflUniforms.uReflOn.value = 1;
    }

    // safety net: if any injected shader (wet roads / facade window hash) fails to compile on a phone GPU, fall back to the plain PBR
    // material for the whole city instead of silently dropping roads (everything would render as bare ground)
    this.renderer.debug.onShaderError = (gl, program, vs, fs) => { console.warn('shader error, falling back to plain city materials'); this._shaderFail = true; };
    this.post = new Post(this.renderer, s, this.camera, b, this.Q);
    this.cockpit = new Cockpit(this);

    // cockpit digital cluster
    const cc = document.createElement('canvas'); cc.width = 512; cc.height = 200; this.clusterCanvas = cc; this.clusterCtx = cc.getContext('2d');
    this.clusterTex = new THREE.CanvasTexture(cc); this.clusterTex.colorSpace = THREE.SRGBColorSpace;
    this.cluster = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.094), new THREE.MeshBasicMaterial({ map: this.clusterTex, transparent: true, toneMapped: false, color: new THREE.Color(1.4, 1.4, 1.4) }));
    this.cluster.rotation.y = Math.PI;
    this.clusterT = 0;
  }

  // -------------------------------------------------------------- spawning
  makeSpec(typeKey, kind) {
    const H = this.build.handling, T = CAR_TYPES[typeKey];
    const s = { accel: H.accel * T.accel, top: H.top * T.top, brake: H.brake, grip: H.grip * T.grip, driftGrip: H.driftGrip, steer: H.steer, oversteer: H.oversteer, mass: T.mass * (kind === 'player' ? H.mass / 1.2 : 1), nitroBoost: kind === 'player' && H.nitro ? H.nitroBoost : 1 };
    if (kind === 'police') { s.accel = H.accel * 1.1; s.top = H.top * 0.99; s.grip = Math.max(9, H.grip); s.driftGrip = 4; s.oversteer = 0.8; s.steer = 1.05; }
    return s;
  }
  // door decals: raycast the body once per model to find the side panel surface, then stick a textured plane on it
  addDecals(car, which) {
    const tex = this.assets.decals && this.assets.decals[which]; if (!tex) return;
    this._decalCache = this._decalCache || new Map();
    const key = car.typeKey + which;
    let spots = this._decalCache.get(key);
    if (!spots) {
      spots = []; car.model.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(car.model.matrixWorld).invert(), rc = new THREE.Raycaster(), meshes = [];
      car.model.traverse((o) => { if (o.isMesh && !/glass|tire|rim|light|lamp/.test(o.material.name || '')) meshes.push(o); });
      const box = new THREE.Box3().setFromObject(car.model).applyMatrix4(inv);
      const y = box.min.y + (box.max.y - box.min.y) * 0.4, zc = (box.min.z + box.max.z) / 2;
      for (const sx of [1, -1]) {
        const o = new THREE.Vector3(sx * 4, y, zc).applyMatrix4(car.model.matrixWorld), d = new THREE.Vector3(-sx, 0, 0).transformDirection(car.model.matrixWorld);
        rc.set(o, d); const hit = rc.intersectObjects(meshes, false)[0];
        if (hit) { const p = hit.point.clone().applyMatrix4(inv); spots.push({ x: p.x + sx * 0.012, y: p.y, z: p.z, sx }); }
      }
      this._decalCache.set(key, spots);
    }
    if (!this._decalMat) this._decalMat = {};
    const mat = this._decalMat[which] || (this._decalMat[which] = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.35, metalness: 0.1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const g = new THREE.PlaneGeometry(1.5, 0.375);
    for (const s of spots) { const m = new THREE.Mesh(g, mat); m.position.set(s.x, s.y, s.z); m.rotation.y = s.sx > 0 ? Math.PI / 2 : -Math.PI / 2; m.renderOrder = 3; car.model.add(m); }
  }
  makeCar(typeKey, kind, color) {
    const T = CAR_TYPES[typeKey];
    let src;
    if (typeKey === 'police-car') src = this.assets.policeModel;
    else src = this.assets.models[kind === 'player' ? T.file : T.lod1] || this.assets.models[T.file];
    const b = this.build;
    if (typeKey !== 'concept-car' && src) src.userData.compact = true; // AI-capable models: merged materials + far LOD
    const car = new Car(src, typeKey, this.makeSpec(typeKey, kind), { kind, color, headIntensity: b.night ? 6 : 2.5, tailIntensity: b.tailBase });
    car.id = this.nextId++;
    if (b.night && (kind === 'player' || typeKey === 'concept-car')) for (const pm of car.paintMats) { pm.envMapIntensity = 2.4; if ('clearcoat' in pm) { pm.clearcoat = 1; pm.clearcoatRoughness = 0.04; } pm.color.offsetHSL(0, 0.05, 0.08); } // CP7: night paint picks up the city lights (no more black blob)
    if (this.qName === 'low' && kind !== 'player') car.body.traverse((o) => { if (o.isMesh) o.castShadow = false; }); // Low: AI cars use the contact blob only
    if (kind === 'police') { addLightBar(car); if (b.locale === 'tokyo') { car.strobe.blue.material.color.setRGB(8, 0.1, 0.12); car.strobe.blueC.setRGB(8, 0.1, 0.12); } }
    if (kind === 'police' || typeKey === 'yellow-taxi') this.addDecals(car, kind === 'police' ? 'police' : 'taxi');
    // soft contact shadow (ambient occlusion blob) so cars sit on the road
    if (!this.aoMat) {
      const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
      const g = x.createRadialGradient(64, 64, 8, 64, 64, 64); g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.55, 'rgba(0,0,0,0.75)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g; x.fillRect(0, 0, 128, 128);
      const t = new THREE.CanvasTexture(c);
      this.aoMat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, opacity: this.build.night ? 0.75 : 0.85, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
      this.aoGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    }
    const ao = new THREE.Mesh(this.aoGeo, this.aoMat);
    ao.scale.set(car.halfW * 2.5, 1, car.len * 1.12); ao.position.set(0, 0.025, (car.front + car.rear) / 2); ao.renderOrder = 1;
    car.root.add(ao);
    this.scene.add(car.root);
    return car;
  }
  removeCar(car) {
    this.scene.remove(car.root);
    for (const arr of [this.traffic, this.police, this.loose]) { const i = arr.indexOf(car); if (i >= 0) arr.splice(i, 1); }
    this.skids.lift(car.id + 'L'); this.skids.lift(car.id + 'R');
  }
  allCars() { return [this.player, ...this.police, ...this.traffic, ...this.loose]; }

  spawnTraffic(minD, maxD) {
    const p = this.player, C = this.city, E = C.edges;
    if (!this._edgeW) { let acc = 0; this._edgeW = E.map((e) => (acc += e.len * (e.lf + e.lb))); }
    const W = this._edgeW, tot = W[W.length - 1];
    for (let tries = 0; tries < 40; tries++) {
      const r = this.rng() * tot; let lo = 0, hi = W.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (W[m] < r) lo = m + 1; else hi = m; }
      const e = E[lo]; if (e.len < 8) continue;
      let dir = this.rng() < 0.5 ? 1 : -1; if ((dir > 0 ? e.lf : e.lb) === 0) dir = -dir; if ((dir > 0 ? e.lf : e.lb) === 0) continue;
      const s0 = 3 + this.rng() * (e.len - 6), pt = C.lanePoint(e, dir, 0, s0);
      const dist = p ? Math.hypot(pt.x - p.x, pt.z - p.z) : 999;
      if (dist < minD || dist > maxD) continue;
      if (this.allCars().some((c) => c && Math.hypot(c.x - pt.x, c.z - pt.z) < 12)) continue;
      const type = CIVILIAN_TYPES[(this.rng() * CIVILIAN_TYPES.length) | 0];
      const color = type === 'yellow-taxi' ? undefined : CIVILIAN_COLORS[(this.rng() * CIVILIAN_COLORS.length) | 0];
      const car = this.makeCar(type, 'traffic', color);
      car.driver = new TrafficDriver(car, this.rng, C);
      car.driver.spawnOn(e, dir, s0);
      car.h = pt.h; car.driver.update(0, []); car.sync(0);
      this.traffic.push(car);
      return car;
    }
    return null;
  }
  spawnCop(minD = 90, maxD = 170) {
    const p = this.player;
    let best = null, bestScore = -1e9;
    for (const n of this.city.nodes) {
      if (n.e.length < 2) continue;
      const x = n.x, z = n.z; const d = Math.hypot(x - p.x, z - p.z);
      if (d < minD || d > maxD) continue;
      if (this.allCars().some((c) => Math.hypot(c.x - x, c.z - z) < 10)) continue;
      const vis = this.city.lineOfSight(x, z, p.x, p.z);
      const score = (vis ? -50 : 0) + this.rng() * 30 - Math.abs(d - (minD + maxD) / 2) * 0.2;
      if (score > bestScore) { bestScore = score; best = [x, z]; }
    }
    if (!best) return null;
    const car = this.makeCar('police-car', 'police');
    const h = Math.atan2(p.x - best[0], p.z - best[1]);
    car.place(best[0] + Math.cos(h) * -2.5, best[1] - Math.sin(h) * -2.5, h);
    car.vx = Math.sin(h) * 14; car.vz = Math.cos(h) * 14;
    car.driver = new PoliceDriver(car, this.city, this.police.length);
    car.strobePhase = this.rng();
    this.police.push(car);
    return car;
  }

  attachPlayerRig(car) {
    for (let i = 0; i < 2; i++) {
      const sp = this.heads[i], sx = i ? -0.62 : 0.62;
      car.body.add(sp, sp.target);
      sp.position.set(sx, 0.72, car.front - 0.3);
      sp.target.position.set(sx * 1.6, 0.0, car.front + 24);
      sp.intensity = this.build.headlight;
    }
    car.fitCabin(this.build.night);
    this.cockpit.attach(car);
    car.rigDetails();
    car.body.add(this.cluster);
    if (!this.cabinLight) this.cabinLight = new THREE.PointLight(this.build.night ? 0x8fb4ff : 0xffc69a, 0, 2.2, 1.5);
    car.body.add(this.cabinLight);
    this.cabinLight.position.set(car.swPos.x * 0.3, car.swPos.y + 0.45, car.swPos.z - 0.1);
    this.cluster.position.set(car.swPos.x, car.swPos.y + 0.13, car.swPos.z + 0.26);
    this.cluster.rotation.set(-0.35, Math.PI, 0, 'YXZ');
  }

  resetRun(initial) {
    if (this.breakables) this.breakables.reset();
    if (this.walker) this.scene.remove(this.walker.root);
    this.onFoot = false; this.lookToggle = false; this.hazards = false; this.nitroBurst = 0;
    for (const c of [...this.traffic, ...this.police, ...this.loose]) this.removeCar(c);
    if (this.player) this.scene.remove(this.player.root);
    const pc = this.build.player;
    this.player = this.makeCar(pc.model, 'player', pc.color);
    const sp = this.city.startPos; this.player.place(sp.x, sp.z, sp.h);
    this.attachPlayerRig(this.player);
    for (let k = 0; k < this.Q.traffic; k++) this.spawnTraffic(24, 400);
    this.stars = 0; this.heatProg = 0; this.evade = 0; this.seen = false; this.bust = 0;
    this.loot = 48000; this.bonus = 0; this.timeLeft = RUN_TIME; this.runTime = 0;
    this.nitro = 1; this.copTimer = 0; this.driftScore = 0; this.driftIdle = 0;
    this.stats = { topSpeed: 0, maxStars: 0, takedowns: 0, nearMiss: 0, drift: 0, jacked: 0, crashes: 0 };
    this.shake = 0; this.flash = 0; this.lastPrompt = '';
    this.camPos = null; this.slowmo = 1;
    this.hud.lastStars = -1;
  }

  // ---------------------------------------------------------------- states
  toTitle() {
    this.state = 'title';
    $('loading').classList.add('hide');
    $('title').classList.add('show');
    this.hud.show(false);
  }
  start() {
    if (this.state === 'play') return;
    this.audio.init();
    if (this.state !== 'title') this.resetRun(false);
    $('title').classList.remove('show'); $('results').classList.remove('show'); $('pause').classList.remove('show');
    this.hud.show(true);
    this.state = 'play';
    this.camPos = null;
    this.stars = 1; this.stats.maxStars = 1; this.heatProg = 0.2;
    this.spawnCop(55, 110); this.spawnCop(90, 170);
    this.hud.popup('<b>BANK ALARM TRIGGERED</b><br><small>Lose the cops · reach the safehouse</small>', 'big');
    this.audio.blip(660, 0.15);
  }
  pause(v) {
    { const lw = document.getElementById('liveWrap'); if (lw) lw.classList.remove('open'); }
    if (v && this.state === 'play') { this.state = 'paused'; $('pause').classList.add('show'); }
    else if (!v && this.state === 'paused') { this.state = 'play'; $('pause').classList.remove('show'); this.last = performance.now(); }
  }
  endRun(escaped, reason) {
    if (this.state !== 'play') return;
    this.state = 'results';
    this.hud.show(false);
    const s = this.stats;
    const timeBonus = escaped ? Math.round(this.timeLeft * 120) : 0;
    const total = escaped ? this.loot + this.bonus + timeBonus : 0;
    $('resTitle').textContent = escaped ? 'ESCAPED' : 'BUSTED';
    $('resTitle').className = escaped ? 'ok' : 'bad';
    $('resReason').textContent = reason;
    const rows = [
      ['Loot', escaped ? fmtMoney(this.loot) : `<s>${fmtMoney(this.loot)}</s> seized`],
      ['Stunt bonus', fmtMoney(this.bonus)], ['Time bonus', fmtMoney(timeBonus)],
      ['Time on the run', fmtTime(this.runTime)], ['Top speed', Math.round(s.topSpeed * 3.6) + ' km/h'],
      ['Max heat', '★'.repeat(s.maxStars) || '—'], ['Cop takedowns', s.takedowns], ['Near misses', s.nearMiss], ['Cars jacked', s.jacked],
    ];
    $('resRows').innerHTML = rows.map(([a, b]) => `<div><span>${a}</span><b>${b}</b></div>`).join('');
    $('resTotal').textContent = fmtMoney(total);
    setTimeout(() => $('results').classList.add('show'), 900);
    this.audio.blip(escaped ? 990 : 220, 0.4);
  }

  // ----------------------------------------------------------------- input
  bindInput() {
    addEventListener('keydown', (e) => {
      const k = e.code; this.keys.add(k);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(k)) e.preventDefault();
      if (this.state === 'title' && (k === 'Enter' || k === 'Space')) this.start();
      else if (this.state === 'results' && k === 'Enter') this.start();
      else if (k === 'KeyC' && this.state === 'play') this.toggleCam();
      else if ((k === 'Escape' || k === 'KeyP')) this.pause(this.state === 'play');
      else if (k === 'KeyE' && this.state === 'play') this.stealClosest();
      else if (k === 'KeyF' && this.state === 'play') (this.onFoot ? this.getIn() : this.getOut());
      else if (k === 'KeyH' && this.state === 'play') this.horn();
      else if (k === 'KeyZ' && this.state === 'play') this.hazards = !this.hazards;
      else if (k === 'KeyR' && (this.state === 'play' || this.state === 'paused')) { $('pause').classList.remove('show'); this.state = 'results'; this.start(); }
      else if (k === 'KeyM') this.audio.muted = !this.audio.muted;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.pause(true); });
    const touchable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (touchable) document.body.classList.add('touch');
    if (!this.build.handling.nitro) $('tNitro').style.display = 'none';
    const hold = (id, key) => { // one active pointer per pad; capture so sliding off the pad doesn't stick or double-fire
      const el = $(id); if (!el) return; let pid = null;
      const on = (e) => { e.preventDefault(); if (pid !== null) return; pid = e.pointerId; try { el.setPointerCapture(pid); } catch (_) {} this.touch[key] = 1; el.classList.add('down'); this.audio.init(); };
      const off = (e) => { if (e.pointerId !== pid) return; e.preventDefault(); pid = null; this.touch[key] = 0; el.classList.remove('down'); };
      el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    };
    hold('tLeft', 'left'); hold('tRight', 'right'); hold('tGas', 'throttle'); hold('tBrake', 'brake');
    if (this.build.handling.nitro) document.body.classList.add('nitro');
  }
  bindUI() {
    const q = this.qName;
    const setQ = (v) => { localStorage.setItem('rt_quality', v); const u = new URL(location.href); u.searchParams.set('q', v); location.href = u.toString(); };
    document.querySelectorAll('.qbtn').forEach((b) => { b.textContent = `Graphics: ${q.toUpperCase()}`; b.onclick = (e) => { e.stopPropagation(); setQ(q === 'low' ? 'high' : q === 'high' ? 'ultra' : 'low'); }; });
    $('title').addEventListener('click', (e) => { if (e.target.closest('a,button')) return; this.start(); });
    $('btnPlay').onclick = (e) => { e.stopPropagation(); this.start(); };
    $('btnResume').onclick = () => this.pause(false);
    const muteLbl = () => { const b = $('btnMute'); if (b) b.innerHTML = `<span>Sound: ${this.audio.muted ? 'Off' : 'On'}</span>`; };
    if ($('btnMute')) { muteLbl(); $('btnMute').onclick = (e) => { e.stopPropagation(); this.audio.muted = !this.audio.muted; try { localStorage.setItem('rt_muted', this.audio.muted ? '1' : '0'); } catch (_) {} muteLbl(); }; }
    try { if (localStorage.getItem('rt_muted') === '1') { this.audio.muted = true; muteLbl(); } } catch (_) {}
    $('btnRestart').onclick = () => { $('pause').classList.remove('show'); this.state = 'results'; this.start(); };
    $('btnAgain').onclick = () => this.start();
    $('hudPause').onclick = () => this.pause(true);
    $('menuBtn').onclick = (e) => { e.stopPropagation(); this.pause(true); };
    $('btnMainMenu').onclick = () => { $('pause').classList.remove('show'); this.state = 'results'; this.resetRun(false); this.toTitle(); };
    const lw = $('liveWrap');
    $('liveBtn').onclick = (e) => { e.stopPropagation(); lw.classList.toggle('open'); $('liveBtn').setAttribute('aria-expanded', lw.classList.contains('open')); this.buildLiveMenu(); this.audio.init(); };
    addEventListener('pointerdown', (e) => { if (!e.target.closest('#liveWrap')) lw.classList.remove('open'); });
    $('liveMenu').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || b.disabled) return; this.runAction(b.dataset.a); if (!['look', 'hazard'].includes(b.dataset.a)) lw.classList.remove('open'); this.buildLiveMenu(); });
    $('hudCam').onclick = () => this.toggleCam();
    $('tJack').onclick = () => this.tryCarjack();
    $('buildTag').textContent = `BUILD ${this.buildId} · ${this.build.name.toUpperCase()}`;
    $('buildTagline').textContent = this.build.tagline;
  }
  // ------------------------------------------------------- live actions
  liveActions() {
    const inCar = !this.onFoot, slow = this.player.speed < 3, play = this.state === 'play';
    const jc = inCar ? this.jackCandidate() : this.walkCandidate(true);
    const own = this.onFoot && this.walkCandidate(false) === this.player;
    const A = [];
    if (inCar) A.push({ a: 'out', i: '🚪', t: 'Get out of car', s: slow ? 'Step out and walk' : 'Stop the car first', on: play && slow });
    else A.push({ a: 'in', i: '🚗', t: 'Get in car', s: own ? 'Back behind the wheel' : (this.walkCandidate(false) ? 'Get in the nearest car' : 'Walk up to a car'), on: play && !!this.walkCandidate(false) });
    A.push({ a: 'steal', i: '🔑', t: 'Steal closest vehicle', s: jc ? `${CAR_TYPES[jc.typeKey].name} nearby` + (this.stars && !this.seen ? ' · drops heat' : '') : (inCar ? 'Stop next to a car' : 'Walk up to a car'), on: play && !!jc && jc !== this.player });
    A.push({ a: 'cam', i: '🎥', t: 'Switch camera', s: this.onFoot ? 'Only while driving' : (this.camMode === 'chase' ? 'To cockpit view' : 'To chase view'), on: play && inCar });
    A.push({ a: 'look', i: '👀', t: 'Look back', s: this.lookToggle ? 'On · tap to stop' : 'See who is behind you', on: play, cls: this.lookToggle ? 'on' : '' });
    if (this.build.handling.nitro) A.push({ a: 'nitro', i: '🔥', t: 'Nitro', s: `${Math.round(this.nitro * 100)}% charged`, on: play && inCar && this.nitro > 0.2 });
    A.push({ a: 'horn', i: '📯', t: 'Horn', s: 'Clear the road', on: play && inCar });
    A.push({ a: 'hazard', i: '⚠️', t: 'Hazard lights', s: this.hazards ? 'On' : 'Off', on: play && inCar, cls: this.hazards ? 'on' : '' });
    return A;
  }
  buildLiveMenu() {
    const m = $('liveMenu'); if (!m || !$('liveWrap').classList.contains('open')) return;
    const html = this.liveActions().map((x) => `<button role="menuitem" data-a="${x.a}" class="${x.cls || ''}" ${x.on ? '' : 'disabled'}><span class="i">${x.i}</span><span>${x.t}<small>${x.s}</small></span></button>`).join('');
    if (html !== this._liveHtml) { m.innerHTML = html; this._liveHtml = html; }
  }
  runAction(a) {
    if (a === 'out') this.getOut(); else if (a === 'in') this.getIn(); else if (a === 'steal') this.stealClosest();
    else if (a === 'cam') this.toggleCam(); else if (a === 'look') this.lookToggle = !this.lookToggle;
    else if (a === 'nitro') this.nitroBurst = 2.5; else if (a === 'horn') this.horn(); else if (a === 'hazard') this.hazards = !this.hazards;
  }
  horn() { if (this.onFoot) return; this.audio.horn && this.audio.horn(); for (const c of this.traffic) if (Math.hypot(c.x - this.player.x, c.z - this.player.z) < 25 && c.driver) c.driver.cruise = Math.min(14, (c.driver.cruise || 10) + 2); }
  focus() { return this.onFoot ? this.walker : this.player; }
  walkCandidate(stealOnly) {
    if (!this.onFoot) return null; const w = this.walker; let best = null, bd = 4.8;
    for (const c of [this.player, ...this.traffic, ...this.loose]) { if (!c || c.disabled || c.speed > 6 || (stealOnly && c === this.player)) continue; const d = Math.hypot(c.x - w.x, c.z - w.z) - c.halfW; if (d < bd) { bd = d; best = c; } }
    return best;
  }
  getOut() {
    if (this.onFoot || this.player.speed > 3 || this.state !== 'play') return;
    if (!this.walker) { this.walker = new Walker(this.build.night); }
    const p = this.player, side = this.city.driveLeft ? -1 : 1;
    const lx = Math.cos(p.h) * side, lz = -Math.sin(p.h) * side;
    this.walker.place(p.x + lx * (p.halfW + 0.7), p.z + lz * (p.halfW + 0.7), p.h);
    this.scene.add(this.walker.root); this.onFoot = true; this._camBefore = this.camMode; this.camMode = 'chase'; this.camPos = null;
    p.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, nitro: 0 }; p.setBrakeLights(false);
    this.hud.popup('ON FOOT · find a ride'); this.audio.door(true); this.audio.door(false, 0.85);
  }
  getIn() {
    const c = this.walkCandidate(false); if (!c) return;
    this.scene.remove(this.walker.root); this.onFoot = false; this.camPos = null; this.camMode = this._camBefore || 'chase';
    if (c !== this.player) this.tryCarjack(c, true); else { this.audio.door(true); this.audio.door(false, 0.6); }
  }
  stealClosest() { if (this.onFoot) { const c = this.walkCandidate(true); if (c) { this.scene.remove(this.walker.root); this.onFoot = false; this.camPos = null; this.camMode = this._camBefore || 'chase'; this.tryCarjack(c, true); } } else this.tryCarjack(); }
  pushOutWalker() {
    const w = this.walker, r = 0.35; this.city.query(w.x, w.z, 3, this._q);
    for (const b of this._q) { if (b.poly) { const c = circlePoly(w.x, w.z, r, b.poly); if (c) { w.x += c.nx * c.pen; w.z += c.nz * c.pen; } continue; } const cx = clamp(w.x, b.minx, b.maxx), cz = clamp(w.z, b.minz, b.maxz); const dx = w.x - cx, dz = w.z - cz, d = Math.hypot(dx, dz); if (d < r) { if (d > 1e-4) { w.x = cx + dx / d * r; w.z = cz + dz / d * r; } else w.x = b.maxx + r; } }
    for (const c of this.allCars()) { const dx = w.x - c.x, dz = w.z - c.z, d = Math.hypot(dx, dz), R = c.halfW + 0.45; if (d < R && d > 1e-4) { w.x = c.x + dx / d * R; w.z = c.z + dz / d * R; } }
  }
  audioState(p) {
    const f = this.focus(), hasSir = this.stars > 0 && this.state === 'play';
    const me = this.onFoot ? { x: f.x, z: f.z, h: f.h || 0, vx: 0, vz: 0 } : { x: p.x, z: p.z, h: p.h, vx: p.vx, vz: p.vz };
    const pick = (arr, max, pr) => { const o = []; for (const c of arr) { if (c.disabled && pr) continue; const d = Math.hypot(c.x - me.x, c.z - me.z); if (d < (pr ? 300 : 90)) o.push([d, c]); } o.sort((a, b) => a[0] - b[0]); return o.slice(0, max).map(([, c]) => ({ x: c.x, z: c.z, vx: c.vx, vz: c.vz, speed: c.speed, pitch: 0.92 + ((c.id || 0) % 7) * 0.025 })); };
    const slip = Math.max(Math.abs(p.vL || 0) / 7, p.input.brake > 0.6 && p.speed > 22 ? 0.45 : 0, p.input.handbrake && p.speed > 6 ? 0.85 : 0, p.input.throttle > 0.9 && p.speed > 0.5 && p.speed < 7 ? 0.3 : 0);
    return { speed: p.speed, throttle: this.onFoot ? 0 : p.input.throttle, brake: p.input.brake, slip: this.onFoot ? 0 : slip, nitro: p.nitroOn, cockpit: this.camMode === 'cockpit' && !this.onFoot, onFoot: this.onFoot, silent: this.onFoot, L: me, sirens: hasSir ? pick(this.police, 4, true) : [], traffic: pick(this.traffic, 3, false) };
  }
  toggleCam() { if (this.onFoot) return; this.camMode = this.camMode === 'chase' ? 'cockpit' : 'chase'; this.camPos = null; }
  readInput() {
    const k = this.keys, t = this.touch;
    const up = k.has('KeyW') || k.has('ArrowUp') || t.throttle, dn = k.has('KeyS') || k.has('ArrowDown') || t.brake;
    const lf = k.has('KeyA') || k.has('ArrowLeft') || t.left, rt = k.has('KeyD') || k.has('ArrowRight') || t.right;
    const inp = this.player.input;
    if (window.__rt.autoInput) Object.assign(inp, window.__rt.autoInput);
    else {
      inp.throttle = up ? 1 : 0; inp.brake = dn ? 1 : 0; inp.steer = (lf ? 1 : 0) - (rt ? 1 : 0);
      // brake + steer at speed = handbrake drift (touch-friendly); Space also works
      const autoDrift = t.brake && (t.left || t.right) && this.player.speed > 24;
      inp.handbrake = k.has('Space') || t.hb || autoDrift ? 1 : 0;
      if (autoDrift) inp.brake = 0.25;
      inp.nitro = (k.has('ShiftLeft') || k.has('ShiftRight') || t.nitro || this.nitroBurst > 0) && this.build.handling.nitro && this.nitro > 0.02 ? 1 : 0;
    }
    if (this.onFoot) { this.walkIn = { throttle: inp.throttle || 0, brake: inp.brake || 0, steer: inp.steer || 0 }; inp.throttle = 0; inp.brake = 0; inp.steer = 0; inp.handbrake = 1; inp.nitro = 0; }
    if (!this.build.handling.nitro) inp.nitro = 0;
  }

  // -------------------------------------------------------------- carjack
  jackCandidate() {
    const p = this.player; if (p.speed > 3.5) return null;
    let best = null, bd = 6.5;
    for (const c of [...this.traffic, ...this.loose]) { if (c.disabled) continue; const d = Math.hypot(c.x - p.x, c.z - p.z); if (d < bd) { bd = d; best = c; } }
    return best;
  }
  tryCarjack(target, fromFoot) {
    const c = target || this.jackCandidate(); if (!c) return;
    const old = this.player;
    if (c.driver && fromFoot) { c.vx = c.vz = 0; }
    old.kind = 'loose'; old.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, nitro: 0 }; old.setBrakeLights(false);
    this.loose.push(old);
    const i = this.traffic.indexOf(c); if (i >= 0) this.traffic.splice(i, 1);
    const j = this.loose.indexOf(c); if (j >= 0) this.loose.splice(j, 1);
    c.driver = null; c.kind = 'player'; c.spec = this.makeSpec(c.typeKey, 'player'); c.mass = c.spec.mass;
    c.vx *= 0.2; c.vz *= 0.2;
    this.player = c;
    this.attachPlayerRig(c);
    this.stats.jacked++;
    if (!this.seen && this.stars > 0) { this.stars--; this.evade = 0; this.hud.popup('NEW RIDE · <b>HEAT DOWN</b>', 'good'); }
    else this.hud.popup(`CARJACKED · <b>${CAR_TYPES[c.typeKey].name.toUpperCase()}</b>`);
    this.audio.jack();
  }

  // --------------------------------------------------------------- physics
  resolveWorld(car) {
    const fx = Math.sin(car.h), fz = Math.cos(car.h), r = car.radius;
    let maxImp = 0, cx = 0, cz = 0;
    for (const off of car.circleOffs) {
      let px = car.x + fx * off, pz = car.z + fz * off;
      this.city.query(px, pz, r + 1, this._q);
      const hit = (nx, nz, pen, qx, qz) => {
        car.x += nx * pen; car.z += nz * pen; px += nx * pen; pz += nz * pen;
        const vn = car.vx * nx + car.vz * nz;
        if (vn < 0) {
          car.vx -= 1.3 * vn * nx; car.vz -= 1.3 * vn * nz;
          car.vx *= 0.96; car.vz *= 0.96;
          car.yawRate += (nx * fz - nz * fx) * (-vn) * 0.05 * (off >= 0 ? 1 : -1);
          if (-vn > maxImp) { maxImp = -vn; cx = qx; cz = qz; }
        }
      };
      for (const b of this._q) {
        if (b.poly) { if (px < b.minx - r || px > b.maxx + r || pz < b.minz - r || pz > b.maxz + r) continue; const c = circlePoly(px, pz, r, b.poly); if (c) hit(c.nx, c.nz, c.pen, c.qx, c.qz); continue; }
        const qx = clamp(px, b.minx, b.maxx), qz = clamp(pz, b.minz, b.maxz);
        const dx = px - qx, dz = pz - qz, d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 < 1e-8) {
          const l = px - b.minx, rr = b.maxx - px, t = pz - b.minz, bt = b.maxz - pz, m = Math.min(l, rr, t, bt);
          if (m === l) hit(-1, 0, l + r, px, pz); else if (m === rr) hit(1, 0, rr + r, px, pz); else if (m === t) hit(0, -1, t + r, px, pz); else hit(0, 1, bt + r, px, pz);
        } else { const d = Math.sqrt(d2); hit(dx / d, dz / d, r - d, qx, qz); }
      }
      for (const pl of this.city.queryPoles(px, pz)) {
        const dx = px - pl.x, dz = pz - pl.z, rr = r + pl.r, d2 = dx * dx + dz * dz;
        if (d2 < rr * rr && d2 > 1e-8) {
          const d = Math.sqrt(d2), nx = dx / d, nz = dz / d;
          if (pl.fb) { this.breakables.pushFallen(pl, car, nx, nz, rr - d); px = car.x + fx * off; pz = car.z + fz * off; continue; } // lying pole: gets shoved
          if (pl.br && this.breakables) { const res = this.breakables.hit(pl, car, nx, nz, -(car.vx * nx + car.vz * nz)); if (res) { if (res.imp > maxImp) { maxImp = res.imp; cx = pl.x; cz = pl.z; } continue; } }
          hit(nx, nz, rr - d, pl.x, pl.z);
        }
      }
    }
    const [bx0, bz0, bx1, bz1] = this.city.bounds;
    if (car.x < bx0) { car.x = bx0; car.vx = Math.abs(car.vx) * 0.3; } if (car.x > bx1) { car.x = bx1; car.vx = -Math.abs(car.vx) * 0.3; }
    if (car.z < bz0) { car.z = bz0; car.vz = Math.abs(car.vz) * 0.3; } if (car.z > bz1) { car.z = bz1; car.vz = -Math.abs(car.vz) * 0.3; }
    return maxImp > 0 ? { imp: maxImp, x: cx, z: cz } : null;
  }
  collidePair(a, b) {
    const dx0 = b.x - a.x, dz0 = b.z - a.z;
    if (dx0 * dx0 + dz0 * dz0 > 49) return null;
    const afx = Math.sin(a.h), afz = Math.cos(a.h), bfx = Math.sin(b.h), bfz = Math.cos(b.h);
    let best = null;
    for (const oa of a.circleOffs) for (const ob of b.circleOffs) {
      const ax = a.x + afx * oa, az = a.z + afz * oa, bx = b.x + bfx * ob, bz = b.z + bfz * ob;
      const dx = bx - ax, dz = bz - az, rr = a.radius + b.radius, d2 = dx * dx + dz * dz;
      if (d2 < rr * rr) { const d = Math.sqrt(d2) || 0.001, pen = rr - d; if (!best || pen > best.pen) best = { pen, nx: dx / d, nz: dz / d, x: (ax + bx) / 2, z: (az + bz) / 2 }; }
    }
    if (!best) return null;
    const ma = a.kind === 'traffic' ? 6 : a.mass, mb = b.kind === 'traffic' ? 6 : b.mass;
    const { nx, nz, pen } = best, ia = 1 / ma, ib = 1 / mb, s = ia + ib;
    a.x -= nx * pen * ia / s; a.z -= nz * pen * ia / s; b.x += nx * pen * ib / s; b.z += nz * pen * ib / s;
    const vrel = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
    let impact = 0;
    if (vrel < 0) {
      const j = -(1 + 0.3) * vrel / s;
      a.vx -= j * ia * nx; a.vz -= j * ia * nz; b.vx += j * ib * nx; b.vz += j * ib * nz;
      impact = -vrel;
      const kick = impact * 0.06;
      a.yawRate += (Math.random() - 0.5) * kick * ib / s * 2; b.yawRate += (Math.random() - 0.5) * kick * ia / s * 2;
    }
    best.impact = impact;
    return best;
  }

  physics(dt) {
    const p = this.player;
    for (const c of this.police) c.step(dt);
    for (const c of this.loose) { c.input.throttle = 0; c.input.steer = 0; c.input.brake = 0; c.input.handbrake = 1; c.step(dt); }
    if (this.state === 'play') { p.offRoad = this.city.roadDist ? this.city.roadDist(p.x, p.z) > 3.2 : false; p.step(dt); }
    const dyn = [p, ...this.police, ...this.loose];
    for (const c of dyn) {
      const h = this.resolveWorld(c);
      if (h && h.imp > 3) this.onImpact(c, null, h.imp, h.x, h.z);
    }
    if (this.breakables) this.breakables.update(dt);
    const all = this.allCars();
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.kind === 'traffic' && b.kind === 'traffic') continue;
      const r = this.collidePair(a, b);
      if (r && r.impact > 1.2) this.onImpact(a, b, r.impact, r.x, r.z);
    }
  }
  onImpact(a, b, imp, x, z) {
    const p = this.player;
    const involvesPlayer = a === p || b === p;
    for (const c of [a, b]) {
      if (!c) continue;
      if (imp > 3.5 && c.damageAt) c.damageAt(x, z, imp);
      if (c.kind === 'traffic' && imp > 2.2) { // knock it loose
        const i = this.traffic.indexOf(c); this.traffic.splice(i, 1); c.kind = 'loose'; c.driver = null; c.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, nitro: 0 }; this.loose.push(c); c.setBrakeLights(false);
      }
      if (c.kind === 'police' && !c.disabled && imp > 6 && this.time - (c.lastDmg || 0) > 0.25) {
        c.lastDmg = this.time;
        c.health -= imp * (involvesPlayer ? 2.6 : 1.6);
        if (c.health <= 0) this.disableCop(c, involvesPlayer);
      }
    }
    if (imp > 3) {
      const n = Math.min(40, (6 + imp * 2.2) * this.Q.particles) | 0;
      for (let i = 0; i < n; i++) {
        const a2 = Math.random() * Math.PI * 2, sp = 3 + Math.random() * imp * 0.7;
        this.sparks.spawn(x, 0.4 + Math.random() * 0.6, z, Math.cos(a2) * sp, 1.5 + Math.random() * 4, Math.sin(a2) * sp, 0.35 + Math.random() * 0.5, 0.09, 0.02, 6, 3.2, 1.1, 1, 9, 1.2);
      }
      if (imp > 6) for (let i = 0; i < 5; i++) { const c = this.build.smokeColor; this.smoke.spawn(x + (Math.random() - 0.5), 0.6, z + (Math.random() - 0.5), (Math.random() - 0.5) * 2, 0.8, (Math.random() - 0.5) * 2, 1.4, 1.2, 4.5, c[0], c[1], c[2], 0.35, -0.3, 1.2); }
    }
    if (!involvesPlayer && imp > 5 && this.state === 'play' && Math.hypot(x - p.x, z - p.z) < 45) this.audio.crash(imp * 0.55);
    if (involvesPlayer && this.state === 'play') {
      const other = a === p ? b : a;
      if (imp > 3) { this.shake = Math.min(1.2, this.shake + imp * 0.06); if (imp > 6) this._camRec = 0.6; this.audio.crash(imp); this.stats.crashes++; }
      if (imp > 9) { this.flash = Math.min(1, imp / 25); }
      if (other && other.kind === 'police' && imp > 4) this.heatProg += 0.05;
    }
  }
  disableCop(c, byPlayer) {
    c.disabled = true; c.health = 0; c.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, nitro: 0 };
    c.disabledAt = this.time;
    if (c.strobe) { c.strobe.red.material.color.setRGB(0.05, 0.01, 0.01); c.strobe.blue.material.color.setRGB(0.01, 0.01, 0.05); }
    if (byPlayer && this.state === 'play') {
      this.stats.takedowns++; this.bonus += 2500; this.heatProg += 0.3;
      this.hud.popup('<b>TAKEDOWN!</b> +$2,500', 'big hot'); this.slowmo = 0.35; this.audio.blip(330, 0.2);
      if (this.build.handling.nitro) this.nitro = Math.min(1, this.nitro + 0.35);
    }
  }

  spawnCopAt(x, z, h, v) {
    const car = this.makeCar('police-car', 'police');
    car.place(x, z, h); car.vx = Math.sin(h) * v; car.vz = Math.cos(h) * v;
    car.driver = new PoliceDriver(car, this.city, this.police.length); car.strobePhase = this.rng();
    this.police.push(car); return car;
  }
  // test / debug helper: park a car beside the player (or the walker)
  spawnNear(type = 'yellow-taxi', lat = 3.2, ahead = 0) {
    const f = this.focus(), h = this.player.h, fx = Math.sin(h), fz = Math.cos(h), rx = -fz, rz = fx;
    const car = this.makeCar(type, 'loose', type === 'yellow-taxi' ? undefined : 0xe8e6e0);
    car.place(f.x + rx * lat + fx * ahead, f.z + rz * lat + fz * ahead, h);
    car.input = { throttle: 0, brake: 0, steer: 0, handbrake: 1, nitro: 0 };
    this.loose.push(car); return car;
  }
  stageChase() { // test helper: a staged pursuit on a long straight
    for (const c of [...this.police]) this.removeCar(c);
    const C = this.city, e = C.mainEdges.reduce((a, b) => (b.len > a.len ? b : a));
    const dir = e.lf > 0 ? 1 : -1, q = C.lanePoint(e, dir, 0, Math.min(e.len * 0.5, 60)), p = this.player, x = q.x, z = q.z, h = q.h;
    p.place(x, z, h); p.vx = Math.sin(h) * 30; p.vz = Math.cos(h) * 30;
    const fx = Math.sin(h), fz = Math.cos(h), rx = -fz, rz = fx;
    for (const c of [...this.traffic]) if (Math.hypot(c.x - x, c.z - z) < 90) this.removeCar(c);
    for (const [lat, back, v] of [[2.2, 7, 30.5], [-1.0, 15, 31], [0.6, 26, 31]]) this.spawnCopAt(x + rx * lat - fx * back, z + rz * lat - fz * back, h, v);
    this.stars = 3; this.heatProg = 0.5; this.camPos = null; this.bust = 0;
  }

  // ------------------------------------------------------------ game logic
  evadeNeed() { return 12 + this.stars * 4; } // CP7: 16 s at 1 star, 32 s at 5 stars, one star at a time (search phase)
  logic(dt) {
    const p = this.player;
    this.runTime += dt; this.timeLeft -= dt;
    this.stats.topSpeed = Math.max(this.stats.topSpeed, p.speed);
    // heat
    this.seen = this.police.some((c) => !c.disabled && c.driver.sees);
    if (this.stars > 0) {
      if (this.seen) { this.evade = 0; this.heatProg += dt * (0.012 + 0.006 * this.stars) * (p.speed > 30 ? 1.5 : 1); }
      else {
        this.evade += dt;
        if (this.evade > this.evadeNeed()) {
          this.stars--; this.evade = 0; this.heatProg = 0.25;
          this.hud.popup(this.stars ? '<b>HEAT DOWN</b>' : '<b>COPS LOST</b> · you\'re clear', 'good'); this.audio.blip(880, 0.12);
        }
      }
      if (this.heatProg >= 1) {
        if (this.stars < 5) { this.stars++; this.hud.popup(`<b>HEAT LEVEL ${this.stars}</b>`, 'hot'); this.hud.flash('rgba(255,30,40,0.35)'); this.audio.blip(440, 0.18); }
        this.heatProg = 0.05;
      }
    } else { this.heatProg = Math.max(0, this.heatProg - dt * 0.05); if (this.seen) { this.stars = 1; this.heatProg = 0.3; this.hud.popup('<b>SPOTTED!</b>', 'hot'); } }
    this.stats.maxStars = Math.max(this.stats.maxStars, this.stars);
    // police population
    this.copTimer -= dt;
    const want = Math.min(COPS_BY_HEAT[this.stars], this.Q.maxCops);
    const active = this.police.filter((c) => !c.disabled).length;
    if (active < want && this.copTimer <= 0) { this.spawnCop(); this.copTimer = 3.5 - this.stars * 0.4; }
    for (const c of [...this.police]) {
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      if (d > 260 || (c.disabled && d > 90 && this.time - c.disabledAt > 6) || (this.stars === 0 && d > 70 && !c.driver.sees) || (active > want + 1 && d > 120 && !c.driver.sees)) this.removeCar(c);
    }
    // busted
    let near = 0; const F = this.focus();
    for (const c of this.police) if (!c.disabled && Math.hypot(c.x - F.x, c.z - F.z) < (this.onFoot ? 6 : 8)) near++;
    if (near && F.speed < (this.onFoot ? 9 : 2.5)) this.bust += dt * (1 + 0.4 * (near - 1)); else this.bust = Math.max(0, this.bust - dt * 1.6);
    if (this.bust >= 3) return this.endRun(false, `Boxed in by ${near} unit${near > 1 ? 's' : ''}. The loot is evidence now.`);
    // safehouse
    const ds = Math.hypot(F.x - this.safePos.x, F.z - this.safePos.z);
    if (ds < 7) {
      if (this.stars <= 2) return this.endRun(true, this.stars ? 'Garage door down. They never saw where you went.' : 'Clean getaway. Nobody followed you home.');
      if (!this._hotWarn || this.time - this._hotWarn > 3) { this._hotWarn = this.time; this.hud.popup('TOO HOT — LOSE THE COPS FIRST', 'hot'); }
    }
    if (this.timeLeft <= 0) return this.endRun(this.stars <= 2, this.stars <= 2 ? 'The heat died down. Extraction complete.' : 'Out of time with the whole precinct on you.');
    // drift scoring
    if (p.drifting) { this.driftScore += p.speed * dt * 6; this.driftIdle = 0; if (this.build.handling.nitro) this.nitro = Math.min(1, this.nitro + dt * 0.12); }
    else { this.driftIdle += dt; if (this.driftIdle > 0.45 && this.driftScore > 60) { const v = Math.round(this.driftScore / 10) * 10; this.bonus += v; this.stats.drift += v; this.hud.popup(`DRIFT <b>+${fmtMoney(v)}</b>`); this.driftScore = 0; } else if (this.driftIdle > 0.45) this.driftScore = 0; }
    // near misses
    if (p.speed > 20) for (const c of this.traffic) {
      const dx = c.x - p.x, dz = c.z - p.z, d = Math.hypot(dx, dz);
      if (d < 4.2 && d > 2.2 && (!c.nmT || this.time - c.nmT > 4) && this.time - (p.lastHitT || 0) > 1) { c.nmT = this.time; this.bonus += 300; this.stats.nearMiss++; this.hud.popup('NEAR MISS <b>+$300</b>'); if (this.build.handling.nitro) this.nitro = Math.min(1, this.nitro + 0.08); }
    }
    // nitro
    if (this.build.handling.nitro) { if (p.input.nitro) { this.nitro = Math.max(0, this.nitro - dt / 3.2); } else this.nitro = Math.min(1, this.nitro + dt * 0.035); }
    // carjack prompt
    const jc = this.onFoot ? this.walkCandidate(false) : this.jackCandidate();
    const jn = jc ? CAR_TYPES[jc.typeKey].name.toUpperCase() : '', own = jc && (jc === this.player || jc.typeKey === this.build.player.model);
    const pr = jc ? (this.onFoot && jc === this.player ? 'LIVE ACTION ▸ GET IN CAR' : own ? `LIVE ACTION ▸ TAKE BACK THE ${jn}` : `LIVE ACTION ▸ STEAL THE ${jn}`) : '';
    this._liveT = (this._liveT || 0) - dt; if (this._liveT <= 0) { this._liveT = 0.25; this.buildLiveMenu(); }
    if (pr !== this.lastPrompt) { this.hud.prompt(pr); this.lastPrompt = pr; document.body.classList.toggle('canjack', !!jc); }
  }

  // ------------------------------------------------------------ simulation
  simulate(dt) {
    const p = this.player;
    if (this.state === 'play') this.readInput();
    else { p.input.throttle = 0; p.input.brake = this.state === 'title' ? 0 : 1; p.input.steer = 0; p.input.handbrake = 0; p.input.nitro = 0; }
    if (this.nitroBurst > 0) this.nitroBurst -= dt;
    if (this.onFoot && this.walker) { this.walker.step(dt, this.state === 'play' ? (this.walkIn || {}) : {}); this.pushOutWalker(); this.walker.sync(dt); }
    // AI
    const obstacles = this.allCars();
    for (const c of this.traffic) c.driver.update(dt, obstacles);
    if (this.state === 'play' || this.state === 'results') for (const c of this.police) if (!c.disabled) {
      if (this.stars === 0 || this.state === 'results') { c.input.throttle = 0; c.input.brake = 0.6; c.input.steer = 0; c.driver.sees = false; }
      else c.driver.update(dt, this.focus(), this.stars);
    }
    const sub = dt > 1 / 45 ? 2 : 1;
    for (let i = 0; i < sub; i++) this.physics(dt / sub);
    if (this.state === 'play') this.logic(dt);
    // traffic recycling
    for (const c of [...this.traffic]) if (Math.hypot(c.x - p.x, c.z - p.z) > 230) { this.removeCar(c); this.spawnTraffic(90, 200); }
    for (const c of [...this.loose]) if (Math.hypot(c.x - p.x, c.z - p.z) > 200) this.removeCar(c);
    while (this.traffic.length < this.Q.traffic) if (!this.spawnTraffic(90, 220)) break;
    for (const c of this.allCars()) c.sync(dt);
    p.setBrakeLights(p.input.brake > 0 && p.vF > 0.5);
  }

  fx(dt) {
    const p = this.player, b = this.build;
    // tyre smoke + skids
    for (const c of [p, ...this.police, ...this.loose]) {
      const spd = c.speed;
      const burnout = c === p && p.input.throttle && spd < 9 && p.input.brake;
      const slide = (c.drifting || (c.input.handbrake && spd > 6) || (c.input.brake && c.vF > 18) || burnout) && !c.disabled;
      const fx = Math.sin(c.h), fz = Math.cos(c.h), lx = Math.cos(c.h), lz = -Math.sin(c.h);
      const ro = c.circleOffs[0];
      if (slide) {
        const strength = clamp(Math.abs(c.vL) / 8 + 0.35, 0.3, 1);
        for (const side of [1, -1]) {
          const wx = c.x + fx * ro + lx * c.halfW * 0.78 * side, wz = c.z + fz * ro + lz * c.halfW * 0.78 * side;
          this.skids.mark(c.id + (side > 0 ? 'L' : 'R'), wx, wz, fx, fz, strength);
          if (Math.random() < (c === p ? 0.9 : 0.4) * this.Q.particles) {
            const sc = b.smokeColor;
            this.smoke.spawn(wx, 0.3, wz, -c.vx * 0.15 + (Math.random() - 0.5) * 1.5, 0.5 + Math.random() * 0.6, -c.vz * 0.15 + (Math.random() - 0.5) * 1.5, 1.4 + Math.random(), 0.7, 4.5, sc[0], sc[1], sc[2], 0.28, -0.25, 1.6);
          }
        }
      } else { this.skids.lift(c.id + 'L'); this.skids.lift(c.id + 'R'); }
      if (c.disabled && Math.random() < 0.35) { const k = 0.08; this.smoke.spawn(c.x + fx * c.front * 0.7, 1.0, c.z + fz * c.front * 0.7, (Math.random() - 0.5), 1.4, (Math.random() - 0.5), 2.2, 0.8, 4, k, k, k, 0.5, -0.4, 0.8); }
    }
    // nitro flames
    if (p.nitroOn) {
      const v = p.exhaust, fx = Math.sin(p.h), fz = Math.cos(p.h), lx = Math.cos(p.h), lz = -Math.sin(p.h);
      for (const side of [1, -1]) for (let i = 0; i < 2; i++) {
        const ex = p.x + fx * v.z + lx * Math.abs(v.x) * side, ez = p.z + fz * v.z + lz * Math.abs(v.x) * side;
        this.flames.spawn(ex, v.y + 0.02, ez, p.vx - fx * 6 + (Math.random() - 0.5), (Math.random() - 0.5) * 0.4, p.vz - fz * 6 + (Math.random() - 0.5), 0.12 + Math.random() * 0.08, 0.35, 0.05, 0.6, 1.8, 6, 1, 0, 2);
      }
    }
    this.sparks.update(dt); this.smoke.update(dt); this.flames.update(dt);
    const scale = this.renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    this.sparks.mat.uniforms.uScale.value = scale; this.smoke.mat.uniforms.uScale.value = scale; this.flames.mat.uniforms.uScale.value = scale;
  }

  lights(dt) {
    const p = this.player, t = this.time;
    // street lamps: nearest K to a point ahead of the camera
    this.lampTimer -= dt;
    if (this.lampTimer <= 0) {
      this.lampTimer = 0.25;
      const ax = p.x + Math.sin(p.h) * 14, az = p.z + Math.cos(p.h) * 14;
      const heads = this.city.lampHeads.map((h) => [h, (h.x - ax) ** 2 + (h.z - az) ** 2]).sort((a, b) => a[1] - b[1]);
      this.lampPool.forEach((l, i) => { const h = heads[i]; if (h) { l.position.set(h[0].x, h[0].y - 0.6, h[0].z); l.userData.target = 1; } });
    }
    const li = 95 * this.build.lampIntensity;
    for (const l of this.lampPool) l.intensity = damp(l.intensity, li, 6, dt);
    // police strobes + siren lights
    const cops = this.police.filter((c) => !c.disabled).map((c) => [c, (c.x - p.x) ** 2 + (c.z - p.z) ** 2]).sort((a, b) => a[1] - b[1]);
    for (const c of this.police) {
      if (c.disabled || !c.strobe) continue;
      const f = (t * 2.4 + c.strobePhase) % 1;
      const r = (f < 0.1 || (f > 0.17 && f < 0.27)) ? 1 : 0.04, bl = ((f > 0.5 && f < 0.6) || (f > 0.67 && f < 0.77)) ? 1 : 0.04;
      c.strobe.red.material.color.copy(c.strobe.redC).multiplyScalar(r); c.strobe.blue.material.color.copy(c.strobe.blueC).multiplyScalar(bl);
      c.sR = r; c.sB = bl;
    }
    const pairs = this.sirenPool.length / 2;
    for (let k = 0; k < pairs; k++) {
      const lr = this.sirenPool[k * 2], lb = this.sirenPool[k * 2 + 1];
      const e = cops[k];
      if (!e) { lr.intensity = lb.intensity = 0; continue; }
      const c = e[0], top = c.strobe.top;
      const fx = Math.sin(c.h), fz = Math.cos(c.h), lx = Math.cos(c.h), lz = -Math.sin(c.h);
      lr.position.set(c.x + fx * top.z + lx * 0.5, top.y + 0.35, c.z + fz * top.z + lz * 0.5);
      lb.position.set(c.x + fx * top.z - lx * 0.5, top.y + 0.35, c.z + fz * top.z - lz * 0.5);
      const k2 = this.build.night ? 70 : 40;
      lr.intensity = c.sR * k2; lb.intensity = c.sB * k2 * 1.3;
    }
    // bank alarm
    const al = (t * 3) % 1 < 0.5 ? 10 : 0.2;
    this.alarmMeshes.forEach((m, i) => m.material.color.setRGB(i ? 10.2 - al : al, 0.2, 0.15));
    // safehouse beacon pulse
    this.beam.material.opacity = (this.stars <= 2 ? 0.32 : 0.12) + Math.sin(t * 3) * 0.06;
    this.safeRing.material.opacity = this.stars <= 2 ? 0.85 : 0.25;
    // shadow-casting sun follows the player
    const sp = this.sunDir;
    const snap = 4;
    const cx = Math.round(p.x / snap) * snap, cz = Math.round(p.z / snap) * snap;
    this.sun.position.set(cx + sp.x * 200, sp.y * 200, cz + sp.z * 200);
    this.sun.target.position.set(cx, 0, cz);
  }

  // ---------------------------------------------------------------- camera
  updateCamera(dt, snap) {
    const p = this.onFoot ? this.walker : this.player, C = this.onFoot ? WALK_CAM : this.build.camera, cam = this.camera;
    const speedN = clamp(p.speed / p.spec.top, 0, 1.3);
    if (!this.camV) { this.camV = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: C.fov, roll: 0 }; }
    const V = this.camV;
    if (this.state === 'title' || this.state === 'loading') {
      this.orbit = (this.orbit || 0.6) + dt * 0.12;
      const a = this.orbit;
      cam.position.set(p.x + Math.sin(a) * 7.5, 1.5 + Math.sin(a * 0.7) * 0.25, p.z + Math.cos(a) * 7.5);
      cam.lookAt(p.x, 0.75, p.z + 0.3); cam.fov = 45; cam.near = 0.3; cam.updateProjectionMatrix();
      return;
    }
    const shake = this.shake; this.shake = Math.max(0, this.shake - dt * 2.2);
    if (this.camMode === 'cockpit' && this.state !== 'results' && !this.onFoot) {
      p.body.updateMatrixWorld(true);
      const eye = p.eye.clone().add(this.cockpit.camOffset);
      cam.position.copy(eye); p.body.localToWorld(cam.position);
      const q = new THREE.Quaternion(); p.body.getWorldQuaternion(q);
      cam.quaternion.copy(q).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.07 + this.cockpit.camRot.x - 0.03, Math.PI + clamp(-p.yawRate * 0.06, -0.12, 0.12), this.cockpit.camRot.z, 'YXZ')));
      if (shake > 0) { cam.position.x += (Math.random() - 0.5) * shake * 0.06; cam.position.y += (Math.random() - 0.5) * shake * 0.06; }
      cam.fov = damp(cam.fov, 70 + speedN * 10 + (p.nitroOn ? 6 : 0), 4, dt); cam.near = 0.2;
      cam.updateProjectionMatrix();
      return;
    }
    if (cam.near !== 0.5) { cam.near = 0.5; cam.updateProjectionMatrix(); } // chase/walk: big near plane = ~4x depth precision at range
    let fx = Math.sin(p.h), fz = Math.cos(p.h);
    const lb = this.state === 'play' && (this.keys.has('KeyQ') || this.touch.lookback || this.lookToggle || window.__rt.lookBack);
    if (lb !== this._lb) { this._lb = lb; snap = true; }
    if (lb) { fx = -fx; fz = -fz; }
    let dx = fx, dz = fz;
    if (!lb && p.speed > 4 && p.vF > 0) { const vx = p.vx / p.speed, vz = p.vz / p.speed; dx = lerp(fx, vx, 0.45); dz = lerp(fz, vz, 0.45); const l = Math.hypot(dx, dz); dx /= l; dz /= l; }
    if (p.vF < -3 || lb) { dx = fx; dz = fz; }
    const results = this.state === 'results';
    // CP6: GTA/NFS-style chase framing. Raised and pulled back so the whole car sits in the lower-middle of the screen with road ahead;
    // portrait phones (narrow horizontal FOV) get the most extra distance/height.
    const pk = this.onFoot ? 0 : clamp((1.25 - cam.aspect) / 0.75, 0, 1), cK = this.onFoot ? { d: 1, h: 1, a: 1, f: 0, l: 1 } : { d: lerp(1.18, 1.72, pk), h: lerp(1.25, 1.62, pk), a: lerp(1.6, 2.4, pk), f: lerp(0, 6, pk), l: lerp(1.0, 0.98, pk) };
    this._cK = cK;
    const dist = C.dist * cK.d + speedN * 1.4 + (results ? 4 : 0), hgt = C.height * cK.h + speedN * 0.15 + (results ? 1.5 : 0);
    const tx = p.x - dx * dist, tz = p.z - dz * dist;
    if (!this.camPos || snap) { this.camPos = new THREE.Vector3(tx, hgt, tz); V.look.set(p.x + fx * C.lookAhead * cK.a, C.lookH * cK.l, p.z + fz * C.lookAhead * cK.a); }
    // CP7 crash recovery: after a hit the camera re-centres behind the car within ~0.6 s instead of drifting off to the side
    this._camRec = Math.max(0, (this._camRec || 0) - dt);
    const k = 1 - Math.exp(-C.lag * (this._camRec > 0 ? 3 : 1) * dt);
    this.camPos.x += (tx - this.camPos.x) * k; this.camPos.z += (tz - this.camPos.z) * k; this.camPos.y += (hgt - this.camPos.y) * Math.min(1, k * 1.5);
    // keep a minimum distance so the car never fills the screen
    let ox = this.camPos.x - p.x, oz = this.camPos.z - p.z, od = Math.hypot(ox, oz);
    const minD = dist * 0.75, maxD = dist * 1.2;
    if (od < minD) { this.camPos.x = p.x + ox / od * minD; this.camPos.z = p.z + oz / od * minD; }
    if (od > maxD) { this.camPos.x = p.x + ox / od * maxD; this.camPos.z = p.z + oz / od * maxD; }
    { // never let the camera swing more than ~65 deg off the line behind the car (spins, wall hits)
      ox = this.camPos.x - p.x; oz = this.camPos.z - p.z; od = Math.hypot(ox, oz) || 1;
      const a0 = Math.atan2(-dx, -dz), a1 = Math.atan2(ox, oz); let da = a1 - a0; da = Math.atan2(Math.sin(da), Math.cos(da));
      const lim = this._camRec > 0 ? 0.6 : 1.13; if (Math.abs(da) > lim) { const a = a0 + Math.sign(da) * lim; this.camPos.x = p.x + Math.sin(a) * od; this.camPos.z = p.z + Math.cos(a) * od; }
    }
    // building occlusion pull-in
    let cpx = this.camPos.x, cpz = this.camPos.z;
    this.city.query((p.x + cpx) / 2, (p.z + cpz) / 2, dist, this._q);
    let tMin = 1;
    for (const b of this._q) { if (b.water) continue; const t = b.poly ? segPoly(p.x, p.z, cpx, cpz, b.poly) : segAABB(p.x, p.z, cpx, cpz, { minx: b.minx - 0.4, maxx: b.maxx + 0.4, minz: b.minz - 0.4, maxz: b.maxz + 0.4 }); if (t >= 0 && t < tMin) tMin = t; }
    if (tMin < 1) { cpx = p.x + (cpx - p.x) * tMin * 0.95; cpz = p.z + (cpz - p.z) * tMin * 0.95; }
    const look = new THREE.Vector3(p.x + fx * C.lookAhead * cK.a, C.lookH * cK.l, p.z + fz * C.lookAhead * cK.a);
    V.look.lerp(look, 1 - Math.exp(-12 * dt));
    cam.position.set(cpx, this.camPos.y, cpz);
    if (shake > 0) { const s = shake * 0.22; cam.position.x += (Math.random() - 0.5) * s; cam.position.y += (Math.random() - 0.5) * s; cam.position.z += (Math.random() - 0.5) * s; }
    if (p.nitroOn) { cam.position.x += (Math.random() - 0.5) * 0.03; cam.position.y += (Math.random() - 0.5) * 0.03; }
    cam.lookAt(V.look);
    V.roll = damp(V.roll, -p.steerS * C.roll * Math.min(1, speedN * 1.4) + clamp(p.vL * 0.004, -0.03, 0.03), 4, dt);
    cam.rotateZ(V.roll);
    const fovT = lerp(C.fov + cK.f, C.fovMax + cK.f * 0.5, Math.pow(clamp(speedN, 0, 1), 1.3)) + (p.nitroOn ? 9 : 0);
    cam.fov = damp(cam.fov, fovT, 3, dt); cam.near = 0.5; cam.far = 3000;
    cam.updateProjectionMatrix();
  }

  drawCluster() {
    const x = this.clusterCtx, p = this.player, W = 512, H = 200;
    x.clearRect(0, 0, W, H);
    x.fillStyle = 'rgba(4,8,14,0.92)'; roundRect(x, 4, 4, W - 8, H - 8, 26); x.fill();
    const kmh = Math.round(p.speed * 3.6), f = clamp(p.speed / (p.spec.top * 1.25), 0, 1);
    // rpm bar
    const rpm = this.audio.engReady ? clamp((this.audio.rpm - 700) / 6200, 0.05, 1) : clamp(f * 1.4 % 1, 0.2, 1);
    for (let i = 0; i < 24; i++) { const on = i / 24 < rpm; x.fillStyle = on ? (i > 19 ? '#ff3344' : i > 15 ? '#ffb020' : '#35e0ff') : 'rgba(255,255,255,0.08)'; x.fillRect(30 + i * 19, 22, 14, 18); }
    x.fillStyle = '#fff'; x.font = 'bold 96px "Arial Narrow", Arial'; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
    x.fillText(String(kmh), W / 2 - 30, 150);
    x.font = 'bold 26px Arial'; x.fillStyle = '#9ab'; x.fillText('KM/H', W / 2 - 30, 182);
    x.font = 'bold 64px Arial'; x.fillStyle = '#35e0ff'; x.fillText(this.gearText(), W - 90, 140);
    x.font = 'bold 20px Arial'; x.fillStyle = '#9ab'; x.fillText('GEAR', W - 90, 172);
    x.fillStyle = this.stars ? '#ff3344' : '#3f5'; x.fillText('★'.repeat(this.stars) || 'CLEAR', 90, 120);
    if (this.build.handling.nitro) { x.fillStyle = 'rgba(255,255,255,0.1)'; x.fillRect(40, 150, 110, 12); x.fillStyle = '#4af'; x.fillRect(40, 150, 110 * this.nitro, 12); x.fillStyle = '#9ab'; x.font = 'bold 16px Arial'; x.fillText('NITRO', 95, 182); }
    this.clusterTex.needsUpdate = true;
  }
  gearText() {
    const p = this.player; if (p.vF < -0.5) return 'R';
    const gt = [0, 12, 22, 33, 45, 58, 80]; let g = 1; while (g < 6 && p.speed > gt[g]) g++; return String(g);
  }

  // ----------------------------------------------------------------- frame
  frame() {
    const now = performance.now();
    let dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (window.__rt.fixedDt) dt = window.__rt.fixedDt;
    const rawDt = Math.max(1e-3, (now - (this._fpsL || now - 16)) / 1000); this._fpsL = now;
    this.fps = this.fps ? lerp(this.fps, 1 / rawDt, 0.08) : 60; // measured from real frame time (dt above is clamped for physics)
    if (this.Q.adaptive && this.state === 'play' && !window.__rt.fixedDt && !document.hidden) { // phones: hold ~40+ fps by shedding shadows / draw distance / LOD, NEVER resolution
      this._ad = (this._ad || 0) + 1; this._adT = (this._adT || 0) + (now - (this._adL || now)); this._adL = now;
      if ((this._adT >= 2500 && this._ad >= 8) || this._adT >= 6000) { const avg = this._adT / this._ad; this._ad = 0; this._adT = 0; this.frameMs = avg;
        if (avg > 25 && this.perfTier < 4) this.setPerfTier(this.perfTier + 1); else if (avg < 14 && this.perfTier > 0) this.setPerfTier(this.perfTier - 1); }
    } else this._adL = now;
    if (this.perfTier >= 1 && this.renderer.shadowMap.enabled) { this._shF = (this._shF || 0) + 1; this.renderer.shadowMap.needsUpdate = this._shF % (this.perfTier >= 2 ? 4 : 2) === 0; }
    if (this.debugEl) { this._dbT = (this._dbT || 0) + dt; if (this._dbT > 0.5) { this._dbT = 0; const b = this.renderer.getDrawingBufferSize(new THREE.Vector2()); this.debugEl.textContent = `${BUILD_VERSION} | render ${this.renderer.getPixelRatio().toFixed(2)}x (dpr ${(window.devicePixelRatio || 1).toFixed(2)}) ${b.x}x${b.y} | ${Math.round(this.fps)} fps | tier ${this.perfTier} | ${this.qName}${this.Q.direct ? ' direct+MSAA' : ' post'} | calls ${this.renderer.info.render.calls}`; } }
    if (this._shaderFail && this.city) { this._shaderFail = false; const C = this.city; for (const m of [C.roadMat, C.markMat, C.yellowMat, ...(C.facadeMats || [])]) { if (m) { m.onBeforeCompile = () => {}; m.customProgramCacheKey = () => 'plain'; m.needsUpdate = true; } } }
    if (this.state === 'paused') { this.render(0); return; }
    this.slowmo = damp(this.slowmo, 1, 2.5, dt);
    const sdt = dt * this.slowmo;
    this.time += sdt; if (this.city) { this.city.time = this.time; this.city.update(sdt, this.focus ? this.focus() : this.player, this.player ? [this.player, ...this.police] : []); }
    this.simulate(sdt);
    this.fx(sdt);
    this.lights(sdt);
    this.updateCamera(dt);
    const co = window.__rt.camOverride; if (co) { this.camera.position.set(...co.pos); this.camera.lookAt(...co.look); this.camera.fov = co.fov || 60; this.camera.far = 3000; this.camera.updateProjectionMatrix(); if (co.nofog !== undefined) this.scene.fog.density = co.nofog; }
    const p = this.player;
    // post FX driven by speed
    const sp = this.post.speed.uniforms;
    const blur = this.camMode === 'cockpit' ? 0.3 : 0.55;
    sp.uAmount.value = damp(sp.uAmount.value, (clamp((p.speed - 22) / 40, 0, 1) * 0.8 + (p.nitroOn ? 0.7 : 0)) * blur, 4, dt);
    this.flash = Math.max(0, this.flash - dt * 2.5); sp.uFlash.value = this.flash;
    if (this.state === 'play') {
      this.hud.update(this);
      this.clusterT -= dt; if (this.camMode === 'cockpit' && this.clusterT <= 0) { this.clusterT = 1 / 15; this.drawCluster(); }
      this.audio.update(dt, this.audioState(p));
    } else if (this.audio.ready) { const cp = this.camera.position; this.audio.update(dt, { speed: 0, throttle: 0, silent: true, L: { x: cp.x, z: cp.z, h: 0, vx: 0, vz: 0 } }); }
    { // distance cull AI cars (each is 25-45 draw calls); police keep a longer range so pursuers stay visible
      const cp = this.camera.position, far = this.Q.aiCull || 200;
      for (const c of this.traffic) if (c.body) c.body.visible = Math.hypot(c.x - cp.x, c.z - cp.z) < far;
      for (const c of this.loose || []) if (c.body && c !== this.player) c.body.visible = Math.hypot(c.x - cp.x, c.z - cp.z) < far;
      for (const c of this.police) if (c.body) c.body.visible = Math.hypot(c.x - cp.x, c.z - cp.z) < far * 1.6;
      if (this.player && this.player.body) this.player.body.visible = true;
    }
    const ckOn = this.camMode === 'cockpit' && this.state !== 'title' && !this.onFoot;
    this.cockpit.update(dt, ckOn);
    // wrecked cars smoke from under the bonnet (grey at 55%, black + sparks past 85%)
    this.dmgT = (this.dmgT || 0) + dt;
    if (this.dmgT > 0.12) { this.dmgT = 0; for (const c of this.allCars()) { if ((c.damage || 0) < 55 || !c.body || !c.body.visible) continue;
      const fx = Math.sin(c.h), fz = Math.cos(c.h), fr = c.front - 0.5, hx = c.x + fx * fr, hz = c.z + fz * fr, k = c.damage > 85;
      const g = k ? [0.08, 0.08, 0.09] : [0.55, 0.55, 0.57];
      this.smoke.spawn(hx + (Math.random() - 0.5) * 0.4, c.height * 0.8, hz + (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.6 + c.vx * 0.3, 1.2 + Math.random(), (Math.random() - 0.5) * 0.6 + c.vz * 0.3, 1.5, 0.4, k ? 2.4 : 1.6, g[0], g[1], g[2], k ? 0.5 : 0.24, -0.5, 0.8);
    } }
    this.player.updateDetails(dt, { hazards: this.hazards, wipers: !!this.build.wet && this.state === 'play' && !this.onFoot });
    this.cluster.visible = ckOn && !this.cockpit.dashMesh;
    if (this.skyDome) { this.skyDome.position.copy(this.camera.position); this.skyDome.material.uniforms.uT.value = this.time; }
    if (this.rain) {
      const rv = this.onFoot || !this.player ? new THREE.Vector3() : new THREE.Vector3(this.player.vx, 0, this.player.vz);
      this.rain.update(this.time, this.camera, rv); this.city.reflUniforms.uRainT.value = this.time % 1000;
      // tyre spray off wet asphalt
      this.sprayT = (this.sprayT || 0) + dt;
      if (this.sprayT > 0.05) { this.sprayT = 0; for (const c of this.allCars()) { if (!c || !c.body || !c.body.visible || c.speed < 9) continue;
        const fx = Math.sin(c.h), fz = Math.cos(c.h), lx = Math.cos(c.h), lz = -Math.sin(c.h), sp = c.speed;
        for (const sd of [-1, 1]) { const px = c.x + fx * (c.rear + 0.3) + lx * sd * (c.halfW - 0.25), pz = c.z + fz * (c.rear + 0.3) + lz * sd * (c.halfW - 0.25);
          this.smoke.spawn(px, 0.18, pz, c.vx * 0.35 + (Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 0.6, c.vz * 0.35 + (Math.random() - 0.5) * 1.5, 0.5 + sp * 0.01, 0.3, 1.2 + sp * 0.02, 0.62, 0.66, 0.74, Math.min(0.16, sp * 0.004), 0.5, 2.2); } } }
    }
    { // sun shafts + heat haze need the sun / horizon in screen space
      const P = this.post, cam = this.camera;
      if (P.shaft.enabled) {
        const sd = new THREE.Vector3(...this.build.sun.dir).normalize(); const sp = cam.position.clone().addScaledVector(sd, 2000).project(cam);
        const fwd = new THREE.Vector3(); cam.getWorldDirection(fwd); const facing = clamp((fwd.dot(sd) - 0.15) / 0.6, 0, 1);
        const on = sp.z < 1 && Math.abs(sp.x) < 1.6 && Math.abs(sp.y) < 1.6 ? 1 : 0;
        P.shaft.uniforms.uSun.value.set(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5); P.shaft.uniforms.uAmt.value = 0.55 * facing * on;
      }
      if (P.haze.enabled) {
        const f = new THREE.Vector3(); cam.getWorldDirection(f); f.y = 0; f.normalize();
        const hp = cam.position.clone().addScaledVector(f, 1500); hp.y = 0; hp.project(cam);
        P.haze.uniforms.uHorizon.value = hp.y * 0.5 + 0.5; P.haze.uniforms.uAmt.value = this.camMode === 'cockpit' ? 0.8 : 1.0;
      }
    }
    const W = this.post.wind.uniforms; W.uOn.value = ckOn ? 1 : 0; W.uTime.value = this.time; W.uSpeed.value = clamp(p.speed / 50, 0, 1.5); W.tMask.value = this.cockpit.maskRT.texture;
    if (this.cabinLight) this.cabinLight.intensity = this.camMode === 'cockpit' ? (this.build.night ? 1.6 : 0.8) : 0;
    this.render(dt);
  }
  // CP6 phone performance ladder: shadows first, then draw distance and car LOD; resolution is never lowered
  setPerfTier(t) {
    this.perfTier = t; const sm = this.renderer.shadowMap;
    sm.autoUpdate = t === 0; sm.needsUpdate = true;
    this.camera.far = t >= 3 ? 1400 : 3000; this.camera.updateProjectionMatrix();
    this.Q.aiCull = t >= 3 ? 70 : t >= 2 ? 85 : 95;
    const lodD = t >= 2 ? 32 : 50;
    if (this.city && this.city.treeR) { const ph = !!this.Q.direct; this.city.treeR = t >= 3 ? [45, 220] : t >= 2 ? [55, 270] : ph ? [70, 330] : [110, 520]; this.city.updateTrees && this.city.updateTrees(this.player, true); }
    for (const c of this.allCars ? this.allCars() : []) c.root && c.root.traverse((o) => { if (o.isLOD && o.levels[1]) o.levels[1].distance = lodD; });
    if (this.scene.fog && this.scene.fog.density !== undefined) { this._fog0 = this._fog0 ?? this.scene.fog.density; this.scene.fog.density = this._fog0 * (t >= 4 ? 1.6 : 1); }
  }
  render(dt) {
    if (this.noRender) return;
    if (this.reflector) {
      const vis = this.city.groundGroup.visible;
      this.city.groundGroup.visible = false;
      const pts = [this.sparks.points, this.smoke.points]; pts.forEach((o) => (o.visible = false));
      this.reflector.onBeforeRender(this.renderer, this.scene, this.camera);
      pts.forEach((o) => (o.visible = true));
      this.city.groundGroup.visible = vis;
      this.city.reflUniforms.uReflMat.value.multiplyMatrices(this.reflector.material.uniforms.textureMatrix.value, this._invRefl);
    }
    this.cockpit.renderExtras(this.renderer, this.scene, this.camera, this.camMode === 'cockpit' && this.state !== 'title' && !this.onFoot, this.Q);
    this.post.render(dt, this.time);
  }
}

function roundRect(x, a, b, w, h, r) { x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r); x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath(); }

window.__rt = window.__rt || {};
window.__rt.ready = false;
const game = new Game();
window.__rt.game = game;
