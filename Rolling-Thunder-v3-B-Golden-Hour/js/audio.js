// Busted! audio engine (Web Audio). CP7: every sound is a real recording (Freesound CC0 / CC BY, see CREDITS.md).
// Engine = 10 steady-RPM on-load / off-load loops cut from real Maserati GranTurismo V8 recordings (de-chirped ramps),
// cross-faded by rpm and load. Locale sirens (Tokyo: slow wail + Japanese hi-lo; Dubai: Whelen wail / yelp / piercer),
// recorded tyre squeal, crashes, horn and city ambience. Loops carry 0.1 s of periodic padding (loopStart/loopEnd).
import { ASSET_Q, IS_PHONE } from './config.js?v=cp7';
const A = 'assets/audio/';
let RPMS = [850, 1250, 1750, 2250, 2750, 3250, 3750, 4250, 4750, 5250];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

export class AudioFX {
  constructor(buildId = 'A', wet = false) {
    this.buildId = buildId; this.wet = wet; this.kind = buildId === 'A' ? 'v8' : 'v6'; this.pf = buildId === 'A' ? 0.9 : 1; this.man = {};
    this.ready = false; this.muted = false; this.buf = {}; this.rpm = 850; this.load = 0; this.gear = 1; this._unlocked = false;
    this._last = { thr: 0 }; this._shift = 0; this._cool = {};
    // Unlock on the first user gesture (iOS Safari needs resume() inside the handler) — and keep trying until running.
    const unlock = () => { this.init(); if (this.ctx && this.ctx.state !== 'running') { try { this.ctx.resume(); } catch (_) {} } this._silentAudio(); if (this.ctx && this.ctx.state === 'running') { this._unlocked = true; for (const e of EV) window.removeEventListener(e, unlock, true); } };
    const EV = ['touchstart', 'touchend', 'pointerdown', 'pointerup', 'click', 'keydown'];
    for (const e of EV) window.addEventListener(e, unlock, { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => { if (!this.ctx) return; try { if (document.hidden) this.ctx.suspend(); else this.ctx.resume(); } catch (_) {} });
  }
  // looping silent <audio> flips iOS to the 'playback' session so the ringer/silent switch doesn't mute WebAudio
  _silentAudio() {
    if (this._sa || typeof Audio === 'undefined') return;
    try {
      const n = 4000, b = new Uint8Array(44 + n), dv = new DataView(b.buffer);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
      w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); w(36, 'data'); dv.setUint32(40, n, true);
      for (let i = 0; i < n; i++) b[44 + i] = 128;
      const a = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' }))); a.loop = true; a.volume = 0.01; a.setAttribute('playsinline', ''); this._sa = a;
      const p = a.play(); if (p && p.catch) p.catch(() => { this._sa = null; });
    } catch (_) {}
  }
  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    let c; try { c = this.ctx = new AC({ latencyHint: 'interactive' }); } catch (_) { try { c = this.ctx = new AC(); } catch (__) { return; } }
    // master chain: phone-speaker presence EQ -> glue compressor -> soft limiter
    this.master = c.createGain(); this.master.gain.value = 0.9;
    // phone-speaker EQ: phones can't reproduce < ~300 Hz, so take energy out there (it only eats limiter headroom) and lift presence
    const hpF = c.createBiquadFilter(); hpF.type = 'highpass'; hpF.frequency.value = IS_PHONE ? 120 : 35; hpF.Q.value = 0.7;
    const lsF = c.createBiquadFilter(); lsF.type = 'lowshelf'; lsF.frequency.value = 300; lsF.gain.value = IS_PHONE ? -7 : -2;
    const eq1 = c.createBiquadFilter(); eq1.type = 'peaking'; eq1.frequency.value = 900; eq1.Q.value = 0.8; eq1.gain.value = IS_PHONE ? 2 : 0.5;
    const eq2 = c.createBiquadFilter(); eq2.type = 'peaking'; eq2.frequency.value = 3000; eq2.Q.value = 0.9; eq2.gain.value = IS_PHONE ? 3.5 : 1.5;
    this.eq = { hpF, lsF, eq1, eq2 };
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.22;
    const lim = c.createDynamicsCompressor(); lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
    this.master.connect(hpF); hpF.connect(lsF); lsF.connect(eq1); eq1.connect(eq2); eq2.connect(comp); comp.connect(lim); lim.connect(c.destination);
    const bus = (g) => { const n = c.createGain(); n.gain.value = g; n.connect(this.master); return n; };
    this.engBus = bus(0.42); this.sfxBus = bus(0.8); this.ambBus = bus(0.22); this.worldBus = bus(0.4); this.sirenBus = bus(0.32);
    // generated noise (pink-ish) for road roar / crunch / blow-off
    const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = nb.getChannelData(0); let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18; }
    this.noiseBuf = nb;
    this.view = 'chase'; this.ready = true; // update() is safe before samples arrive
    this._loadAll();
  }
  async _fetchDec(name) {
    const url = A + name + ASSET_Q;
    try {
      const r = await fetch(url); if (!r.ok) throw new Error(r.status);
      const ab = await r.arrayBuffer();
      return await new Promise((res, rej) => { const p = this.ctx.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
    } catch (e) { this.err = (this.err || 0) + 1; return null; }
  }
  async _loadAll() {
    try { const r = await fetch(A + 'sounds.json' + ASSET_Q); const j = await r.json(); this.man = j.sounds || {}; if (j.engine && j.engine.rpms) RPMS = j.engine.rpms; } catch (e) { this.err = (this.err || 0) + 1; }
    const set = async (key, name) => { const m = this.man[name]; this.buf[key] = await this._fetchDec(m ? m.file : name + '.mp3'); if (this.buf[key]) this.buf[key]._m = m || {}; };
    const eng = [];
    RPMS.forEach((r, i) => { const base = `eng_v8_${Math.round(r)}`; eng.push(set(`on${i}`, base + '_on'), set(`off${i}`, base + '_off')); });
    await Promise.all(eng); this._buildEngine();
    const isA = this.buildId === 'A';
    const rest = [['wind', 'wind'], ['squeal', 'squeal_loop'], ['squeal2', 'squeal_loop2'], ['wail', 'siren_us_wail'], ...(isA ? [['hilo', 'siren_jp_hilo']] : [['yelp', 'siren_us_yelp'], ['piercer', 'siren_us_piercer']]),
      ['tOn', 'traffic_on'], ['horn', 'horn'], ['crashB1', 'crash_big1'], ['crashB2', 'crash_big2'], ['crashB3', 'crash_big3'], ['crashM1', 'crash_med1'], ['crashM2', 'crash_med2'],
      ['door_close', 'door_close'], ['door_open', 'door_open'], ['bell', 'bellpole'], ['snap', 'crash_snap'],
      ...[1, 2, 3, 5, 7].map((n) => ['clang' + n, `clang${n}`]),
      ...(isA ? [['amb1', 'amb_tokyo_night'], ['amb2', 'amb_tokyo_rain']] : [['amb1', 'amb_dubai_traffic'], ['amb2', 'amb_dubai_park']])];
    await Promise.all(rest.map(([a, b]) => set(a, b)));
    this._buildBeds(); this.loaded = true;
  }
  // looping source honouring the manifest's periodic padding (seamless loop even with mp3 encoder delay)
  _src(buf) {
    const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; let off = 0, len = buf ? buf.duration : 1;
    const m = buf && buf._m; if (m && m.loop && m.len) { s.loopStart = m.pad || 0; s.loopEnd = Math.min(buf.duration, (m.pad || 0) + m.len); off = s.loopStart; len = s.loopEnd - s.loopStart; }
    s._off = off; s._len = len; return s;
  }
  _loop(buf, dest, gain = 0, offset = true) {
    const c = this.ctx, s = this._src(buf); const g = c.createGain(); g.gain.value = gain;
    s.connect(g); g.connect(dest); s.start(0, s._off + (offset ? Math.random() * s._len : 0)); return { s, g };
  }
  _buildEngine() {
    const c = this.ctx;
    this.engLP = c.createBiquadFilter(); this.engLP.type = 'lowpass'; this.engLP.frequency.value = 12000; this.engLP.Q.value = 0.5;
    this.engHP = c.createBiquadFilter(); this.engHP.type = 'highpass'; this.engHP.frequency.value = 70;
    this.engMix = c.createGain(); this.engMix.gain.value = 0;
    this.engMix.connect(this.engHP); this.engHP.connect(this.engLP); this.engLP.connect(this.engBus);
    // phone exciter: soft-saturate the 70-400 Hz body so its harmonics land where a phone speaker can play them
    if (IS_PHONE && c.createWaveShaper) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 170; bp.Q.value = 0.6;
      const ws = c.createWaveShaper(), cv = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; cv[i] = Math.tanh(3.2 * x); } ws.curve = cv; ws.oversample = '2x';
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 450; const xg = c.createGain(); xg.gain.value = 0.32;
      this.engLP.connect(bp); bp.connect(ws); ws.connect(hp); hp.connect(xg); xg.connect(this.engBus);
    }
    this.layers = RPMS.map((r, i) => ({ r, on: this._loop(this.buf['on' + i], this.engMix), off: this._loop(this.buf['off' + i], this.engMix) }));
    this.engReady = true;
  }
  _buildBeds() {
    const c = this.ctx;
    this.windLP = c.createBiquadFilter(); this.windLP.type = 'lowpass'; this.windLP.frequency.value = 600; this.windLP.Q.value = 0.4;
    this.wind = this._loop(this.buf.wind, this.windLP); this.windLP.connect(this.worldBus);
    this.roadBP = c.createBiquadFilter(); this.roadBP.type = 'bandpass'; this.roadBP.frequency.value = 280; this.roadBP.Q.value = 0.5;
    const rn = c.createBufferSource(); rn.buffer = this.noiseBuf; rn.loop = true; this.roadG = c.createGain(); this.roadG.gain.value = 0; rn.connect(this.roadBP); this.roadBP.connect(this.roadG); this.roadG.connect(this.worldBus); rn.start();
    this.squealBP = c.createBiquadFilter(); this.squealBP.type = 'peaking'; this.squealBP.frequency.value = 2600; this.squealBP.gain.value = 3;
    this.squeal = this._loop(this.buf.squeal, this.squealBP); this.squeal2 = this._loop(this.buf.squeal2, this.squealBP); this.squealBP.connect(this.worldBus);
    this.nitroHP = c.createBiquadFilter(); this.nitroHP.type = 'highpass'; this.nitroHP.frequency.value = 1400;
    this.nitroS = this._loop(this.buf.wind, this.nitroHP); this.nitroHP.connect(this.worldBus);
    this.ambLP = c.createBiquadFilter(); this.ambLP.type = 'lowpass'; this.ambLP.frequency.value = 16000; this.ambLP.connect(this.ambBus);
    this.amb1 = this._loop(this.buf.amb1, this.ambLP); this.amb2 = this._loop(this.buf.amb2, this.ambLP);
    // emitter pools (sirens / traffic engines)
    const mkPan = () => (c.createStereoPanner ? c.createStereoPanner() : null);
    this.sirens = [0, 1, 2, 3].map((i) => { const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6000; const pn = mkPan(); const isA = this.buildId === 'A'; const types = isA ? ['wail', 'hilo', 'wail', 'hilo'] : ['wail', 'yelp', 'piercer', 'wail']; const s = this._src(this.buf[types[i]]); const g = c.createGain(); g.gain.value = 0; s.connect(lp); lp.connect(g); if (pn) { g.connect(pn); pn.connect(this.sirenBus); } else g.connect(this.sirenBus); s.start(0, s._off + Math.random() * s._len);
      // Japanese patrol cars run a slower, lower wail than the US Whelen controller: same recording, 0.74x
      const base = (isA && types[i] === 'wail' ? 0.74 : 1) * (1 + (i - 1.5) * 0.015); s.playbackRate.value = base; return { s, g, lp, pn, base, busy: false }; });
    this.tEng = [0, 1, 2].map(() => { const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2500; const pn = mkPan(); const s = this._src(this.buf.tOn || this.buf.on2); const g = c.createGain(); g.gain.value = 0; s.connect(lp); lp.connect(g); if (pn) { g.connect(pn); pn.connect(this.worldBus); } else g.connect(this.worldBus); s.start(0, s._off + Math.random() * s._len); return { s, g, lp, pn }; });
  }
  // ------------------------------------------------------------------ per frame
  // p: { speed, throttle, brake, slip, nitro, cockpit, onFoot, silent, boost, sirens:[{x,z,vx,vz}], traffic:[...], L:{x,z,h,vx,vz} }
  update(dt, p) {
    if (!this.ready || !this.ctx) return;
    if (this.ctx.state === 'suspended' && this._unlocked && !document.hidden) { try { this.ctx.resume(); } catch (_) {} }
    const t = this.ctx.currentTime, m = this.muted ? 0 : 1; dt = Math.min(dt, 0.1);
    this.master.gain.setTargetAtTime(this.muted ? 0 : 0.9, t, 0.05);
    this.view = p.cockpit ? 'cockpit' : 'chase';
    const sp = Math.abs(p.speed || 0), thr = p.throttle || 0;
    // ---- engine model: gearbox + rpm inertia + throttle load
    if (this.engReady) {
      const gearTop = [0, 13, 22, 32, 44, 58, 85];
      let g = this.gear; while (g < 6 && sp > gearTop[g]) g++; while (g > 1 && sp < gearTop[g - 1] - 3) g--;
      if (g !== this.gear) { this._shift = 0.17; this.gear = g; }
      this._shift = Math.max(0, this._shift - dt);
      const lo = gearTop[g - 1], hi = gearTop[g], fr = clamp((sp - lo) / (hi - lo + 0.001), 0, 1);
      let target = (g === 1 ? 1500 : 2900) + (g === 1 ? 4300 : 3500) * fr;
      if (sp < 3) target = 850 + thr * 3600 * (1 - sp / 3) + (sp / 3) * 600;
      target += thr * 350; if (p.nitro) target += 500; if (this._shift > 0) target -= 900;
      const k = thr > 0.1 ? 8 : 3.2;
      this.rpm = clamp(damp(this.rpm, clamp(target, 850, 6500), k, dt), 850, 6500);
      const loadT = this._shift > 0 ? 0.05 : thr > 0.04 ? 0.4 + 0.6 * thr : 0;
      this.load = damp(this.load, loadT, 9, dt);
      this._last.thr = thr;
      const R = this.rpm, ls = this.layers; let lo_i = 0; while (lo_i < ls.length - 2 && R >= ls[lo_i + 1].r) lo_i++;
      const t01 = clamp((Math.log(R) - Math.log(ls[lo_i].r)) / (Math.log(ls[lo_i + 1].r) - Math.log(ls[lo_i].r)), 0, 1);
      const lvl = (0.7 + 0.45 * clamp((R - 800) / 6000, 0, 1)) * (p.silent ? 0 : 1) * m;
      for (let i = 0; i < ls.length; i++) {
        const w = i === lo_i ? Math.cos(t01 * Math.PI / 2) : i === lo_i + 1 ? Math.sin(t01 * Math.PI / 2) : 0;
        const rate = R * this.pf / ls[i].r; const a = ls[i];
        a.on.s.playbackRate.setTargetAtTime(rate, t, 0.03); a.off.s.playbackRate.setTargetAtTime(rate, t, 0.03);
        a.on.g.gain.setTargetAtTime(w * Math.pow(this.load, 0.75), t, 0.04); a.off.g.gain.setTargetAtTime(w * (1 - this.load * 0.92) * 0.8, t, 0.05);
      }
      this.engMix.gain.setTargetAtTime(lvl * (p.nitro ? 1.2 : 1), t, 0.06);
      const cock = p.cockpit;
      this.engLP.frequency.setTargetAtTime(cock ? 1700 + this.load * 900 : 11000, t, 0.12);
      this.engHP.frequency.setTargetAtTime(cock ? 55 : 80, t, 0.2);
    }
    if (!this.loaded) return;
    // ---- road, wind, tyres, nitro
    const cock = p.cockpit, speedN = clamp(sp / 70, 0, 1.4);
    const quiet = p.silent ? 0 : 1;
    this.wind.g.gain.setTargetAtTime(quiet * m * (Math.pow(speedN, 1.5) * 0.9) * (cock ? 0.45 : 0.8), t, 0.15);
    this.windLP.frequency.setTargetAtTime((cock ? 380 : 700) + sp * 28, t, 0.2);
    this.roadG.gain.setTargetAtTime(quiet * m * clamp(sp / 45, 0, 1) * (cock ? 0.22 : 0.16) * (this.wet ? 1.25 : 1), t, 0.2);
    this.roadBP.frequency.setTargetAtTime(160 + sp * 11, t, 0.2);
    const slip = clamp(p.slip || 0, 0, 1.2);
    const sq = quiet * m * clamp((slip - 0.12) / 0.5, 0, 1) * clamp(sp / 8, 0, 1) * 0.55 * (cock ? 0.75 : 1), hard = clamp((slip - 0.45) / 0.4, 0, 1);
    this.squeal.g.gain.setTargetAtTime(sq * (1 - 0.6 * hard), t, 0.06); this.squeal2.g.gain.setTargetAtTime(sq * (0.25 + 0.75 * hard), t, 0.06);
    const sr = 0.9 + 0.2 * clamp(slip, 0, 1) + sp * 0.001; this.squeal.s.playbackRate.setTargetAtTime(sr, t, 0.08); this.squeal2.s.playbackRate.setTargetAtTime(sr, t, 0.08);
    this.nitroS.g.gain.setTargetAtTime(quiet * m * (p.nitro ? 0.55 : 0), t, 0.07);
    // ---- ambience (always on, even on the title screen once unlocked)
    const onFoot = p.onFoot ? 1 : 0, duck = 1 - 0.55 * clamp(sp / 35, 0, 1);
    this.ambLP.frequency.setTargetAtTime(cock ? 2800 : 16000, t, 0.2);
    const a1 = this.buildId === 'A' ? 0.95 : 0.8, a2 = this.buildId === 'A' ? 0.5 : 0.55;
    this.amb1.g.gain.setTargetAtTime(m * a1 * duck * (cock ? 0.55 : 1) * (1 + 0.5 * onFoot), t, 0.4);
    this.amb2.g.gain.setTargetAtTime(m * a2 * (this.buildId === 'A' ? (cock ? 1.1 : 0.9) : duck) * (1 + 0.4 * onFoot), t, 0.4);
    // ---- 3D emitters
    const L = p.L || { x: 0, z: 0, h: 0, vx: 0, vz: 0 }, fx = Math.sin(L.h), fz = Math.cos(L.h), lxv = fz, lzv = -fx; // listener left vector
    const place = (o, e, d, dx, dz) => { if (o.pn) o.pn.pan.setTargetAtTime(clamp(-(dx * lxv + dz * lzv) / d * 0.9, -0.9, 0.9), t, 0.05); };
    const S = p.sirens || [];
    for (let i = 0; i < this.sirens.length; i++) {
      const o = this.sirens[i], e = S[i];
      if (!e) { o.g.gain.setTargetAtTime(0, t, 0.25); continue; }
      const dx = e.x - L.x, dz = e.z - L.z, d = Math.max(3, Math.hypot(dx, dz)), ux = dx / d, uz = dz / d;
      const away = (e.vx - L.vx) * ux + (e.vz - L.vz) * uz;
      const dop = clamp(343 / (343 + away), 0.8, 1.25);
      o.s.playbackRate.setTargetAtTime(o.base * dop, t, 0.12);
      const att = 1 / (1 + d / 22);
      o.g.gain.setTargetAtTime(quiet * m * 0.85 * att * clamp(1.4 - d / 260, 0, 1) * (cock ? 0.7 : 1), t, 0.1);
      o.lp.frequency.setTargetAtTime(1500 + 7000 / (1 + d / 45), t, 0.1); place(o, e, d, dx, dz);
    }
    const T = p.traffic || [];
    for (let i = 0; i < this.tEng.length; i++) {
      const o = this.tEng[i], e = T[i];
      if (!e) { o.g.gain.setTargetAtTime(0, t, 0.2); continue; }
      const dx = e.x - L.x, dz = e.z - L.z, d = Math.max(2, Math.hypot(dx, dz)), ux = dx / d, uz = dz / d, es = Math.abs(e.speed || 0);
      const away = (e.vx - L.vx) * ux + (e.vz - L.vz) * uz, dop = clamp(343 / (343 + away), 0.85, 1.2);
      o.s.playbackRate.setTargetAtTime((0.75 + es * 0.022) * dop * (e.pitch || 1), t, 0.1);
      o.g.gain.setTargetAtTime(quiet * m * 0.5 / (1 + d / 7) * clamp(1.3 - d / 70, 0, 1), t, 0.1);
      o.lp.frequency.setTargetAtTime(900 + 4000 / (1 + d / 20), t, 0.1); place(o, e, d, dx, dz);
    }
  }
  // ------------------------------------------------------------------ one-shots
  _play(name, o = {}) {
    if (!this.ready || this.muted || !this.loaded) return null; const b = this.buf[name]; if (!b) return null;
    const c = this.ctx, t = c.currentTime + (o.delay || 0), s = c.createBufferSource(); s.buffer = b; s.playbackRate.value = o.rate || 1;
    const g = c.createGain(); g.gain.value = o.gain ?? 1; let n = s;
    if (o.lp) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; n.connect(f); n = f; }
    n.connect(g); let out = g;
    if (o.pan && c.createStereoPanner) { const pn = c.createStereoPanner(); pn.pan.value = clamp(o.pan, -1, 1); g.connect(pn); out = pn; }
    out.connect(this.sfxBus); s.start(t); return s;
  }
  _noise(o) {
    if (!this.ready || this.muted) return; const c = this.ctx, t = c.currentTime + (o.delay || 0), s = c.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
    const f = c.createBiquadFilter(); f.type = o.type || 'bandpass'; f.frequency.setValueAtTime(o.f0, t); if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur); f.Q.value = o.q || 0.8;
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.gain, t + (o.att || 0.005)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    s.connect(f); f.connect(g); g.connect(this.sfxBus); s.start(t, Math.random()); s.stop(t + o.dur + 0.05);
  }
  _ok(key, gap) { const n = performance.now(); if (n - (this._cool[key] || 0) < gap) return false; this._cool[key] = n; return true; }
  // vehicle collision: thump + metal clang + crunch (+ glass on hard hits)
  crash(imp = 8, pan = 0) {
    if (!this.ready || this.muted || !this._ok('crash', 120)) return;
    const g = clamp(0.3 + imp / 22, 0.3, 1), r = () => 0.92 + Math.random() * 0.16;
    if (imp > 11) this._play(['crashB1', 'crashB2', 'crashB3'][(Math.random() * 3) | 0], { gain: g, rate: r(), pan });
    else this._play(['crashM1', 'crashM2'][(Math.random() * 2) | 0], { gain: g * 1.1, rate: r(), pan });
    if (imp > 5) this._play('clang' + [1, 2, 3][(Math.random() * 3) | 0], { gain: g * 0.3, rate: 0.75 + Math.random() * 0.4, pan, delay: 0.02, lp: 6000 });
  }
  // street furniture: pole snaps / topples. mass in kg, v impact speed m/s
  clank(mass = 60, v = 10, pan = 0) {
    if (!this.ready || this.muted || !this._ok('clank', 70)) return;
    const g = clamp(0.35 + v / 30, 0.35, 1), pitch = clamp(1.25 - mass / 350, 0.55, 1.3);
    this._play('bell', { gain: g * 0.9, rate: pitch, pan });
    this._play('clang' + [1, 2, 3, 5, 7][(Math.random() * 5) | 0], { gain: g * 0.7, rate: pitch * (0.9 + Math.random() * 0.2), pan, delay: 0.03 });
  }
  snap(mass = 60) { if (!this.ready || this.muted) return; this._play('snap', { gain: 0.9, rate: 0.6 + 40 / (mass + 60) }); this._play('crashM2', { gain: 0.35, rate: 1.2 }); }
  thud(mass = 60, v = 5, pan = 0) {
    if (!this.ready || this.muted || !this._ok('thud', 80)) return; const g = clamp(v / 9, 0.12, 1);
    this._play('door_close', { gain: g * 1.1, rate: clamp(0.45 - mass / 900, 0.28, 0.45), pan, lp: 1800 });
    this._play('clang' + [1, 2, 3][(Math.random() * 3) | 0], { gain: g * 0.5, rate: clamp(1 - mass / 300, 0.5, 1) * (0.85 + Math.random() * 0.2), pan, lp: 5000 });
  }
  door(open = true, delay = 0) { this._play(open ? 'door_open' : 'door_close', { gain: 0.9, delay }); }
  jack() { this.door(true); this.door(false, 0.5); this._play('door_close', { gain: 0.5, rate: 0.9, delay: 0.62, lp: 3000 }); }
  crackle() {}
  blowoff() {}
  horn() { if (!this.ready || this.muted || !this._ok('horn', 450)) return; this._play('horn', { gain: 0.75 }); }
  blip(freq = 880, dur = 0.08) {
    if (!this.ready || this.muted) return;
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.value = freq; o2.type = 'triangle'; o2.frequency.value = freq * 2; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.13, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
    o.connect(g); o2.connect(g); g.connect(this.sfxBus); o.start(t); o2.start(t); o.stop(t + dur + 0.1); o2.stop(t + dur + 0.1);
  }
  debug() { return { state: this.ctx && this.ctx.state, loaded: !!this.loaded, engine: !!this.engReady, err: this.err || 0, rpm: Math.round(this.rpm), load: +this.load.toFixed(2), gear: this.gear, bufs: Object.keys(this.buf).filter((k) => this.buf[k]).length }; }
}
