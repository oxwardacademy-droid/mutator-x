// Liaison drone MAVLink (UDP/TCP), commandes de vol avec garde-fous, et simulateur parlant le vrai protocole.
import dgram from 'node:dgram';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Parser, encode, pack } from './mavlink.js';
import db from './store.js';

const R = 6371000, rad = (d) => d * Math.PI / 180;
export function distance(a, b) {
  const x = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
const MODES = { 0: 'STABILIZE', 2: 'ALT_HOLD', 3: 'AUTO', 4: 'GUIDED', 5: 'LOITER', 6: 'RTL', 9: 'LAND', 16: 'POSHOLD' };
const RESULT = ['acceptée', 'temporairement refusée', 'refusée', 'non prise en charge', 'échouée', 'en cours'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Drone extends EventEmitter {
  constructor() { super(); this.reset(); }
  reset() { this.link = null; this.seq = 0; this.home = null; this.mission = null; this.acks = []; this.t = { connected: false, kind: null }; }

  async connect({ kind, host = '127.0.0.1', port }) {
    this.disconnect();
    port = Number(port) || (kind === 'tcp' ? 5760 : 14550);
    if (port < 1 || port > 65535) throw new Error('Port invalide');
    const parser = new Parser((m) => this.receive(m));
    if (kind === 'tcp') {
      const s = net.connect({ host, port });
      await new Promise((ok, ko) => { s.once('connect', ok); s.once('error', ko); s.setTimeout(6000, () => { s.destroy(); ko(new Error('Délai de connexion dépassé')); }); });
      s.setTimeout(0); s.on('data', (d) => parser.push(d)); s.on('error', () => {}); s.on('close', () => { if (this.link?.raw === s) this.disconnect(); });
      this.link = { raw: s, send: (b) => s.write(b), close: () => s.destroy() };
    } else {
      const s = dgram.createSocket('udp4'); let peer = null;
      await new Promise((ok, ko) => { s.once('error', ko); s.bind(kind === 'sim' ? 0 : port, kind === 'sim' ? '127.0.0.1' : '0.0.0.0', ok); });
      s.on('error', () => {});
      s.on('message', (d, r) => { if (!peer) peer = r; if (peer.address === r.address) { peer = r; parser.push(d); } });
      const sim = kind === 'sim' ? new Simulator(s.address().port, db.settings.home) : null;
      this.link = { raw: s, send: (b) => peer && s.send(b, peer.port, peer.address), close: () => { sim?.stop(); s.close(); } };
    }
    this.t = { connected: false, kind, since: Date.now() };
    this.beat = setInterval(() => {
      this.send(0, pack.heartbeat());
      if (this.t.connected && Date.now() - this.t.seen > 5000) { this.t.connected = false; this.cancel('Liaison perdue'); this.emit('lost'); }
      this.emit('telemetry', this.state());
    }, 1000);
    for (let i = 0; i < 50 && !this.t.connected; i++) await wait(100);
    return this.state();
  }
  disconnect() { clearInterval(this.beat); this.cancel('Déconnexion'); try { this.link?.close(); } catch {} this.reset(); }
  send(id, payload) { this.link?.send(encode(id, payload, { seq: this.seq++ })); }

  receive(m) {
    const t = this.t;
    if (m.id === 0) {
      if (m.autopilot === 8) return; // composant qui n'est pas un autopilote
      if (t.sys && t.sys !== m.sys) return;
      const first = !t.connected;
      Object.assign(t, { connected: true, sys: m.sys, comp: m.comp, armed: m.armed, autopilot: m.autopilot, seen: Date.now(), mode: m.autopilot === 3 ? MODES[m.mode] || `MODE ${m.mode}` : `PX4 ${m.mode >>> 16 & 255}` });
      if (first) { this.send(66, pack.requestStreams(m.sys, m.comp)); this.emit('linked'); }
      return;
    }
    if (m.sys !== t.sys) return;
    if (m.id === 1) Object.assign(t, { battery: m.battery, voltage: m.voltage });
    if (m.id === 24) Object.assign(t, { fix: m.fix, sats: m.sats });
    if (m.id === 30) Object.assign(t, { roll: m.roll * 180 / Math.PI, pitch: m.pitch * 180 / Math.PI });
    if (m.id === 33) {
      Object.assign(t, { lat: m.lat, lng: m.lng, alt: m.alt, speed: Math.hypot(m.vx, m.vy), hdg: m.hdg });
      if (!t.armed && t.fix >= 3) this.home = { lat: m.lat, lng: m.lng };
    }
    if (m.id === 77) { const w = this.acks.find((a) => a.command === m.command); if (w && m.result !== 5) { this.acks.splice(this.acks.indexOf(w), 1); w.done(m.result); } }
  }
  state() { return { ...this.t, home: this.home, mission: this.mission && { name: this.mission.name, step: this.mission.step } }; }

  async command(cmd, params) {
    if (!this.t.connected) throw new Error('Aucun drone connecté');
    for (let n = 0; n < 3; n++) {
      const entry = { command: cmd };
      const result = await new Promise((done) => { entry.done = done; this.acks.push(entry); this.send(76, pack.command(this.t.sys, this.t.comp, cmd, params)); setTimeout(() => done(-1), 1500); });
      const i = this.acks.indexOf(entry); if (i >= 0) this.acks.splice(i, 1);
      if (result === 0) return true;
      if (result > 0) throw new Error(`Commande ${RESULT[result] || result} par le drone`);
    }
    throw new Error('Le drone ne répond pas à la commande');
  }
  mode(n) { return this.command(176, [1, n]); }

  preflight(target) {
    const t = this.t, s = db.settings, bad = [];
    if (!t.connected) return ['aucun drone connecté'];
    if (!(t.fix >= 3)) bad.push('position GPS insuffisante');
    if (!(t.battery >= s.droneMinBattery)) bad.push(`batterie ${t.battery >= 0 ? t.battery + ' %' : 'inconnue'} (minimum ${s.droneMinBattery} %)`);
    if (this.wind?.() > s.droneMaxWindKmh) bad.push(`vent ${Math.round(this.wind())} km/h (maximum ${s.droneMaxWindKmh})`);
    if (target && !this.home) bad.push('point de départ inconnu');
    if (target && this.home && distance(this.home, target) > s.droneMaxRangeM) bad.push(`cible à ${Math.round(distance(this.home, target))} m (portée autorisée ${s.droneMaxRangeM} m)`);
    return bad;
  }
  checkTarget(p) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) || !Number.isFinite(p.alt)) throw new Error('Coordonnées invalides');
    if (p.alt < 2 || p.alt > db.settings.droneMaxAltM) throw new Error(`Altitude hors limites (2 à ${db.settings.droneMaxAltM} m)`);
    if (this.t.autopilot !== 3) throw new Error('Le vol vers un point est pris en charge uniquement avec ArduPilot');
    if (!this.home) throw new Error('Point de départ inconnu');
    if (distance(this.home, p) > db.settings.droneMaxRangeM) throw new Error(`Point hors de la portée autorisée (${db.settings.droneMaxRangeM} m)`);
  }

  async takeoff(alt) {
    alt = Number(alt);
    if (!(alt >= 2 && alt <= db.settings.droneMaxAltM)) throw new Error(`Altitude hors limites (2 à ${db.settings.droneMaxAltM} m)`);
    const bad = this.preflight(); if (bad.length) throw new Error('Décollage refusé : ' + bad.join(', '));
    if (this.t.autopilot === 3) await this.mode(4);
    if (!this.t.armed) await this.command(400, [1]);
    await this.command(22, [0, 0, 0, NaN, 0, 0, alt].map((v) => Number.isNaN(v) ? 0 : v));
  }
  goto(p) { this.checkTarget(p); this.send(86, pack.goto(this.t.sys, this.t.comp, p.lat, p.lng, p.alt)); }

  // Commandes manuelles : elles reprennent toujours la main sur le pilotage automatique.
  async manual(action, a = {}) {
    if (!this.t.connected) throw new Error('Aucun drone connecté');
    this.cancel('Reprise manuelle');
    const t = this.t, step = Number(a.step) || 5;
    switch (action) {
      case 'takeoff': return this.takeoff(a.alt ?? 20);
      case 'land': return this.command(21, []);
      case 'rtl': return this.command(20, []);
      case 'hold': return t.autopilot === 3 ? this.mode(5) : this.goto({ lat: t.lat, lng: t.lng, alt: t.alt });
      case 'up': case 'down': case 'goto': {
        const p = action === 'goto' ? { lat: Number(a.lat), lng: Number(a.lng), alt: Number(a.alt ?? t.alt) } : { lat: t.lat, lng: t.lng, alt: t.alt + (action === 'up' ? step : -step) };
        if (!t.armed) throw new Error('Le drone est au sol');
        this.checkTarget(p); if (t.mode !== 'GUIDED') await this.mode(4); return this.goto(p);
      }
      case 'yaw': return this.command(115, [Math.abs(Number(a.deg) || 30), 30, Number(a.deg) < 0 ? -1 : 1, 1]);
      default: throw new Error('Commande inconnue');
    }
  }

  cancel(reason) { if (this.mission) { this.mission.cancelled = true; const m = this.mission; this.mission = null; this.emit('mission', { name: m.name, status: 'interrompue', reason }); } }

  // Pilotage automatique : décollage, points de passage, observation, retour à la base.
  async autopilot(name, points, alt, holdS = 5) {
    if (this.mission) throw new Error('Une mission est déjà en cours');
    const pts = points.map((p) => ({ lat: p.lat, lng: p.lng, alt }));
    pts.forEach((p) => this.checkTarget(p));
    const m = this.mission = { name, step: 'Contrôles avant vol', cancelled: false };
    const until = async (ok, s, what) => { for (let i = 0; i < s * 4; i++) { if (m.cancelled) throw new Error('interrompue'); if (ok()) return; await wait(250); } throw new Error(`Délai dépassé : ${what}`); };
    this.emit('mission', { name, status: 'démarrée' });
    try {
      m.step = 'Décollage';
      if (!this.t.armed || this.t.alt < 2) { await this.takeoff(alt); await until(() => this.t.alt > alt * 0.9, 90, 'décollage'); }
      for (let i = 0; i < pts.length; i++) {
        m.step = `Point ${i + 1}/${pts.length}`;
        this.goto(pts[i]);
        await until(() => distance(this.t, pts[i]) < 4, 600, m.step);
        const end = Date.now() + holdS * 1000; await until(() => Date.now() > end, holdS + 2, 'observation');
        if (this.t.battery >= 0 && this.t.battery < 25) { m.step = 'Batterie faible'; break; }
      }
      m.step = 'Retour à la base';
      await this.command(20, []); await until(() => !this.t.armed, 900, 'retour à la base');
      this.mission = null; this.emit('mission', { name, status: 'terminée' });
    } catch (e) {
      if (m.cancelled) return;
      this.mission = null; this.emit('mission', { name, status: 'échouée', reason: e.message });
      if (this.t.connected && this.t.armed) this.command(20, []).catch(() => {});
    }
  }
}

// Simulateur : un quadricoptère ArduPilot simplifié, relié par UDP comme un appareil réel.
export class Simulator {
  constructor(port, home) {
    this.s = dgram.createSocket('udp4'); this.port = port; this.seq = 0;
    this.home = { lat: home.lat, lng: home.lng };
    this.d = { ...this.home, alt: 0, hdg: 0, armed: false, mode: 5, battery: 96, target: null, speed: Number(process.env.MX_SIM_SPEED) || 12 };
    const parser = new Parser((m) => this.receive(m));
    this.s.on('message', (b) => parser.push(b)); this.s.on('error', () => {});
    this.n = 0; this.timer = setInterval(() => this.tick(0.1), 100);
  }
  stop() { clearInterval(this.timer); this.s.close(); }
  send(id, p) { this.s.send(encode(id, p, { seq: this.seq++, sys: 1, comp: 1 }), this.port, '127.0.0.1'); }
  receive(m) {
    const d = this.d;
    if (m.id === 86 && d.mode === 4 && d.armed) d.target = { lat: m.lat, lng: m.lng, alt: m.alt };
    if (m.id !== 76) return;
    let r = 0; const p = m.params;
    if (m.command === 176) d.mode = p[1];
    else if (m.command === 400) d.armed = !!p[0];
    else if (m.command === 22) { if (d.armed && d.mode === 4) d.target = { lat: d.lat, lng: d.lng, alt: p[6] }; else r = 4; }
    else if (m.command === 21) { d.mode = 9; d.target = { lat: d.lat, lng: d.lng, alt: 0 }; }
    else if (m.command === 20) { d.mode = 6; d.target = { ...this.home, alt: d.alt }; }
    else if (m.command === 115) d.hdg = (d.hdg + p[0] * p[2] + 360) % 360;
    else r = 3;
    this.send(77, pack.ack(m.command, r));
  }
  tick(dt) {
    const d = this.d; let vx = 0, vy = 0;
    if (d.armed && d.target) {
      const north = (d.target.lat - d.lat) * 111320, east = (d.target.lng - d.lng) * 111320 * Math.cos(rad(d.lat)), dist = Math.hypot(north, east);
      const climb = Math.max(-1, Math.min(1, d.target.alt - d.alt)) * d.speed / 3 * dt; d.alt = Math.max(0, Math.abs(d.target.alt - d.alt) < 0.05 ? d.target.alt : d.alt + climb);
      if (dist > 0.5) {
        const v = Math.min(d.speed, dist / dt); vx = north / dist * v; vy = east / dist * v;
        d.lat += vx * dt / 111320; d.lng += vy * dt / (111320 * Math.cos(rad(d.lat))); d.hdg = (Math.atan2(vy, vx) * 180 / Math.PI + 360) % 360;
      } else if (d.mode === 6) d.target.alt = 0;
      if ((d.mode === 9 || d.mode === 6) && d.alt < 0.1 && dist < 1) { d.armed = false; d.target = null; d.mode = 5; }
      d.battery = Math.max(0, d.battery - 0.02 * dt);
    }
    if (this.n % 10 === 0) { this.send(0, pack.heartbeat({ mode: d.mode, type: 2, autopilot: 3, base: d.armed ? 217 : 89 })); this.send(1, pack.sysStatus({ voltage: 11 + d.battery / 60, battery: d.battery })); this.send(24, pack.gps({ ...d, fix: 3, sats: 14 })); }
    if (this.n % 2 === 0) { this.send(33, pack.position({ ...d, vx, vy })); this.send(30, pack.attitude({ pitch: -vx * 0.01, roll: vy * 0.01, yaw: rad(d.hdg) })); }
    this.n++;
  }
}
