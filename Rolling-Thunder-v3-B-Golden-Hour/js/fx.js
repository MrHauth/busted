import * as THREE from 'three';

// GPU point particles (sparks additive, smoke alpha-blended)
export class Particles {
  constructor(scene, max, texture, additive) {
    this.max = max; this.n = 0;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4); this.size = new Float32Array(max);
    this.life = new Float32Array(max); this.age = new Float32Array(max);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max); this.a0 = new Float32Array(max);
    this.grav = new Float32Array(max); this.drag = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: texture }, uScale: { value: 600 } },
      vertexShader: `attribute vec4 aColor; attribute float aSize; varying vec4 vC; uniform float uScale;
        void main(){ vC=aColor; vec4 mv = modelViewMatrix*vec4(position,1.0); gl_Position = projectionMatrix*mv; gl_PointSize = aSize*uScale/max(0.1,-mv.z); }`,
      fragmentShader: `uniform sampler2D map; varying vec4 vC; void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC.rgb*t.rgb, vC.a*t.a); }`,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false; this.points.renderOrder = 5;
    scene.add(this.points);
  }
  spawn(x, y, z, vx, vy, vz, life, s0, s1, r, gc, b, a, grav = 0, drag = 0) {
    let i = this.n < this.max ? this.n++ : (Math.random() * this.max) | 0;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3);
    this.col.set([r, gc, b, a], i * 4); this.life[i] = life; this.age[i] = 0;
    this.s0[i] = s0; this.s1[i] = s1; this.a0[i] = a; this.grav[i] = grav; this.drag[i] = drag; this.size[i] = s0;
  }
  update(dt) {
    for (let i = 0; i < this.n; i++) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { // swap-remove
        const j = --this.n;
        if (i !== j) {
          this.pos.copyWithin(i * 3, j * 3, j * 3 + 3); this.vel.copyWithin(i * 3, j * 3, j * 3 + 3); this.col.copyWithin(i * 4, j * 4, j * 4 + 4);
          this.life[i] = this.life[j]; this.age[i] = this.age[j]; this.s0[i] = this.s0[j]; this.s1[i] = this.s1[j]; this.a0[i] = this.a0[j]; this.grav[i] = this.grav[j]; this.drag[i] = this.drag[j];
          i--;
        }
        continue;
      }
      const k = i * 3, t = this.age[i] / this.life[i];
      const dr = Math.exp(-this.drag[i] * dt);
      this.vel[k] *= dr; this.vel[k + 2] *= dr; this.vel[k + 1] = this.vel[k + 1] * dr - this.grav[i] * dt;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.pos[k + 1] < 0.03) { this.pos[k + 1] = 0.03; this.vel[k + 1] *= -0.35; }
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      this.col[i * 4 + 3] = this.a0[i] * (1 - t) * Math.min(1, t * 8 + 0.2);
    }
    this.geo.setDrawRange(0, this.n);
    this.geo.attributes.position.needsUpdate = true; this.geo.attributes.aColor.needsUpdate = true; this.geo.attributes.aSize.needsUpdate = true;
  }
}

// Ring-buffer skid marks
export class Skids {
  constructor(scene, max = 1800, alpha = 0.4) {
    this.max = max; this.i = 0; this.alpha = alpha;
    this.pos = new Float32Array(max * 4 * 3); this.col = new Float32Array(max * 4 * 4);
    const idx = new Uint32Array(max * 6);
    for (let q = 0; q < max; q++) { const b = q * 4; idx.set([b, b + 1, b + 2, b, b + 2, b + 3], q * 6); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo = g;
    const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7 });
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; this.mesh.renderOrder = 1;
    scene.add(this.mesh);
    this.last = new Map();
  }
  mark(id, x, z, hx, hz, strength) {
    const prev = this.last.get(id);
    if (!prev) { this.last.set(id, { x, z }); return; }
    const dx = x - prev.x, dz = z - prev.z, d = Math.hypot(dx, dz);
    if (d < 0.35) return;
    if (d > 3) { this.last.set(id, { x, z }); return; }
    const w = 0.13, px = -hz * w, pz = hx * w, y = 0.02;
    const q = this.i % this.max, b = q * 12;
    this.pos.set([prev.x + px, y, prev.z + pz, x + px, y, z + pz, x - px, y, z - pz, prev.x - px, y, prev.z - pz], b);
    const a = this.alpha * strength;
    for (let v = 0; v < 4; v++) this.col.set([0.015, 0.015, 0.015, a], q * 16 + v * 4);
    this.i++;
    this.last.set(id, { x, z });
    this.geo.attributes.position.needsUpdate = true; this.geo.attributes.color.needsUpdate = true;
  }
  lift(id) { this.last.delete(id); }
}

// ---- CP4 rain (build A): camera-following streak field + ground splashes -------------------------------
export class Rain {
  constructor(scene, amount = 1) {
    const N = Math.round(5200 * amount), S = Math.round(900 * amount);
    // streaks: instanced vertical quads, wrapped in a 36 x 22 x 36 m box around the camera
    const q = new THREE.InstancedBufferGeometry();
    q.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    q.setIndex([0, 1, 2, 0, 2, 3]);
    const off = new Float32Array(N * 4); for (let i = 0; i < N; i++) { off[i * 4] = Math.random(); off[i * 4 + 1] = Math.random(); off[i * 4 + 2] = Math.random(); off[i * 4 + 3] = 0.6 + Math.random() * 0.8; }
    q.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4)); q.instanceCount = N;
    this.uni = { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3() }, uCol: { value: new THREE.Color(0.6, 0.68, 0.82) }, uAlpha: { value: 0.38 } };
    this.streaks = new THREE.Mesh(q, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute vec4 aOff; uniform float uTime; uniform vec3 uCam, uVel; varying float vA; varying float vY;
        void main(){
          vec3 B = vec3(36.0, 22.0, 36.0); float sp = 11.0 * aOff.w;
          vec3 p = aOff.xyz * B; p.y -= uTime * sp; p.x += uTime * 1.4;            // fall + light wind
          p = mod(p - (uCam - B * 0.5), B) + (uCam - B * 0.5);                       // wrap around camera
          vec3 fall = normalize(vec3(1.4, -sp, 0.0) - uVel * 0.6);                    // streak along relative velocity
          float len = 0.35 + 0.035 * length(uVel) ;
          vec3 toCam = normalize(uCam - p); vec3 side = normalize(cross(fall, toCam)) * 0.016;
          vec3 wp = p + side * position.x * 2.0 - fall * len * position.y;
          vA = smoothstep(0.0, 4.0, distance(p, uCam)) * (1.0 - smoothstep(10.0, 18.0, distance(p, uCam))); vY = position.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: `uniform vec3 uCol; uniform float uAlpha; varying float vA; varying float vY;
        void main(){ float a = uAlpha * vA * (1.0 - abs(vY * 2.0 - 1.0)); gl_FragColor = vec4(uCol * a, a); }`,
    }));
    this.streaks.frustumCulled = false; this.streaks.renderOrder = 6; scene.add(this.streaks);
    // splashes: little expanding rings + a short crown flash, on the ground within ~22 m
    const sq = new THREE.InstancedBufferGeometry();
    sq.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3)); sq.setIndex([0, 2, 1, 0, 3, 2]);
    const sd = new Float32Array(S * 3); for (let i = 0; i < S; i++) { sd[i * 3] = Math.random(); sd[i * 3 + 1] = Math.random(); sd[i * 3 + 2] = Math.random(); }
    sq.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 3)); sq.instanceCount = S;
    this.splash = new THREE.Mesh(sq, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      vertexShader: `attribute vec3 aSeed; uniform float uTime; uniform vec3 uCam; varying vec2 vL; varying float vT; varying float vF;
        float h(float n){ return fract(sin(n) * 43758.5453); }
        void main(){
          float per = 0.55 + aSeed.z * 0.4; float cyc = floor(uTime / per + aSeed.x * 7.0); vT = fract(uTime / per + aSeed.x * 7.0);
          float id = aSeed.y * 1000.0 + cyc * 13.7;
          vec2 o = (vec2(h(id), h(id + 3.1)) - 0.5) * 44.0;
          vec3 c = vec3(floor(uCam.x) + o.x, 0.035, floor(uCam.z) + o.y);
          float r = 0.04 + vT * 0.16; vL = position.xz; vF = smoothstep(26.0, 6.0, length(o));
          gl_Position = projectionMatrix * viewMatrix * vec4(c + vec3(position.x * r, 0.0, position.z * r), 1.0);
        }`,
      fragmentShader: `uniform vec3 uCol; uniform float uAlpha; varying vec2 vL; varying float vT; varying float vF;
        void main(){ float d = length(vL); float ring = smoothstep(0.75, 0.9, d) * smoothstep(1.0, 0.9, d); float dot0 = smoothstep(0.35, 0.0, d) * smoothstep(0.25, 0.0, vT);
          float a = (ring * (1.0 - vT) + dot0 * 1.5) * vF * uAlpha * 1.4; gl_FragColor = vec4(uCol * a * 1.4, a); }`,
    }));
    this.splash.frustumCulled = false; this.splash.renderOrder = 2; scene.add(this.splash);
  }
  update(t, cam, vel) { this.uni.uTime.value = t % 1000; this.uni.uCam.value.copy(cam.position); this.uni.uVel.value.copy(vel); }
  set visible(v) { this.streaks.visible = this.splash.visible = v; }
}
