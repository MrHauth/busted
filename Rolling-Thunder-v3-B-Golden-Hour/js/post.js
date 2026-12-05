import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { LUTPass } from 'three/addons/postprocessing/LUTPass.js';

// Radial speed blur + chromatic fringe (linear HDR, before tone mapping)
const SpeedShader = {
  uniforms: { tDiffuse: { value: null }, uAmount: { value: 0 }, uCenter: { value: new THREE.Vector2(0.5, 0.45) }, uFlash: { value: 0 }, uFlashColor: { value: new THREE.Color(1, 0.1, 0.05) } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uAmount; uniform vec2 uCenter; uniform float uFlash; uniform vec3 uFlashColor; varying vec2 vUv;
  void main(){
    vec2 d = vUv - uCenter; float r = length(d);
    float k = uAmount * smoothstep(0.12, 0.75, r);
    vec3 c = vec3(0.0); float wsum = 0.0;
    for (int i = 0; i < 10; i++) { float t = float(i) / 9.0; float w = 1.0 - t * 0.6; c += texture2D(tDiffuse, vUv - d * k * t * 0.14).rgb * w; wsum += w; }
    c /= wsum;
    // chromatic fringe at edges when blurring
    float ca = k * 0.012 + 0.0012 * r;
    c.r = mix(c.r, texture2D(tDiffuse, vUv - d * ca).r, 0.5);
    c.b = mix(c.b, texture2D(tDiffuse, vUv + d * ca).b, 0.5);
    c = mix(c, c + uFlashColor * 0.6 * smoothstep(0.25, 0.9, r), uFlash);
    gl_FragColor = vec4(c, 1.0);
  }`,
};

// Firefly clamp before bloom (keeps hue, caps extreme HDR speculars)
const ClampShader = {
  uniforms: { tDiffuse: { value: null }, uMax: { value: 12 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uMax; varying vec2 vUv;
  void main(){ vec4 c = texture2D(tDiffuse, vUv); if (!(c.r == c.r) || !(c.g == c.g) || !(c.b == c.b) || c.r > 6.0e4 || c.g > 6.0e4 || c.b > 6.0e4) c.rgb = vec3(0.0); c.rgb = max(c.rgb, vec3(0.0)); float m = max(max(c.r, c.g), c.b); c.rgb *= min(1.0, uMax / max(m, 1e-4)); gl_FragColor = vec4(c.rgb, 1.0); }`,
};

// Display-referred grade: tint, contrast, saturation, vignette, film grain
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uContrast: { value: 1.05 }, uSat: { value: 1.05 }, uVig: { value: 0.4 }, uGrain: { value: 0.03 }, uTime: { value: 0 }, uLift: { value: new THREE.Vector3() } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec3 uTint; uniform float uContrast; uniform float uSat; uniform float uVig; uniform float uGrain; uniform float uTime; uniform vec3 uLift; varying vec2 vUv;
  float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
  void main(){
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    c *= uTint;
    c = (c - 0.5) * uContrast + 0.5;
    float l = dot(c, vec3(0.2126,0.7152,0.0722));
    c = mix(vec3(l), c, uSat);
    c += uLift * (1.0 - c);
    vec2 d = vUv - 0.5; d.x *= 1.15;
    c *= mix(1.0, smoothstep(0.95, 0.25, length(d)), uVig);
    c += (h(vUv * 1000.0 + uTime) - 0.5) * uGrain;
    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }`,
};

// Windscreen: rain drops that refract the view (build A), dust/smudges and sun glare (build B),
// only where the windscreen is visible (mask rendered by the cockpit module).
const WindscreenShader = {
  uniforms: { tDiffuse: { value: null }, tMask: { value: null }, uOn: { value: 0 }, uRain: { value: 0 }, uDirt: { value: 0 }, uTime: { value: 0 }, uSpeed: { value: 0 }, uRes: { value: new THREE.Vector2(1280, 720) }, uSun: { value: new THREE.Vector2(0.5, 0.7) }, uSunAmt: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse, tMask; uniform float uOn, uRain, uDirt, uTime, uSpeed, uSunAmt; uniform vec2 uRes, uSun; varying vec2 vUv;
  float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
  float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
  void main(){
    vec2 uv = vUv; float m = 0.0;
    if (uOn > 0.0) m = texture2D(tMask, vUv).r * uOn;
    vec2 offs = vec2(0.0); float rim = 0.0, hi = 0.0;
    if (m > 0.01 && uRain > 0.0) {
      vec2 asp = vec2(uRes.x / uRes.y, 1.0);
      for (int L = 0; L < 3; L++) {
        float fl = float(L); float sc = 9.0 + fl * 9.0;
        vec2 g = vUv * asp * sc; float sp = uSpeed * (0.6 + fl * 0.25);
        g.y -= uTime * sp * 2.0; g.x += sin(g.y * 0.7 + fl) * 0.15 * sp;
        vec2 id = floor(g), f = fract(g) - 0.5; float hh = h21(id + fl * 17.0);
        float life = fract(uTime * (0.15 + hh * 0.2) + hh);
        vec2 c = (vec2(h21(id * 1.7 + 3.1), h21(id * 2.3 + 7.7)) - 0.5) * 0.6;
        vec2 d = (f - c) * vec2(1.0, 1.0 / (1.0 + sp * 2.5));
        float r = (0.07 + 0.13 * hh) * smoothstep(0.0, 0.08, life) * (1.0 - smoothstep(0.85, 1.0, life));
        float drop = smoothstep(r, r * 0.55, length(d)) * step(0.35 - uRain * 0.25, hh);
        offs += d * drop * (1.6 / sc); rim = max(rim, drop * smoothstep(0.0, r, length(d)));
        hi = max(hi, drop * smoothstep(r * 0.5, 0.0, length(d - vec2(-0.03, 0.04))));
        // streaks
        float st = smoothstep(0.03, 0.0, abs(f.x - c.x)) * smoothstep(0.5, -0.5, f.y - c.y) * step(0.8, hh) * sp * 0.4;
        offs += vec2(0.0, st * 0.004);
      }
      uv -= offs * m * 1.4;
    }
    vec4 col = texture2D(tDiffuse, uv);
    if (m > 0.01) {
      col.rgb *= 1.0 - rim * 0.35 * m * uRain;
      col.rgb += vec3(0.6, 0.7, 0.8) * hi * 0.25 * m * uRain;
      float dn = vnoise(vUv * vec2(uRes.x / uRes.y, 1.0) * 6.0) * 0.6 + vnoise(vUv * 40.0) * 0.4;
      float smear = smoothstep(0.55, 0.9, dn) * uDirt;
      float lum = dot(col.rgb, vec3(0.3, 0.59, 0.11));
      col.rgb += m * (vec3(0.05, 0.045, 0.04) * uDirt * dn + vec3(1.0, 0.8, 0.6) * smear * 0.08 * (0.3 + lum));
      float sd = length((vUv - uSun) * vec2(uRes.x / uRes.y, 1.0));
      col.rgb += m * uSunAmt * vec3(1.0, 0.7, 0.4) * (exp(-sd * 3.5) * 0.25 + smear * exp(-sd * 2.0) * 0.6);
    }
    gl_FragColor = col;
  }`,
};


// Volumetric-looking light shafts: radial blur of the bright sky toward the sun (linear HDR, pre-bloom).
const ShaftShader = {
  uniforms: { tDiffuse: { value: null }, uSun: { value: new THREE.Vector2(0.5, 0.6) }, uAmt: { value: 0 }, uThr: { value: 1.2 }, uTint: { value: new THREE.Color(1.0, 0.72, 0.45) }, uAsp: { value: 1.78 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uSun; uniform float uAmt, uThr, uAsp; uniform vec3 uTint; varying vec2 vUv;
  float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
  void main(){
    vec4 base = texture2D(tDiffuse, vUv);
    if (uAmt <= 0.001) { gl_FragColor = base; return; }
    vec2 d = (uSun - vUv); float dist = length(d * vec2(uAsp, 1.0));
    vec2 st = d / 36.0 * 0.92; vec2 p = vUv + st * h(vUv * 917.0); float acc = 0.0, w = 1.0;
    for (int i = 0; i < 36; i++) { vec3 c = texture2D(tDiffuse, p).rgb; float l = dot(c, vec3(0.2126,0.7152,0.0722)); acc += smoothstep(uThr, uThr * 2.2, l) * w; w *= 0.965; p += st; }
    acc /= 18.0;
    float fall = exp(-dist * 1.6);
    gl_FragColor = vec4(base.rgb + uTint * acc * fall * uAmt, 1.0);
  }`,
};
// Heat haze: rising, noisy UV shimmer concentrated on a band around the horizon and the hot road below it.
const HazeShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uHorizon: { value: 0.5 }, uAmt: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime, uHorizon, uAmt; varying vec2 vUv;
  float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
  float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
  void main(){
    if (uAmt <= 0.0001) { gl_FragColor = texture2D(tDiffuse, vUv); return; }
    float y = vUv.y - uHorizon;
    float band = exp(-pow(y / 0.045, 2.0)) + 0.55 * smoothstep(0.0, -0.06, y) * smoothstep(-0.32, -0.06, y);
    vec2 q = vec2(vUv.x * 60.0, vUv.y * 140.0 - uTime * 3.2);
    vec2 o = vec2(vn(q) - 0.5, vn(q + 17.3) - 0.5) * vec2(0.6, 1.0);
    gl_FragColor = texture2D(tDiffuse, vUv + o * uAmt * band * 0.006);
  }`,
};

// Per-city film LUTs (generated): Tokyo night = cyan-teal shadows, magenta-pink neon highlights;
// Dubai golden hour = teal shadows, amber highlights, gentle filmic shoulder.
function makeLUT(locale) {
  const N = 32, data = new Uint8Array(N * N * N * 4);
  const tokyo = locale === 'tokyo';
  const sh = tokyo ? [-0.025, 0.012, 0.05] : [-0.02, 0.01, 0.03];
  const hi = tokyo ? [0.03, -0.012, 0.035] : [0.045, 0.018, -0.035];
  const sc = tokyo ? 0.28 : 0.32, vib = tokyo ? 0.16 : 0.12;
  const ss = (x) => x * x * (3 - 2 * x);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    let c = [r / (N - 1), g / (N - 1), b / (N - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const ws = Math.pow(1 - l, 2.2), wh = Math.pow(l, 1.6) * (1 - Math.pow(l, 6));
    c = c.map((v, i) => v + sh[i] * ws + hi[i] * wh);
    c = c.map((v) => Math.min(1, Math.max(0, v)));
    c = c.map((v) => v + (ss(v) - v) * sc);
    const l2 = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const mx = Math.max(...c), mn = Math.min(...c), sat = mx - mn;
    const k = 1 + vib * (1 - sat);
    c = c.map((v) => l2 + (v - l2) * k);
    const i = (r + g * N + b * N * N) * 4;
    for (let j = 0; j < 3; j++) data[i + j] = Math.round(Math.min(1, Math.max(0, c[j])) * 255);
    data[i + 3] = 255;
  }
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

export class Post {
  constructor(renderer, scene, camera, build, quality) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    // CP6 phone clarity mode: no composer at all. The frame is drawn straight to the canvas at native device resolution with
    // the context's hardware MSAA (crisp, no blur, no ghosting, no upscaling). Pass objects exist only so the game can set uniforms.
    this.direct = !!quality.direct; this.scene = scene; this.camera = camera;
    if (this.direct) {
      this.composer = { setPixelRatio() {}, setSize() {} };
      this.renderPass = { camera };
      this.speed = new ShaderPass(SpeedShader); this.wind = new ShaderPass(WindscreenShader);
      this.haze = new ShaderPass(HazeShader); this.haze.enabled = false;
      this.shaft = new ShaderPass(ShaftShader); this.shaft.enabled = false;
      this.grade = new ShaderPass(GradeShader);
      return;
    }
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: quality.msaa });
    this.composer = new EffectComposer(renderer, rt);
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    if (quality.gtao) {
      this.gtao = new GTAOPass(scene, camera, size.x, size.y);
      this.gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.4, thickness: 2.0, scale: 1.1, samples: 16 });
      this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
      this.gtao.blendIntensity = build.night ? 0.8 : 1.0;
      this.composer.addPass(this.gtao);
    }
    this.clamp = new ShaderPass(ClampShader);
    this.clamp.uniforms.uMax.value = build.night ? 10 : 14;
    this.composer.addPass(this.clamp);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), build.bloom.strength, build.bloom.radius, build.bloom.threshold);
    this.shaft = new ShaderPass(ShaftShader); this.shaft.enabled = !!quality.shafts && !build.night;
    this.shaft.uniforms.uThr.value = 1.6; this.shaft.uniforms.uAsp.value = size.x / size.y; this.composer.addPass(this.shaft);
    if (quality.bloom) this.composer.addPass(this.bloom);
    this.haze = new ShaderPass(HazeShader); this.haze.enabled = !!quality.haze && !build.night; this.composer.addPass(this.haze);
    this.speed = new ShaderPass(SpeedShader);
    this.composer.addPass(this.speed);
    this.wind = new ShaderPass(WindscreenShader);
    this.wind.uniforms.uRain.value = build.night ? 0.6 : 0.0; this.wind.uniforms.uDirt.value = build.night ? 0.35 : 0.8;
    this.wind.uniforms.uRes.value.set(size.x, size.y);
    this.composer.addPass(this.wind);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    const g = build.grade;
    this.grade.uniforms.uTint.value.set(...g.tint); this.grade.uniforms.uContrast.value = g.contrast; this.grade.uniforms.uSat.value = g.saturation;
    this.grade.uniforms.uVig.value = g.vignette; this.grade.uniforms.uGrain.value = g.grain; this.grade.uniforms.uLift.value.set(...g.lift);
    this.composer.addPass(this.grade);
    if (quality.lut) { this.lut = new LUTPass({ lut: makeLUT(build.locale), intensity: 1.0 }); this.composer.addPass(this.lut); }
    if (quality.smaa) { this.smaa = new SMAAPass(); this.composer.addPass(this.smaa); }
    else if (quality.fxaa) { this.fxaa = new FXAAPass(); this.composer.addPass(this.fxaa); }
  }
  setCamera(cam) { this.renderPass.camera = cam; this.camera = cam; if (this.gtao) this.gtao.camera = cam; }
  setSize(w, h) { this.composer.setSize(w, h); this.wind.uniforms.uRes.value.set(w, h); this.shaft.uniforms.uAsp.value = w / h; }
  render(dt, t) { if (this.direct) { this.renderer.setRenderTarget(null); this.renderer.render(this.scene, this.renderPass.camera); return; } this.grade.uniforms.uTime.value = t % 100; this.haze.uniforms.uTime.value = t % 100; this.composer.render(dt); }
}
