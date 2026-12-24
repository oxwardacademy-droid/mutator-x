// Mutator X — serveur HTTP. © ON-PONY ManageCorp. Licence AGPL-3.0.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import db, { ROOT, DATA, save, flush, seal, unseal, id, audit } from './store.js';
import * as mon from './monitor.js';
import { mcpServer, mcpClient, research } from './ai.js';

const LOCAL = process.env.MX_LOCAL === '1';
const PORT = Number(process.env.PORT) || 4848, HOST = LOCAL ? '127.0.0.1' : process.env.HOST || '0.0.0.0';
const PUB = path.join(ROOT, 'public');
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const same = (a, b) => { const x = Buffer.from(sha(String(a))), y = Buffer.from(sha(String(b))); return crypto.timingSafeEqual(x, y); };
class Err extends Error { constructor(status, m) { super(m); this.status = status; } }
const need = (ok, m, status = 400) => { if (!ok) throw new Err(status, m); };
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const coord = (o) => { const lat = Number(o.lat), lng = Number(o.lng); need(o.lat !== '' && o.lng !== '' && o.lat != null && o.lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180, 'Coordonnées invalides'); return { lat, lng }; };
const webUrl = (v, protos = ['http:', 'https:']) => { let u; try { u = new URL(v); } catch {} need(u && protos.includes(u.protocol), 'Adresse invalide'); return u.href; };

// ---- Comptes ----
const scrypt = (p, salt) => new Promise((ok, ko) => crypto.scrypt(p, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? ko(e) : ok(k.toString('hex'))));
async function makeUser(b, role) {
  const name = text(b.name, 60).toLowerCase(); need(/^[\p{L}\p{N}._@-]{3,60}$/u.test(name), 'Identifiant : 3 caractères minimum, sans espace');
  need(String(b.password || '').length >= 12, 'Mot de passe : 12 caractères minimum'); need(!db.users.some((u) => u.name === name), 'Cet identifiant existe déjà');
  const salt = crypto.randomBytes(16).toString('hex'); return { id: id(), name, role, salt, hash: await scrypt(b.password, salt), at: Date.now() };
}
const codeFile = path.join(DATA, 'setup-code.txt');
if (!db.users.length && !LOCAL && !process.env.MX_SETUP_CODE && !fs.existsSync(codeFile)) fs.writeFileSync(codeFile, crypto.randomBytes(9).toString('base64url'), { mode: 0o600 });
function openSession(req, res, user) {
  const t = crypto.randomBytes(32).toString('base64url'); db.sessions[sha(t)] = { user: user.id, exp: Date.now() + 12 * 3600e3 };
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < Date.now()) delete db.sessions[k];
  save(); const https = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('set-cookie', `mx=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${https ? '; Secure' : ''}`);
}
const cookie = (req) => /(?:^|;\s*)mx=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
function who(req) { const c = cookie(req), s = c && db.sessions[sha(c)]; return s && s.exp > Date.now() ? db.users.find((u) => u.id === s.user) : null; }
const RANK = { viewer: 1, operator: 2, admin: 3 };
const tries = new Map();
function throttle(req, n = 8) { const k = (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress, t = tries.get(k); if (t && t.until > Date.now()) { need(t.n < n, 'Trop de tentatives, réessayez dans 10 minutes', 429); t.n++; } else tries.set(k, { n: 1, until: Date.now() + 600e3 }); return () => tries.delete(k); }

// ---- Biométrie : lecteur d'empreinte de l'appareil (WebAuthn). L'empreinte ne quitte jamais le capteur. ----
const challenges = new Map();
function challenge(user, person) { const c = crypto.randomBytes(32).toString('base64url'); challenges.set(c, { user, person, exp: Date.now() + 120e3 }); for (const [k, v] of challenges) if (v.exp < Date.now()) challenges.delete(k); return c; }
function checkClient(req, b, type, user, person) {
  const raw = Buffer.from(b.clientData, 'base64url'), c = JSON.parse(raw), s = challenges.get(c.challenge); challenges.delete(c.challenge);
  need(s && s.exp > Date.now() && s.user === user && s.person === person, 'Demande expirée, recommencez'); need(c.type === type && new URL(c.origin).host === req.headers.host, 'Origine invalide');
  const auth = Buffer.from(b.authData, 'base64url'); need(auth.subarray(0, 32).equals(crypto.createHash('sha256').update(req.headers.host.split(':')[0]).digest()), 'Domaine invalide');
  need((auth[32] & 5) === 5, "Le capteur n'a pas vérifié la personne"); return { raw, auth };
}
const personView = (p) => ({ id: p.id, name: p.name, role: p.role, purpose: p.purpose, consentAt: p.consentAt, consentBy: p.consentBy, expires: p.expires, keys: p.keys.map((k) => ({ id: k.id, at: k.at })), files: p.files.map((f) => ({ id: f.id, name: f.name, kind: f.kind, at: f.at })), last: p.last });

// ---- Collections simples : validation à l'écriture ----
const COLL = {
  zones: { role: 'operator', make: (b) => { const polygon = (b.polygon || []).slice(0, 60).map((p) => { const c = coord({ lat: p[0], lng: p[1] }); return [c.lat, c.lng]; }); need(polygon.length >= 3, 'Une zone comporte au moins 3 points'); return { name: text(b.name) || 'Zone', kind: b.kind === 'côte' ? 'côte' : 'superficie', polygon, active: b.active !== false, droneMode: ['off', 'confirm', 'auto'].includes(b.droneMode) ? b.droneMode : 'confirm', alt: Math.max(5, Math.min(120, Number(b.alt) || 40)), ignore: (b.ignore || []).map((x) => text(x, 80)).filter(Boolean).slice(0, 50) }; }, after: () => { mon.startAIS(); mon.pollWeather().catch(() => {}); } },
  sites: { role: 'operator', make: (b) => ({ name: text(b.name) || 'Site', resource: text(b.resource, 80), status: text(b.status, 40) || 'à étudier', quantity: text(b.quantity, 80), notes: text(b.notes, 4000), geology: text(b.geology, 1000), ...coord(b) }) },
  reports: { role: 'operator', make: (b) => ({ title: text(b.title) || 'Rapport', body: text(b.body, 50000) }) },
  devices: { role: 'admin', make: (b, old) => { const kind = ['mjpeg', 'snapshot', 'video', 'rtsp'].includes(b.kind) ? b.kind : 'mjpeg'; const hasPos = b.lat !== '' && b.lat != null; return { name: text(b.name) || 'Caméra', kind, url: webUrl(b.url, kind === 'rtsp' ? ['rtsp:', 'rtsps:'] : undefined), login: b.password ? seal({ user: text(b.user), password: String(b.password) }) : old?.login || null, ...(hasPos ? coord(b) : { lat: null, lng: null }) }; } },
  mcpServers: { role: 'admin', make: (b, old) => ({ name: text(b.name) || 'Serveur MCP', url: webUrl(b.url), token: b.token ? seal(String(b.token)) : old?.token || null }) },
  hooks: { role: 'admin', make: (b, old) => ({ name: text(b.name) || 'Application', url: webUrl(b.url), enabled: b.enabled !== false, secret: b.secret ? seal(String(b.secret)) : old?.secret || null }) },
};
const HIDE = ['login', 'token', 'secret', 'password'];
const clean = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => HIDE.includes(k) ? [k, !!v] : [k, v]));

function reach(host, port) { return new Promise((ok) => { const t0 = Date.now(), s = net.connect({ host, port }); const end = (r) => { s.destroy(); ok(r); }; s.setTimeout(5000, () => end({ ok: false, detail: 'aucune réponse en 5 s' })); s.once('connect', () => end({ ok: true, detail: `joignable en ${Date.now() - t0} ms` })); s.once('error', (e) => end({ ok: false, detail: e.code || e.message })); }); }
async function camera(d, req, res) {
  if (d.kind === 'rtsp') {
    const u = new URL(d.url), l = unseal(d.login); if (l) { u.username = encodeURIComponent(l.user); u.password = encodeURIComponent(l.password); }
    const p = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-loglevel', 'error', '-rtsp_transport', 'tcp', '-i', u.href, '-an', '-vf', 'fps=10,scale=960:-2', '-q:v', '6', '-f', 'mpjpeg', '-boundary_tag', 'mxframe', 'pipe:1'], { windowsHide: true });
    p.on('error', () => { if (!res.headersSent) { res.writeHead(502); res.end('FFmpeg est requis pour les caméras RTSP'); } });
    p.stdout.once('data', (c) => { res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=mxframe', 'cache-control': 'no-store' }); res.write(c); p.stdout.pipe(res); });
    p.once('exit', () => { if (!res.headersSent) res.writeHead(502); res.end(); }); res.on('close', () => p.kill()); return;
  }
  const l = unseal(d.login), ac = new AbortController(); res.on('close', () => ac.abort());
  const r = await fetch(d.url, { signal: ac.signal, redirect: 'manual', headers: { ...(l ? { authorization: 'Basic ' + Buffer.from(`${l.user}:${l.password}`).toString('base64') } : {}), ...(req.headers.range ? { range: req.headers.range } : {}) } }).catch((e) => { throw new Err(502, 'Caméra injoignable : ' + (e.cause?.code || e.message)); });
  const type = r.headers.get('content-type') || ''; need(r.ok && /^(image\/|video\/|multipart\/x-mixed-replace)/i.test(type) && !/svg/i.test(type), `Flux non reconnu (HTTP ${r.status}, ${type || 'type absent'})`, 502);
  const h = { 'content-type': type, 'cache-control': 'no-store' }; for (const k of ['content-range', 'accept-ranges', 'content-length']) if (r.headers.get(k)) h[k] = r.headers.get(k);
  res.writeHead(r.status, h); try { for await (const c of r.body) if (!res.write(c)) await new Promise((ok) => { res.once('drain', ok); res.once('close', ok); }); } catch {} res.end();
}

const routes = [];
const on = (method, pattern, role, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[\\w-]+)') + '$'), role, fn });

on('GET', '/api/status', null, () => ({ setup: !db.users.length, needsCode: !LOCAL, local: LOCAL, version: '2.0.0' }));
on('POST', '/api/setup', null, async ({ b, req, res }) => {
  need(!db.users.length, 'Le compte administrateur existe déjà', 403); const reset = throttle(req);
  if (!LOCAL) need(b.code && same(b.code, process.env.MX_SETUP_CODE || fs.readFileSync(codeFile, 'utf8').trim()), "Code d'installation incorrect", 403);
  const u = await makeUser(b, 'admin'); need(!db.users.length, 'Le compte administrateur existe déjà', 403); db.users.push(u); fs.rmSync(codeFile, { force: true }); reset(); openSession(req, res, u); audit(u.name, 'installation'); return { ok: true };
});
on('POST', '/api/login', null, async ({ b, req, res }) => {
  const reset = throttle(req), u = db.users.find((x) => x.name === text(b.name, 60).toLowerCase()), h = await scrypt(String(b.password || ''), u?.salt || 'x');
  need(u && same(h, u.hash), 'Identifiant ou mot de passe incorrect', 401); reset(); openSession(req, res, u); audit(u.name, 'connexion'); return { ok: true };
});
on('POST', '/api/logout', 'viewer', ({ req, res }) => { delete db.sessions[sha(cookie(req))]; save(); res.setHeader('set-cookie', 'mx=; Path=/; Max-Age=0'); return { ok: true }; });
on('GET', '/api/state', 'viewer', ({ u }) => ({
  me: { id: u.id, name: u.name, role: u.role }, local: LOCAL, risk: mon.risk(), settings: db.settings, alerts: db.alerts.slice(0, 200), dispatches: db.dispatches.slice(0, 20), records: db.records.slice(0, 100), quakes: mon.live.quakes, hazards: mon.live.hazards, weather: mon.live.weather, vessels: Object.values(mon.live.vessels), sources: mon.live.sources, drone: mon.drone.state(),
  ...Object.fromEntries(Object.keys(COLL).filter((k) => !['mcpServers', 'hooks'].includes(k) || u.role === 'admin').map((k) => [k, db[k].map(clean).map((o) => k === 'devices' && u.role !== 'admin' ? { ...o, url: undefined } : o)])),
  ...(u.role === 'admin' ? { users: db.users.map(({ id, name, role, at }) => ({ id, name, role, at })), secrets: Object.fromEntries(['anthropic', 'ais'].map((k) => [k, !!db.secrets[k]])), tokens: Object.keys(db.tokens), audit: db.audit.slice(0, 100) } : {}),
}));
on('GET', '/api/satellites', 'viewer', () => mon.live.tle);
on('GET', '/api/stream', 'viewer', ({ req, res }) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 3000\n\n');
  const f = (e) => { if (!who(req)) return res.end(); res.write(`data: ${JSON.stringify(e)}\n\n`); }; mon.bus.on('event', f); const k = setInterval(() => who(req) ? res.write(': ok\n\n') : res.end(), 20000); res.on('close', () => { clearInterval(k); mon.bus.off('event', f); });
});
on('GET', '/api/geology', 'viewer', async ({ q }) => { const c = coord({ lat: q.get('lat'), lng: q.get('lng') }); const r = await fetch(`https://macrostrat.org/api/v2/geologic_units/map?lat=${c.lat}&lng=${c.lng}`, { signal: AbortSignal.timeout(20000) }).catch(() => null); need(r?.ok, 'Service géologique indisponible', 502); return ((await r.json()).success?.data || []).slice(0, 6).map((g) => ({ name: g.name, lith: g.lith, age: g.best_int_name, from: g.b_age, to: g.t_age, desc: g.descrip })); });

on('POST', '/api/alerts', 'operator', ({ b, u }) => mon.raise({ kind: 'signalement', level: b.level, title: text(b.title) || 'Signalement', detail: b.detail, source: u.name, ...(b.lat != null && b.lat !== '' ? coord(b) : {}) }));
on('POST', '/api/alerts/:id/ack', 'operator', ({ p, u }) => { const a = db.alerts.find((x) => x.id === p.id); need(a, 'Alerte introuvable', 404); a.ack = { by: u.name, at: Date.now() }; save(); return a; });
on('POST', '/api/detections', 'operator', ({ b, u }) => { const LABELS = { person: 'personne', boat: 'bateau', car: 'véhicule', truck: 'camion', motorcycle: 'moto', bicycle: 'vélo', bus: 'bus', airplane: 'aéronef', motion: 'mouvement' }; need(LABELS[b.label], 'Type inconnu'); const c = coord(b), hits = mon.observe({ ...c, label: LABELS[b.label], source: text(b.device, 80) || u.name }); return { alerts: hits.length }; });

on('POST', '/api/drone/connect', 'operator', async ({ b, u }) => { need(['sim', 'udp', 'tcp'].includes(b.kind), 'Type de liaison inconnu'); need(!mon.drone.t.armed, 'Le drone actuel est en vol'); audit(u.name, 'drone.connexion', b.kind); try { return await mon.drone.connect({ kind: b.kind, host: text(b.host) || undefined, port: b.port }); } catch (e) { throw new Err(502, 'Connexion impossible : ' + (e.code || e.message)); } });
on('POST', '/api/drone/disconnect', 'operator', ({ u, b }) => { need(!mon.drone.t.armed || b.force === true, 'Le drone est en vol : posez-le avant de déconnecter'); audit(u.name, 'drone.déconnexion'); mon.drone.disconnect(); return { ok: true }; });
on('POST', '/api/drone/command', 'operator', async ({ b, u }) => { audit(u.name, 'drone.commande', b.action); await mon.drone.manual(b.action, b); return mon.drone.state(); });
on('POST', '/api/drone/patrol', 'operator', ({ b, u }) => {
  const z = db.zones.find((x) => x.id === b.zoneId); need(z, 'Zone introuvable', 404); need(!mon.drone.mission, 'Une mission est déjà en cours'); const bad = mon.drone.preflight(); need(!bad.length, 'Décollage refusé : ' + bad.join(', '));
  const pts = z.polygon.map(([lat, lng]) => ({ lat, lng, alt: z.alt })); pts.forEach((x) => mon.drone.checkTarget(x)); audit(u.name, 'drone.patrouille', z.name); mon.drone.autopilot('Patrouille ' + z.name, pts, z.alt); return { ok: true };
});
on('POST', '/api/dispatches/:id/:verb', 'operator', ({ p, u }) => { need(['launch', 'dismiss'].includes(p.verb), 'Action inconnue'); return p.verb === 'launch' ? mon.launch(p.id, u.name) : mon.dismiss(p.id, u.name); });

on('GET', '/api/camera/:id', 'viewer', async ({ p, req, res }) => { const d = db.devices.find((x) => x.id === p.id); need(d, 'Caméra introuvable', 404); await camera(d, req, res); });
on('POST', '/api/devices/:id/test', 'operator', async ({ p }) => { const d = db.devices.find((x) => x.id === p.id); need(d, 'Caméra introuvable', 404); const x = new URL(d.url); return reach(x.hostname, Number(x.port) || { 'https:': 443, 'rtsp:': 554, 'rtsps:': 322 }[x.protocol] || 80); });

on('GET', '/api/people', 'admin', () => db.people.map(personView));
on('POST', '/api/people', 'admin', ({ b, u }) => { need(b.consent === true, 'Le consentement de la personne est obligatoire'); need(text(b.name), 'Nom requis'); need(text(b.purpose), 'Finalité requise'); const p = { id: id(), name: text(b.name), role: text(b.role), purpose: text(b.purpose, 300), consentAt: Date.now(), consentBy: u.name, expires: Date.now() + Math.max(1, Math.min(1825, Number(b.days) || 365)) * 86400e3, keys: [], files: [], last: null }; db.people.push(p); audit(u.name, 'biométrie.inscription', p.id); return personView(p); });
on('DELETE', '/api/people/:id', 'admin', ({ p, u }) => { db.people = db.people.filter((x) => x.id !== p.id); audit(u.name, 'biométrie.effacement', p.id); return { ok: true }; });
const person = (pid) => { const x = db.people.find((y) => y.id === pid); need(x, 'Personne introuvable', 404); return x; };
on('POST', '/api/people/:id/challenge', 'admin', ({ p, u }) => ({ challenge: challenge(u.id, person(p.id).id), keys: person(p.id).keys.map((k) => k.id) }));
on('POST', '/api/people/:id/key', 'admin', ({ p, b, u, req }) => { const x = person(p.id); checkClient(req, b, 'webauthn.create', u.id, x.id); const pub = Buffer.from(b.publicKey, 'base64url'); crypto.createPublicKey({ key: pub, format: 'der', type: 'spki' }); need([-7, -257].includes(b.alg), 'Algorithme non pris en charge'); x.keys.push({ id: text(b.id, 1000), pub: b.publicKey, at: Date.now() }); audit(u.name, 'biométrie.empreinte', x.id); return personView(x); });
on('POST', '/api/people/:id/verify', 'admin', ({ p, b, u, req }) => { const x = person(p.id), k = x.keys.find((y) => y.id === b.id); need(k, 'Empreinte inconnue'); const { raw, auth } = checkClient(req, b, 'webauthn.get', u.id, x.id); const ok = crypto.verify('sha256', Buffer.concat([auth, crypto.createHash('sha256').update(raw).digest()]), crypto.createPublicKey({ key: Buffer.from(k.pub, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(b.signature, 'base64url')); x.last = { ok, at: Date.now() }; audit(u.name, 'biométrie.vérification', `${x.id} ${ok ? 'réussie' : 'échouée'}`); return { ok }; });
on('POST', '/api/people/:id/files', 'admin', ({ p, b, u }) => { const x = person(p.id), data = String(b.data || ''); need(data && data.length < 4e6, 'Fichier de 3 Mo maximum'); need(x.files.length < 20, '20 fichiers maximum'); const f = { id: id(), name: text(b.name, 120), kind: text(b.kind, 60) || 'document', at: Date.now() }; fs.mkdirSync(path.join(DATA, 'vault'), { recursive: true }); f.data = seal(data); x.files.push(f); audit(u.name, 'biométrie.fichier', x.id); return personView(x); });
on('GET', '/api/people/:id/files/:fid', 'admin', ({ p, u, res }) => { const f = person(p.id).files.find((y) => y.id === p.fid); need(f, 'Fichier introuvable', 404); audit(u.name, 'biométrie.consultation', p.id); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'cache-control': 'no-store' }); res.end(Buffer.from(unseal(f.data), 'base64')); });

on('POST', '/api/users', 'admin', async ({ b, u }) => { need(RANK[b.role], 'Rôle inconnu'); const n = await makeUser(b, b.role); db.users.push(n); audit(u.name, 'compte.création', n.name); return { id: n.id }; });
on('DELETE', '/api/users/:id', 'admin', ({ p, u }) => { need(p.id !== u.id, 'Vous ne pouvez pas supprimer votre propre compte'); db.users = db.users.filter((x) => x.id !== p.id); audit(u.name, 'compte.suppression', p.id); return { ok: true }; });
on('POST', '/api/settings', 'admin', ({ b, u }) => { for (const [k, v] of Object.entries(b)) { if (k === 'home') db.settings.home = { name: text(v.name) || 'Base', ...coord(v) }; else if (typeof db.settings[k] === 'number' && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) db.settings[k] = Number(v); } db.settings.droneMaxAltM = Math.min(db.settings.droneMaxAltM, 500); db.settings.autoCountdownS = Math.max(10, db.settings.autoCountdownS); audit(u.name, 'réglages'); mon.pollWeather().catch(() => {}); return db.settings; });
on('POST', '/api/secrets/:name', 'admin', ({ p, b, u }) => { need(['anthropic', 'ais'].includes(p.name), 'Clé inconnue'); if (b.value) db.secrets[p.name] = seal(text(b.value, 500)); else delete db.secrets[p.name]; audit(u.name, 'clé.' + p.name); if (p.name === 'ais') mon.startAIS(); return { ok: true }; });
on('POST', '/api/tokens/:name', 'admin', ({ p, u }) => { need(['mcp', 'ingest'].includes(p.name), 'Jeton inconnu'); const t = 'mx_' + crypto.randomBytes(24).toString('base64url'); db.tokens[p.name] = sha(t); audit(u.name, 'jeton.' + p.name); return { token: t }; });
on('POST', '/api/research', 'operator', async ({ b, u }) => { need(text(b.question), 'Question requise'); audit(u.name, 'recherche.claude'); try { return await research(text(b.question, 20000), b.context === true); } catch (e) { throw new Err(502, e.message); } });
on('POST', '/api/mcp/:id/:verb', 'admin', async ({ p, b, u }) => { const s = db.mcpServers.find((x) => x.id === p.id); need(s, 'Serveur introuvable', 404); try { if (p.verb === 'tools') return await mcpClient(s, 'tools/list', {}); need(p.verb === 'call', 'Action inconnue'); audit(u.name, 'mcp.appel', `${s.name} ${b.tool}`); return await mcpClient(s, 'tools/call', { name: text(b.tool), arguments: b.args || {} }); } catch (e) { throw new Err(502, e.cause?.code || e.message); } });

for (const [name, c] of Object.entries(COLL)) {
  on('POST', '/api/' + name, c.role, ({ b, u }) => { need(db[name].length < 2000, 'Limite atteinte'); const o = { id: id(), at: Date.now(), by: u.name, ...c.make(b) }; db[name].push(o); audit(u.name, name + '.création', o.name || o.title); c.after?.(); return clean(o); });
  on('PUT', `/api/${name}/:id`, c.role, ({ p, b, u }) => { const o = db[name].find((x) => x.id === p.id); need(o, 'Élément introuvable', 404); Object.assign(o, c.make({ ...o, ...b }, o)); audit(u.name, name + '.modification', o.name || o.title); c.after?.(); return clean(o); });
  on('DELETE', `/api/${name}/:id`, c.role, ({ p, u }) => { db[name] = db[name].filter((x) => x.id !== p.id); audit(u.name, name + '.suppression', p.id); c.after?.(); return { ok: true }; });
}

function readBody(req, max = 5e6) { return new Promise((ok, ko) => { const a = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { ko(new Err(413, 'Contenu trop volumineux')); req.destroy(); } else a.push(c); }); req.on('end', () => { const s = Buffer.concat(a).toString('utf8'); if (!s) return ok({}); try { const v = JSON.parse(s); ok(v && typeof v === 'object' ? v : {}); } catch { ko(new Err(400, 'JSON invalide')); } }); req.on('error', ko); }); }
const json = (res, s, v) => { if (res.headersSent || res.writableEnded) return; res.writeHead(s, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(v)); };
const bearer = (req, name) => { const t = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1]; return !!t && !!db.tokens[name] && same(sha(t), db.tokens[name]); };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.tile.openstreetmap.org https://gibs.earthdata.nasa.gov https://tile.openstreetmap.org https://server.arcgisonline.com; media-src 'self' blob:; connect-src 'self' https://storage.googleapis.com https://tfhub.dev https://www.kaggle.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function serve(req, res, url) {
  let rel; try { rel = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'Adresse invalide' }); }
  const f = path.join(PUB, rel === '/' ? 'index.html' : rel); if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return json(res, 404, { error: 'Introuvable' });
  const size = fs.statSync(f).size, h = { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': rel.startsWith('/vendor/') || rel.startsWith('/media/') ? 'public, max-age=604800' : 'no-cache', 'accept-ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let a = 0, z = size - 1, s = 200;
  if (m && (m[1] || m[2])) { a = m[1] ? +m[1] : Math.max(0, size - +m[2]); z = m[1] && m[2] ? Math.min(+m[2], z) : z; if (a > z) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); } s = 206; h['content-range'] = `bytes ${a}-${z}/${size}`; }
  h['content-length'] = z - a + 1; res.writeHead(s, h); if (req.method === 'HEAD') return res.end(); fs.createReadStream(f, { start: a, end: z }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('content-security-policy', CSP); res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'strict-origin-when-cross-origin'); res.setHeader('permissions-policy', 'camera=(self), microphone=(self), geolocation=(self), publickey-credentials-get=(self), publickey-credentials-create=(self)');
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('strict-transport-security', 'max-age=31536000');
  try {
    if (LOCAL) need(/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || ''), 'Hôte refusé', 403);
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/mcp') { need(bearer(req, 'mcp'), 'Jeton MCP requis', 401); need(!req.headers.origin || new URL(req.headers.origin).host === req.headers.host, 'Origine refusée', 403); if (req.method !== 'POST') return json(res, 405, { error: 'POST attendu' }); const r = mcpServer(await readBody(req, 1e6)); if (!r) { res.writeHead(202); return res.end(); } return json(res, 200, r); }
    if (url.pathname === '/api/ingest' && req.method === 'POST') { need(bearer(req, 'ingest'), 'Jeton requis', 401); const b = await readBody(req, 1e6), list = (Array.isArray(b) ? b : [b]).slice(0, 500); let alerts = 0; for (const x of list) { const pos = x.lat != null ? coord(x) : {}; db.records.unshift({ id: id(), at: Date.now(), type: text(x.type, 60) || 'relevé', source: text(x.source, 80) || 'API', label: text(x.label, 200), value: text(x.value, 500), ...pos }); if (x.type === 'position' && x.lat != null) alerts += mon.observe({ ...pos, label: text(x.label, 80) || 'objet', ref: text(x.ref, 80), source: text(x.source, 80) || 'API' }).length; } db.records.length = Math.min(db.records.length, 5000); save(); mon.bus.emit('event', { type: 'refresh', data: 'records' }); return json(res, 200, { received: list.length, alerts }); }
    if (!url.pathname.startsWith('/api/')) { need(['GET', 'HEAD'].includes(req.method), 'Méthode refusée', 405); return serve(req, res, url); }
    for (const r of routes) {
      const m = r.method === req.method && r.re.exec(url.pathname); if (!m) continue;
      let b = {}; if (req.method !== 'GET') { need(!req.headers.origin || new URL(req.headers.origin).host === req.headers.host, 'Origine refusée', 403); need(req.method === 'DELETE' || /^application\/json/.test(req.headers['content-type'] || ''), 'JSON attendu', 415); b = await readBody(req); }
      const u = who(req); if (r.role) { need(u, 'Connexion requise', 401); need(RANK[u.role] >= RANK[r.role], 'Droits insuffisants', 403); }
      const out = await r.fn({ req, res, u, b, p: m.groups || {}, q: url.searchParams }); if (out !== undefined) json(res, 200, out); return;
    }
    json(res, 404, { error: 'Introuvable' });
  } catch (e) { if (!e.status && !/drone|Décollage|Altitude|Commande|Point|Coordonnées|vol|Demande|mission|Position/i.test(e.message)) console.error(e); json(res, e.status || 400, { error: e.message }); }
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Le port ${PORT} est déjà utilisé.` : e.message); process.exit(e.code === 'EADDRINUSE' ? 98 : 1); });
server.listen(PORT, HOST, () => { console.log(`Mutator X : http://${LOCAL ? 'localhost' : HOST}:${PORT}`); if (!db.users.length && !LOCAL && !process.env.MX_SETUP_CODE) console.log("Code d'installation : voir le fichier setup-code.txt du dossier de données"); mon.start(); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { flush(); process.exit(0); });
