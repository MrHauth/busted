// Breakable street furniture: lamp posts, traffic-signal poles, road-sign posts, bollards, bins, parking meters.
// A car that hits one above its speed threshold snaps it at the base; the pole then topples as a hinged rod (gravity torque,
// impact angular momentum, mass-based), bounces once, slides and settles. Lying poles become small circle colliders (still solid, can be pushed).
// Cheap by design: instanced originals are hidden (zero scale), active bodies are capped, sleeping bodies cost nothing, oldest despawn.
import * as THREE from 'three';
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const G = 9.81, HALF_PI = Math.PI / 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _ax = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

export class Breakables {
  constructor(game) {
    this.g = game; this.city = game.city; this.bodies = []; this.broken = 0; this.maxBodies = (game.Q && game.Q.particles < 0.7) ? 28 : 48; this.log = [];
    const scene = game.scene;
    this.stumpIM = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.075, 0.12, 0.28, 8).translate(0, 0.14, 0), new THREE.MeshStandardMaterial({ color: 0x6d7074, metalness: 0.6, roughness: 0.55 }), 96);
    this.stumpIM.count = 0; this.stumpIM.frustumCulled = false; this.stumpIM.receiveShadow = false; scene.add(this.stumpIM);
    const pm = this.city.poolMesh; this.poolPos = pm ? pm.geometry.attributes.position : null;
    this.poolOrig = this.poolPos ? new Float32Array(this.poolPos.array) : null;
    this.vq = this.poolPos && this.city.poolN ? Math.round(this.poolPos.count / this.city.poolN) : 0;
    this.deadList = [];
  }
  key(x, z) { const c = this.city.cell; return Math.floor(x / c) + ',' + Math.floor(z / c); }
  gridAdd(p) { const m = this.city.poleGrid, k = this.key(p.x, p.z); let a = m.get(k); if (!a) m.set(k, a = []); if (!a.includes(p)) a.push(p); }
  gridDel(p) { const a = this.city.poleGrid.get(this.key(p.x, p.z)); if (a) { const i = a.indexOf(p); if (i >= 0) a.splice(i, 1); } }

  // car `car` closing at `closing` m/s on pole `pl` along normal (nx,nz) (pole -> car). Returns null (solid) or {imp}
  hit(pl, car, nx, nz, closing) {
    const br = pl.br; if (!br || pl.dead) return null;
    const thr = br.thr * (car && car.kind === 'police' ? 0.9 : 1);
    if (closing < thr) return null;
    this.breakPole(pl, car, closing, nx, nz);
    const vn = car.vx * nx + car.vz * nz; // negative while closing
    car.vx -= br.loss * vn * nx; car.vz -= br.loss * vn * nz; // loses only a little speed
    car.yawRate += (Math.random() - 0.5) * 0.4 * br.loss * closing * 0.1;
    return { imp: closing * (br.mass / 450 + 0.1) };
  }
  breakPole(pl, car, closing, nx, nz) {
    const br = pl.br, g = this.g; pl.dead = true; this.gridDel(pl); this.deadList.push(pl); this.broken++;
    for (const r of br.refs) { if (!r || !r.im) continue; r.im.setMatrixAt(r.i, ZERO); r.im.instanceMatrix.needsUpdate = true; }
    if (br.head) { // lamp: light goes out (real light + ground pool)
      const hs = this.city.lampHeads, i = hs.indexOf(br.head); if (i >= 0) hs.splice(i, 1); if (g.lampTimer !== undefined) g.lampTimer = 0;
      if (this.poolPos && this.vq && br.head.pi !== undefined) { const a = this.poolPos.array; for (let k = br.head.pi * this.vq; k < (br.head.pi + 1) * this.vq; k++) a[k * 3 + 1] = -60; this.poolPos.needsUpdate = true; }
    }
    if (this.stumpIM.count < 96) { _q1.identity(); this.stumpIM.setMatrixAt(this.stumpIM.count++, new THREE.Matrix4().makeTranslation(br.x, 0, br.z)); this.stumpIM.instanceMatrix.needsUpdate = true; }
    // fall direction: along the car's travel, a little along the contact normal
    let vx = car.vx, vz = car.vz; const sp = Math.hypot(vx, vz) || 1; vx /= sp; vz /= sp;
    let dx = 0.7 * vx - 0.3 * nx, dz = 0.7 * vz - 0.3 * nz; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    const m = br.mass, H = br.H, mc = (car.mass || 1200) * 0.15, hc = Math.min(0.55, H * 0.5);
    const I = m * H * H / 3, w0 = clamp(mc * closing * hc / (I + mc * hc * hc), 0.4, 9);
    const vb = closing * 0.35 * mc / (mc + m);
    const root = new THREE.Group(); root.position.set(br.x, 0, br.z);
    for (const p of br.parts) { const mesh = new THREE.Mesh(p.geo, p.mat); mesh.matrixAutoUpdate = false; mesh.matrix.copy(p.m); mesh.castShadow = true; mesh.receiveShadow = false; root.add(mesh); }
    g.scene.add(root);
    const psi0 = br.yaw || 0; let psiF = Math.atan2(dz, -dx); if (Math.abs(wrap(psiF - psi0)) > HALF_PI) psiF += Math.PI;
    const r = pl.r || 0.12;
    const b = { pl, br, root, bx: br.x, bz: br.z, dx, dz, th: 0.05, w: w0, vb, psi0, psiF: psi0 + wrap(psiF - psi0), state: 'fall', t: 0, bounces: 0, r: Math.max(0.05, Math.min(r, 0.3)), thG: HALF_PI - Math.asin(clamp(Math.min(r, 0.3) * 0.6 / H, 0, 0.5)), sleep: 0, vx: 0, vz: 0, wv: 0, circles: [] };
    this.bodies.push(b); pl.fb = null; this.pose(b);
    // sparks + dust at the snapped base; metal crunch
    this.sparks(br.x, 0.25, br.z, closing, dx, dz, 10 + closing * 1.2);
    this.dust(br.x, br.z, 4);
    g.audio.snap && g.audio.snap(m); g.audio.clank && g.audio.clank(m, closing);
    this.log.push({ kind: br.kind, v: +closing.toFixed(1), t: +g.time.toFixed(2) });
    while (this.bodies.length > this.maxBodies) { const old = this.bodies.find((q) => q.state === 'sleep'); if (!old) break; this.despawn(old); }
  }
  sparks(x, y, z, v, dx, dz, n) {
    const g = this.g, Q = g.Q ? g.Q.particles : 1; n = Math.min(40, n * Q) | 0;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * Math.min(10, v * 0.5);
      g.sparks.spawn(x, y + Math.random() * 0.3, z, Math.cos(a) * sp + dx * v * 0.2, 1.5 + Math.random() * 4, Math.sin(a) * sp + dz * v * 0.2, 0.3 + Math.random() * 0.5, 0.09, 0.02, 6, 3.2, 1.1, 1, 9, 1.2);
    }
  }
  dust(x, z, n) {
    const g = this.g, c = g.build.smokeColor; n = Math.min(n, 6) * (g.Q && g.Q.particles < 0.7 ? 0.5 : 1) | 0;
    for (let i = 0; i < n; i++) g.smoke.spawn(x + (Math.random() - 0.5), 0.3, z + (Math.random() - 0.5), (Math.random() - 0.5) * 1.5, 0.6, (Math.random() - 0.5) * 1.5, 1.1, 0.8, 3.2, c[0], c[1], c[2], 0.3, -0.3, 1.2);
  }
  pose(b) {
    const r = b.root;
    if (b.state === 'fall') {
      _ax.set(b.dz, 0, -b.dx); _q1.setFromAxisAngle(_ax, b.th);
      const s = clamp(b.th / HALF_PI, 0, 1), psi = b.psi0 + (b.psiF - b.psi0) * s * s * (3 - 2 * s);
      _q2.setFromAxisAngle(_up, psi); r.quaternion.copy(_q1).multiply(_q2);
      r.position.set(b.bx, b.r * Math.sin(b.th) + 0.01, b.bz);
    } else { // lying: pole axis along (dx,dz); keep its settled yaw
      _ax.set(b.dz, 0, -b.dx); _q1.setFromAxisAngle(_ax, b.thL); _q2.setFromAxisAngle(_up, b.psiL); r.quaternion.copy(_q1).multiply(_q2);
      r.position.set(b.bx, b.r + 0.01, b.bz);
    }
  }
  update(dt) {
    if (!this.bodies.length) return; dt = Math.min(dt, 0.05);
    const g = this.g;
    for (let bi = this.bodies.length - 1; bi >= 0; bi--) {
      const b = this.bodies[bi]; if (b.state === 'sleep') continue; b.t += dt;
      const n = 2, h = dt / n;
      if (b.state === 'fall') {
        for (let k = 0; k < n && b.state === 'fall'; k++) {
          b.w += (1.5 * G / b.br.H) * Math.sin(b.th) * h; b.w *= 1 - 0.12 * h; b.th += b.w * h;
          b.bx += b.dx * b.vb * h; b.bz += b.dz * b.vb * h; b.vb *= Math.exp(-1.4 * h);
          if (b.th >= b.thG) {
            b.th = b.thG; const vimp = b.w * b.br.H;
            if (b.w > 0.9 && b.bounces < 2) {
              b.bounces++; this.hitGround(b, vimp);
              b.w = -b.w * 0.24; b.vb += vimp * 0.12;
            } else this.settle(b);
          }
          if (b.th < 0.02 && b.w < 0) { b.th = 0.02; b.w = Math.abs(b.w) * 0.2; }
        }
        if (b.t > 8) this.settle(b);
        if (b.state === 'fall') this.pose(b);
      }
      if (b.state === 'slide') {
        const dm = Math.exp(-3.2 * dt); b.bx += b.vx * dt; b.bz += b.vz * dt; b.vx *= dm; b.vz *= dm;
        const a = b.wv * dt, c = Math.cos(a), s = Math.sin(a); const ndx = b.dx * c - b.dz * s, ndz = b.dx * s + b.dz * c; b.dx = ndx; b.dz = ndz; b.psiL -= a * 0; b.wv *= Math.exp(-4 * dt);
        this.poseLying(b);
        if (Math.hypot(b.vx, b.vz) < 0.1 && Math.abs(b.wv) < 0.12) { b.sleep += dt; if (b.sleep > 0.25) this.sleepBody(b); } else b.sleep = 0;
      }
    }
  }
  poseLying(b) { _ax.set(b.dz, 0, -b.dx); _q1.setFromAxisAngle(_ax, b.thL); _q2.setFromAxisAngle(_up, b.psiL); b.root.quaternion.copy(_q1).multiply(_q2); b.root.position.set(b.bx, b.r + 0.01, b.bz); }
  hitGround(b, v) {
    const br = b.br, H = br.H, tx = b.bx + b.dx * H, tz = b.bz + b.dz * H, g = this.g;
    g.audio.thud && g.audio.thud(br.mass, Math.abs(v));
    this.sparks(tx, 0.15, tz, Math.abs(v), b.dx, b.dz, 4 + Math.abs(v) * 1.5);
    this.dust(tx, tz, 3);
    if (this.pl) this.pl = null;
    g.shake = Math.max(g.shake || 0, Math.min(0.25, 0.04 * Math.abs(v)) * (Math.hypot(tx - g.player.x, tz - g.player.z) < 20 ? 1 : 0));
  }
  settle(b) {
    b.state = 'slide'; b.thL = b.th; b.psiL = b.psi0 + (b.psiF - b.psi0) * 1; // final yaw of the roll
    const vimp = Math.max(0, b.w) * b.br.H; const sl = b.vb + vimp * 0.15;
    b.vx = b.dx * sl; b.vz = b.dz * sl; b.wv = 0; b.sleep = 0; b.w = 0;
    b.thL = b.thG; this.poseLying(b);
  }
  sleepBody(b) { b.state = 'sleep'; this.addCircles(b); }
  addCircles(b) {
    const H = b.br.H, rc = Math.max(0.16, b.r + 0.08), step = rc * 1.5, n = Math.max(1, Math.ceil(H / step));
    this.removeCircles(b);
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n * H, c = { x: b.bx + b.dx * t, z: b.bz + b.dz * t, r: rc, fb: b, br: null, t }; b.circles.push(c); this.gridAdd(c); }
  }
  removeCircles(b) { for (const c of b.circles) this.gridDel(c); b.circles.length = 0; }
  // a car (or cop) touches a lying pole: it gets pushed instead of being a wall
  pushFallen(c, car, nx, nz, pen) {
    const b = c.fb; if (!b) return;
    const closing = -(car.vx * nx + car.vz * nz); // n points pole -> car
    const share = (car.mass || 1200) / ((car.mass || 1200) + b.br.mass * 1.5);
    car.x += nx * pen * 0.35; car.z += nz * pen * 0.35;
    if (closing < 0.05) return;
    if (b.state === 'sleep') { this.removeCircles(b); b.state = 'slide'; b.sleep = 0; b.vx = b.vz = 0; b.wv = 0; }
    const pxm = -nx, pzm = -nz, cx = b.bx + b.dx * b.br.H / 2, cz = b.bz + b.dz * b.br.H / 2, rx = c.x - cx, rz = c.z - cz;
    const tau = rx * pzm - rz * pxm;
    b.vx += pxm * closing * share; b.vz += pzm * closing * share; b.wv = clamp(b.wv + tau * closing * share * 0.9 / (b.br.H * 0.5 + 0.5), -3, 3);
    car.vx += nx * closing * (1 - share) * 0.5; car.vz += nz * closing * (1 - share) * 0.5;
    if (closing > 1.5) { this.g.audio.thud && this.g.audio.thud(b.br.mass, closing * 0.6); this.sparks(c.x, 0.1, c.z, closing, pxm, pzm, 3 + closing); }
  }
  despawn(b) {
    this.removeCircles(b); this.g.scene.remove(b.root); const i = this.bodies.indexOf(b); if (i >= 0) this.bodies.splice(i, 1); b.state = 'gone';
  }
  // test helper: break the pole nearest to (x,z) with a synthetic hit
  reset() {
    for (const b of this.bodies.slice()) this.despawn(b);
    for (const pl of this.deadList) {
      const br = pl.br; pl.dead = false; this.gridAdd(pl);
      for (const r of br.refs) { if (!r || !r.im) continue; r.im.setMatrixAt(r.i, r.m); r.im.instanceMatrix.needsUpdate = true; }
      if (br.head && !this.city.lampHeads.includes(br.head)) this.city.lampHeads.push(br.head);
    }
    this.deadList.length = 0; this.stumpIM.count = 0; this.broken = 0; this.log.length = 0;
    if (this.poolPos && this.poolOrig) { this.poolPos.array.set(this.poolOrig); this.poolPos.needsUpdate = true; }
  }
  stats() { return { broken: this.broken, bodies: this.bodies.length, active: this.bodies.filter((b) => b.state !== 'sleep').length, log: this.log.slice(-6) }; }
}
