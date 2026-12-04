// Fully synthesised audio (no samples needed): engine, siren, tyres, wind, impacts, nitro.
export class AudioFX {
  constructor() { this.ready = false; this.muted = false; }
  init() {
    if (this.ready) return;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const c = this.ctx = new AC();
    this.master = c.createGain(); this.master.gain.value = 0.55;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp); comp.connect(c.destination);
    // noise buffer
    const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate); const d = nb.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = nb;
    // engine: two detuned saws + sub square through waveshaper + lowpass
    this.eng = c.createGain(); this.eng.gain.value = 0;
    this.engF = c.createBiquadFilter(); this.engF.type = 'lowpass'; this.engF.frequency.value = 800; this.engF.Q.value = 3;
    const shaper = c.createWaveShaper(); const curve = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 2.5); } shaper.curve = curve;
    this.o1 = c.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = c.createOscillator(); this.o2.type = 'sawtooth'; this.o2.detune.value = 9;
    this.o3 = c.createOscillator(); this.o3.type = 'square';
    const g3 = c.createGain(); g3.gain.value = 0.5;
    this.o1.connect(shaper); this.o2.connect(shaper); this.o3.connect(g3); g3.connect(shaper);
    shaper.connect(this.engF); this.engF.connect(this.eng); this.eng.connect(this.master);
    [this.o1, this.o2, this.o3].forEach((o) => o.start());
    // siren
    this.sir = c.createGain(); this.sir.gain.value = 0;
    this.sirO = c.createOscillator(); this.sirO.type = 'triangle';
    const sf = c.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 1200; sf.Q.value = 0.7;
    this.sirO.connect(sf); sf.connect(this.sir); this.sir.connect(this.master); this.sirO.start();
    // tyre squeal + wind (filtered noise)
    const mkNoise = (type, f, q) => { const s = c.createBufferSource(); s.buffer = nb; s.loop = true; const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const g = c.createGain(); g.gain.value = 0; s.connect(fl); fl.connect(g); g.connect(this.master); s.start(); return { g, fl }; };
    this.skid = mkNoise('bandpass', 1500, 6);
    this.wind = mkNoise('lowpass', 500, 0.5);
    this.nitro = mkNoise('highpass', 2500, 0.5);
    this.ready = true;
    this.gear = 1;
  }
  update(dt, p) {
    if (!this.ready || !this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const t = this.ctx.currentTime;
    // fake gearbox
    const sp = Math.abs(p.speed);
    const gearTop = [0, 12, 22, 33, 45, 58, 80];
    while (this.gear < 6 && sp > gearTop[this.gear]) this.gear++;
    while (this.gear > 1 && sp < gearTop[this.gear - 1] - 3) this.gear--;
    const lo = gearTop[this.gear - 1], hi = gearTop[this.gear];
    const rpm = 0.25 + 0.75 * Math.min(1, (sp - lo) / (hi - lo + 0.001)) * (p.throttle > 0 ? 1 : 0.85);
    this.rpm = rpm;
    const base = (p.heavy ? 34 : 46) + rpm * (p.heavy ? 95 : 140);
    this.o1.frequency.setTargetAtTime(base, t, 0.05); this.o2.frequency.setTargetAtTime(base * 1.005, t, 0.05); this.o3.frequency.setTargetAtTime(base / 2, t, 0.05);
    this.engF.frequency.setTargetAtTime(400 + rpm * 1800 + (p.throttle ? 600 : 0), t, 0.08);
    this.eng.gain.setTargetAtTime(this.muted ? 0 : 0.11 + 0.1 * p.throttle, t, 0.08);
    // siren wail
    const wail = 650 + 450 * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 0.55));
    this.sirO.frequency.setTargetAtTime(wail, t, 0.02);
    this.sir.gain.setTargetAtTime(this.muted ? 0 : p.siren * 0.16, t, 0.15);
    this.skid.g.gain.setTargetAtTime(this.muted ? 0 : p.skid * 0.18, t, 0.05);
    this.wind.g.gain.setTargetAtTime(this.muted ? 0 : Math.min(0.25, sp / 260), t, 0.2);
    this.nitro.g.gain.setTargetAtTime(this.muted ? 0 : (p.nitro ? 0.12 : 0), t, 0.06);
  }
  crash(amount) {
    if (!this.ready || this.muted) return;
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900 + amount * 80;
    const g = c.createGain(); g.gain.setValueAtTime(Math.min(0.9, 0.15 + amount * 0.04), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35 + amount * 0.01);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(t, Math.random()); s.stop(t + 0.8);
    const o = c.createOscillator(); o.type = 'square'; o.frequency.setValueAtTime(180 + Math.random() * 120, t); o.frequency.exponentialRampToValueAtTime(60, t + 0.25);
    const og = c.createGain(); og.gain.setValueAtTime(0.12, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(og); og.connect(this.master); o.start(t); o.stop(t + 0.3);
  }
  horn() {
    if (!this.ready || this.muted) return;
    const c = this.ctx, t = c.currentTime, g = c.createGain(), f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.02); g.gain.setValueAtTime(0.16, t + 0.45); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    for (const fr of [415, 523]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fr; o.connect(f); o.start(t); o.stop(t + 0.62); }
    f.connect(g); g.connect(this.master);
  }
  blip(freq = 880, dur = 0.08) {
    if (!this.ready || this.muted) return;
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.value = freq; g.gain.setValueAtTime(0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
}
