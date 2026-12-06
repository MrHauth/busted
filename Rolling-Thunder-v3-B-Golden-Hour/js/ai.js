import { clamp, wrapAngle, lerp } from './util.js?v=cp7';

// ---------------------------------------------------------------------------
// Civilian traffic: kinematic lane following over the real OSM road graph,
// obeying one-ways, drive side and traffic-light phases.
// ---------------------------------------------------------------------------
export class TrafficDriver {
  constructor(car, rng, city) {
    this.car = car; this.rng = rng; this.city = city;
    this.cruise = 8.5 + rng() * 5.5;
    this.speed = this.cruise * 0.6;
  }
  spawnOn(e, dir, s) {
    this.e = e; this.dir = dir; this.lane = (this.rng() * Math.max(1, dir > 0 ? e.lf : e.lb)) | 0;
    this.mode = 'edge'; this.s = s; this.limits();
    if (this.s < this.s0) this.s = this.s0;
  }
  limits() {
    const C = this.city, e = this.e;
    const start = this.dir > 0 ? e.a : e.b, end = this.dir > 0 ? e.b : e.a;
    this.endNode = end;
    this.s0 = Math.min(e.len / 2, C.nodes[start].r * 0.9);
    this.s1 = Math.max(this.s0, e.len - C.nodes[end].r * 0.9 - 0.5);
    this.isMain = /primary|secondary|trunk/.test(e.t);
    this.vmax = Math.min(this.cruise * (this.isMain ? 1.35 : 1), e.t === 'motorway' || e.t === 'trunk' ? 22 : 16);
  }
  beginTurn() {
    const C = this.city, n = this.endNode;
    let opts = C.exits(n, this.e);
    if (!opts.length) opts = [{ e: this.e, dir: -this.dir }];
    let pick = opts[(this.rng() * opts.length) | 0];
    // prefer continuing straight-ish
    const here = C.lanePoint(this.e, this.dir, this.lane, this.s1);
    let bestDot = -2; for (const o of opts) { const q = C.lanePoint(o.e, o.dir, 0, 1); const d = here.tx * q.tx + here.tz * q.tz; if (d > bestDot) { bestDot = d; if (this.rng() < 0.5) pick = o; } }
    if (!pick) { pick = { e: this.e, dir: -this.dir }; }
    const lanesN = Math.max(1, pick.dir > 0 ? pick.e.lf : pick.e.lb), lane = Math.min(this.lane, lanesN - 1);
    const startS = Math.min(pick.e.len / 2, C.nodes[n].r * 0.9);
    const there = C.lanePoint(pick.e, pick.dir, lane, startS);
    const d = Math.hypot(there.x - here.x, there.z - here.z), k = d * 0.45 + 0.5;
    this.bz = [[here.x, here.z], [here.x + here.tx * k, here.z + here.tz * k], [there.x - there.tx * k, there.z - there.tz * k], [there.x, there.z]];
    this.bzL = Math.max(0.5, d * 1.15); this.t = 0; this.mode = 'turn';
    this.sharp = here.tx * there.tx + here.tz * there.tz < 0.7;
    this.next = { e: pick.e, dir: pick.dir, lane, s: startS };
  }
  update(dt, obstacles) {
    if (dt > 0) this._dt = dt;
    const car = this.car, C = this.city;
    let target = this.mode === 'turn' ? Math.min(this.vmax, this.sharp ? 6.5 : 11) : this.vmax;
    // slow before sharp junctions / stop at red lights
    if (this.mode === 'edge') {
      const toEnd = this.s1 - this.s;
      if (toEnd < 25) target = Math.min(target, 7 + toEnd * 0.5);
      const sig = C.signalFor(this.endNode, this.e, this.dir);
      if (sig && sig !== 'green' && toEnd > 0.8) target = Math.min(target, Math.max(0, (toEnd - 1.5) * 0.9));
    }
    const fx = Math.sin(car.h), fz = Math.cos(car.h);
    for (const o of obstacles) {
      if (o === car) continue;
      const rx = o.x - car.x, rz = o.z - car.z;
      if (Math.abs(rx) > 18 || Math.abs(rz) > 18) continue;
      const along = rx * fx + rz * fz; if (along <= 0 || along > 17) continue;
      const lat = Math.abs(-rx * fz + rz * fx);
      if (lat < 2.3) target = Math.min(target, Math.max(0, (along - 6.5) * 1.1));
    }
    this.speed = this.speed + clamp(target - this.speed, -9 * dt, 3.5 * dt);
    const ds = this.speed * dt;
    let x, z, h;
    if (this.mode === 'edge') {
      this.s += ds;
      if (this.s >= this.s1) { this.beginTurn(); return this.update(0, obstacles); }
      const p = C.lanePoint(this.e, this.dir, this.lane, this.s); x = p.x; z = p.z; h = p.h;
    } else {
      this.t += ds / this.bzL;
      if (this.t >= 1) { const n = this.next; this.e = n.e; this.dir = n.dir; this.lane = n.lane; this.s = n.s; this.mode = 'edge'; this.limits(); return this.update(0, obstacles); }
      const [A, B, Cc, D] = this.bz, t = this.t, it = 1 - t;
      x = it * it * it * A[0] + 3 * it * it * t * B[0] + 3 * it * t * t * Cc[0] + t * t * t * D[0];
      z = it * it * it * A[1] + 3 * it * it * t * B[1] + 3 * it * t * t * Cc[1] + t * t * t * D[1];
      const tx = 3 * it * it * (B[0] - A[0]) + 6 * it * t * (Cc[0] - B[0]) + 3 * t * t * (D[0] - Cc[0]);
      const tz = 3 * it * it * (B[1] - A[1]) + 6 * it * t * (Cc[1] - B[1]) + 3 * t * t * (D[1] - Cc[1]);
      h = Math.hypot(tx, tz) > 1e-4 ? Math.atan2(tx, tz) : car.h;
    }
    h = car.h + wrapAngle(h - car.h);
    car.setKinematic(x, z, h, this.speed, this._dt || 0.016);
    car.setBrakeLights(target < this.speed - 0.5 || this.speed < 0.3);
  }
}

// ---------------------------------------------------------------------------
// Police: road-graph navigation + direct pursuit with ramming / boxing.
// ---------------------------------------------------------------------------
export class PoliceDriver {
  constructor(car, city, index) {
    this.car = car; this.city = city; this.index = index;
    this.target = null; this.thinkT = 0; this.stuckT = 0; this.reverseT = 0;
    this.offset = [0, -3.2, 3.2][index % 3];
    this.sees = false;
  }
  update(dt, player, heat) {
    const car = this.car, city = this.city;
    this.thinkT -= dt;
    const dx = player.x - car.x, dz = player.z - car.z, dist = Math.hypot(dx, dz);
    if (this.thinkT <= 0) {
      this.thinkT = 0.18 + Math.random() * 0.08;
      this.sees = dist < 75 && city.lineOfSight(car.x, car.z, player.x, player.z);
      if (this.sees && dist < 60) {
        const lead = clamp(dist / 28, 0, 1) * 0.75;
        let tx = player.x + player.vx * lead, tz = player.z + player.vz * lead;
        if (dist < 22 && this.offset) {
          const pfx = Math.sin(player.h), pfz = Math.cos(player.h);
          tx += -pfz * this.offset + pfx * 3; tz += pfx * this.offset + pfz * 3;
        }
        this.target = [tx, tz]; this.direct = true;
      } else {
        this.direct = false;
        this.target = this.navTarget(player);
      }
    }
    if (!this.target) return;
    // stuck recovery
    if (this.reverseT > 0) {
      this.reverseT -= dt;
      car.input.throttle = 0; car.input.brake = 1; car.input.steer = -this.revSteer; car.input.handbrake = 0;
      return;
    }
    const tx = this.target[0] - car.x, tz = this.target[1] - car.z;
    const desired = Math.atan2(tx, tz);
    const err = wrapAngle(desired - car.h);
    const spd = car.speed;
    let steer = clamp(err * 2.6, -1, 1);
    let throttle = 1, brake = 0, hb = 0;
    const far = dist > 110;
    // CP7 rubber-band: cops close the gap when they fall behind, ease off when right on your bumper
    const topMul = dist > 110 ? 1.2 : dist > 40 ? lerp(1.0 + heat * 0.03, 1.2, (dist - 40) / 70) : 0.95 + heat * 0.035;
    car.spec.topMul = topMul;
    if (Math.abs(err) > 0.75 && spd > 16) { throttle = 0; brake = 0.8; }
    if (Math.abs(err) > 1.2 && spd > 9) hb = 1;
    if (!this.direct) {
      const dn = Math.hypot(tx, tz);
      if (dn < 30 && spd > 22 && this.turning) brake = 0.6;
    }
    car.input.throttle = throttle; car.input.brake = brake; car.input.steer = steer; car.input.handbrake = hb;
    if (spd < 1.2 && throttle > 0) this.stuckT += dt; else this.stuckT = Math.max(0, this.stuckT - dt);
    if (this.stuckT > 1.1) { this.stuckT = 0; this.reverseT = 0.9; this.revSteer = steer >= 0 ? 1 : -1; }
  }
  navTarget(player) {
    this.turning = true;
    return this.city.navTarget(this.car, player, this.nav || (this.nav = {}));
  }
}
