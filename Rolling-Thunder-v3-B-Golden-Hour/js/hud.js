import { fmtMoney, fmtTime, clamp } from './util.js?v=cp6';

const $ = (id) => document.getElementById(id);

export class HUD {
  constructor(build) {
    this.build = build;
    this.el = {
      hud: $('hud'), stars: $('stars'), heatBar: $('heatFill'), evade: $('evadeFill'), evadeWrap: $('evadeWrap'), heatLabel: $('heatLabel'),
      obj: $('objective'), objSub: $('objSub'), cash: $('cash'), bonus: $('bonus'), timer: $('timer'),
      spd: $('spdNum'), gear: $('gear'), arc: $('spdArc'), nitro: $('nitroFill'), nitroWrap: $('nitroWrap'),
      prompt: $('prompt'), popups: $('popups'), bust: $('bustRing'), bustArc: $('bustArc'), carName: $('carName'), flash: $('flash'),
    };
    for (let i = 0; i < 5; i++) { const s = document.createElement('div'); s.className = 'star'; s.innerHTML = STAR_SVG; this.el.stars.appendChild(s); }
    this.starEls = [...this.el.stars.children];
    if (!build.handling.nitro) this.el.nitroWrap.style.display = 'none';
    this.mm = $('minimap'); this.mmx = this.mm.getContext('2d');
    this.buildMapImage();
    this.lastStars = -1;
  }
  buildMapImage() {
    const c = document.createElement('canvas'); c.width = c.height = 16; this.mapImg = c; this.mapK = 1; this.mapOx = 0; this.mapOz = 0;
  }
  setBuildings(city) {
    // real-district minimap drawn from the OSM road graph / footprints
    const [x0, z0, x1, z1] = city.bounds, span = Math.max(x1 - x0, z1 - z0) + 160, S = 2048;
    const c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
    const k = S / span; this.mapK = k; this.mapOx = (x0 + x1) / 2 - span / 2; this.mapOz = (z0 + z1) / 2 - span / 2;
    const Tx = (v) => (v - this.mapOx) * k, Tz = (v) => (v - this.mapOz) * k;
    city.drawMap(x, Tx, Tz, k);
    this.mapImg = c;
  }
  show(v) { this.el.hud.classList.toggle('show', v); }
  update(g) {
    const p = g.focus ? g.focus() : g.player, e = this.el;
    const kmh = Math.round(p.speed * 3.6);
    e.spd.textContent = kmh;
    const frac = clamp(p.speed / (p.spec.top * 1.25), 0, 1);
    e.arc.style.strokeDashoffset = String(283 * (1 - frac * 0.75));
    e.gear.textContent = g.gearText();
    if (this.build.handling.nitro) e.nitro.style.transform = `scaleX(${g.nitro.toFixed(3)})`;
    if (g.stars !== this.lastStars) {
      this.starEls.forEach((s, i) => s.classList.toggle('on', i < g.stars));
      this.lastStars = g.stars;
      e.heatLabel.textContent = g.stars ? 'WANTED' : 'CLEAR';
    }
    this.starEls.forEach((s, i) => s.classList.toggle('blink', i < g.stars && g.seen));
    e.heatBar.style.transform = `scaleX(${clamp(g.heatProg, 0, 1).toFixed(3)})`;
    const evNeed = g.evadeNeed();
    e.evadeWrap.style.opacity = !g.seen && g.stars > 0 ? 1 : 0.25;
    e.evade.style.transform = `scaleX(${clamp(g.evade / evNeed, 0, 1).toFixed(3)})`;
    e.cash.textContent = fmtMoney(g.loot + g.bonus);
    e.bonus.textContent = g.bonus > 0 ? `+${fmtMoney(g.bonus)} bonus` : 'loot secured';
    e.timer.textContent = fmtTime(g.timeLeft);
    e.timer.classList.toggle('low', g.timeLeft < 30);
    const dSafe = Math.hypot(p.x - g.safePos.x, p.z - g.safePos.z);
    if (g.stars > 2) { e.obj.textContent = 'LOSE THE COPS'; e.objSub.textContent = `Break line of sight to drop heat · safehouse needs ≤2★`; }
    else { e.obj.textContent = 'REACH THE SAFEHOUSE'; e.objSub.textContent = `${Math.round(dSafe)} m · follow the green beacon`; }
    e.objSub.textContent += `  ·  ⏱ ${fmtTime(g.timeLeft)}`;
    // bust ring
    const b = clamp(g.bust / 3, 0, 1);
    e.bust.style.opacity = b > 0.02 ? 1 : 0;
    e.bustArc.style.strokeDashoffset = String(301 * (1 - b));
    this.drawMinimap(g);
  }
  prompt(text) { const e = this.el.prompt; if (text) { e.innerHTML = text; e.classList.add('show'); } else e.classList.remove('show'); }
  popup(text, cls = '') {
    const d = document.createElement('div'); d.className = 'popup ' + cls; d.innerHTML = text;
    this.el.popups.appendChild(d); setTimeout(() => d.remove(), 1900);
  }
  flash(color = 'rgba(255,40,30,0.35)') { const f = this.el.flash; f.style.background = `radial-gradient(ellipse at center, transparent 40%, ${color})`; f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
  drawMinimap(g) {
    const x = this.mmx, S = this.mm.width, p = g.focus ? g.focus() : g.player, k = this.mapK;
    const zoom = 2.3 - clamp(p.speed / 60, 0, 1) * 0.6;
    x.save();
    x.clearRect(0, 0, S, S);
    x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); x.clip();
    x.fillStyle = '#0b1018'; x.fillRect(0, 0, S, S);
    const phi = Math.atan2(Math.cos(p.h), Math.sin(p.h));
    x.translate(S / 2, S / 2 + S * 0.12); x.rotate(-Math.PI / 2 - phi); x.scale(zoom, zoom);
    x.translate(-(p.x - this.mapOx) * k, -(p.z - this.mapOz) * k);
    x.drawImage(this.mapImg, 0, 0);
    const Tx = (v) => (v - this.mapOx) * k, Tz = (v) => (v - this.mapOz) * k;
    // route hint line to safehouse
    x.strokeStyle = 'rgba(80,255,150,0.5)'; x.lineWidth = 3 / zoom; x.setLineDash([6 / zoom, 6 / zoom]);
    x.beginPath(); x.moveTo(Tx(p.x), Tz(p.z)); x.lineTo(Tx(g.safePos.x), Tz(g.safePos.z)); x.stroke(); x.setLineDash([]);
    // traffic
    x.fillStyle = 'rgba(200,210,230,0.55)';
    for (const c of g.traffic) x.fillRect(Tx(c.x) - 2 / zoom, Tz(c.z) - 2 / zoom, 4 / zoom, 4 / zoom);
    // police
    const blink = (g.time * 4) % 1 < 0.5;
    for (const c of g.police) {
      x.fillStyle = c.disabled ? '#555' : (blink ? '#ff3344' : '#3388ff');
      x.beginPath(); x.arc(Tx(c.x), Tz(c.z), 5 / zoom, 0, Math.PI * 2); x.fill();
      if (!c.disabled && c.driver && c.driver.sees) { x.strokeStyle = 'rgba(255,60,60,0.5)'; x.lineWidth = 1.5 / zoom; x.beginPath(); x.arc(Tx(c.x), Tz(c.z), 11 / zoom, 0, Math.PI * 2); x.stroke(); }
    }
    // bank
    x.fillStyle = '#ffcc55'; x.beginPath(); x.arc(Tx(g.bankPos.x), Tz(g.bankPos.z), 5 / zoom, 0, Math.PI * 2); x.fill();
    x.restore();
    // safehouse icon (clamped to ring)
    const dx = g.safePos.x - p.x, dz = g.safePos.z - p.z;
    const ang = Math.atan2(dz, dx) + (-Math.PI / 2 - phi);
    const dist = Math.hypot(dx, dz) * k * zoom;
    const cx = S / 2, cy = S / 2 + S * 0.12;
    const rMax = S / 2 - 12;
    let sx = cx + Math.cos(ang) * dist, sy = cy + Math.sin(ang) * dist;
    const rr = Math.hypot(sx - S / 2, sy - S / 2);
    if (rr > rMax) { sx = S / 2 + (sx - S / 2) / rr * rMax; sy = S / 2 + (sy - S / 2) / rr * rMax; }
    x.fillStyle = '#2bff88'; x.strokeStyle = '#03140a'; x.lineWidth = 2;
    x.beginPath(); x.arc(sx, sy, 8, 0, Math.PI * 2); x.fill(); x.stroke();
    x.fillStyle = '#03140a'; x.font = 'bold 10px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('S', sx, sy + 0.5);
    // player arrow
    x.save(); x.translate(cx, cy);
    x.fillStyle = '#fff'; x.shadowColor = '#000'; x.shadowBlur = 6;
    x.beginPath(); x.moveTo(0, -10); x.lineTo(7, 8); x.lineTo(0, 4); x.lineTo(-7, 8); x.closePath(); x.fill();
    x.restore();
    // ring
    x.strokeStyle = 'rgba(255,255,255,0.18)'; x.lineWidth = 2; x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2); x.stroke();
  }
}

const STAR_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.2 6.8.8-5 4.6 1.4 6.7L12 17.4l-6.1 3.4 1.4-6.7-5-4.6 6.8-.8z"/></svg>';
