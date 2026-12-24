// Surveillance : séismes, météo, mer, catastrophes, satellites, navires (AIS), intrusions et envoi du drone.
import { EventEmitter } from 'node:events';
import db, { save, id, audit, unseal } from './store.js';
import { Drone, distance } from './drone.js';

export const bus = new EventEmitter(); bus.setMaxListeners(200);
export const drone = new Drone();
export const live = { quakes: [], hazards: [], weather: {}, tle: [], vessels: {}, sources: {} };
const emit = (type, data) => bus.emit('event', { type, data });

async function get(name, url, as = 'json') {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'MutatorX/2.0' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const v = await r[as](); live.sources[name] = { ok: true, at: Date.now() }; return v;
  } catch (e) { live.sources[name] = { ok: false, at: Date.now(), error: e.message }; return null; }
}

const LEVELS = ['info', 'attention', 'alerte', 'critique'];
export function raise({ key, kind, level = 'attention', title, detail = '', lat, lng, source = 'système' }) {
  if (key && db.alerts.some((a) => a.key === key)) return null;
  const a = { id: id(), key, kind, level: LEVELS.includes(level) ? level : 'attention', title: String(title).slice(0, 200), detail: String(detail).slice(0, 1000), lat, lng, source, at: Date.now(), ack: null };
  db.alerts.unshift(a); db.alerts.length = Math.min(db.alerts.length, 500); save();
  emit('alert', a);
  for (const h of db.hooks.filter((x) => x.enabled)) {
    fetch(h.url, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/json', ...(h.secret ? { authorization: 'Bearer ' + unseal(h.secret) } : {}) }, body: JSON.stringify({ source: 'mutator-x', alert: a }) })
      .then((r) => { h.last = { ok: r.ok, at: Date.now() }; save(); }, (e) => { h.last = { ok: false, at: Date.now(), error: e.message }; save(); });
  }
  return a;
}

const places = () => [{ id: 'home', ...db.settings.home }, ...db.zones.map((z) => ({ id: z.id, name: z.name, ...center(z.polygon) }))];
export function center(poly) { return { lat: poly.reduce((s, p) => s + p[0], 0) / poly.length, lng: poly.reduce((s, p) => s + p[1], 0) / poly.length }; }
export function inside(poly, lat, lng) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function assessQuakes(list) {
  const s = db.settings;
  for (const q of list) {
    if (Date.now() - q.at > 24 * 3600e3) continue;
    const near = places().map((p) => ({ p, km: distance(p, q) / 1000 })).sort((a, b) => a.km - b.km)[0];
    const local = near.km <= s.quakeRadiusKm && q.mag >= s.quakeMin;
    if (local || q.mag >= s.quakeGlobalMin) raise({ key: 'eq-' + q.id, kind: 'séisme', level: local && q.mag >= 6 ? 'critique' : local ? 'alerte' : 'attention', title: `Séisme M ${q.mag.toFixed(1)} · ${q.place}`, detail: `${Math.round(near.km)} km de ${near.p.name}, profondeur ${Math.round(q.depth)} km${q.tsunami ? '. Bulletin tsunami possible : consulter les autorités.' : ''}`, lat: q.lat, lng: q.lng, source: 'USGS' });
  }
}
export function assessWeather(p, w) {
  const s = db.settings, day = new Date().toISOString().slice(0, 10);
  const test = (k, v, max, label, unit) => { if (v >= max) raise({ key: `wx-${k}-${p.id}-${day}`, kind: 'météo', level: v >= max * 1.4 ? 'critique' : 'alerte', title: `${label} : ${v.toFixed(1)} ${unit} · ${p.name}`, detail: `Maximum prévu dans les 24 heures, seuil réglé à ${max} ${unit}.`, lat: p.lat, lng: p.lng, source: 'Open-Meteo' }); };
  test('gust', w.gust, s.gustKmh, 'Rafales', 'km/h'); test('rain', w.rain, s.rainMmH, 'Fortes pluies', 'mm/h'); test('heat', w.temp, s.heatC, 'Forte chaleur', '°C');
  if (w.wave != null) test('wave', w.wave, s.waveM, 'Mer forte', 'm');
}

export async function pollQuakes() {
  const j = await get('Séismes USGS', 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson'); if (!j) return;
  live.quakes = j.features.filter((f) => f.properties.mag != null).map((f) => ({ id: f.id, mag: f.properties.mag, place: f.properties.place || 'Lieu inconnu', at: f.properties.time, tsunami: !!f.properties.tsunami, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], depth: f.geometry.coordinates[2] || 0 }));
  assessQuakes(live.quakes); emit('refresh', 'quakes');
}
export async function pollHazards() {
  const j = await get('Catastrophes GDACS', 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP'); if (!j) return;
  const names = { EQ: 'Séisme', TC: 'Cyclone', FL: 'Inondation', VO: 'Volcan', DR: 'Sécheresse', WF: 'Feu de forêt', TS: 'Tsunami' };
  live.hazards = j.features.filter((f) => f.geometry?.type === 'Point').map((f) => ({ id: f.properties.eventtype + f.properties.eventid, type: names[f.properties.eventtype] || f.properties.eventtype, name: f.properties.name, level: f.properties.alertlevel, country: f.properties.country, at: f.properties.fromdate, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
  for (const h of live.hazards.filter((x) => x.level !== 'Green' && x.type !== 'Séisme')) {
    const near = places().map((p) => ({ p, km: distance(p, h) / 1000 })).sort((a, b) => a.km - b.km)[0];
    if (near.km < 1000) raise({ key: `gd-${h.id}-${h.level}`, kind: 'catastrophe', level: h.level === 'Red' ? 'critique' : 'alerte', title: `${h.type} · ${h.name}`, detail: `${Math.round(near.km)} km de ${near.p.name}`, lat: h.lat, lng: h.lng, source: 'GDACS' });
  }
  emit('refresh', 'hazards');
}
export async function pollWeather() {
  await Promise.all(places().slice(0, 12).map(async (p) => {
    const q = `latitude=${p.lat}&longitude=${p.lng}&timezone=UTC`;
    const [f, m] = await Promise.all([
      get('Météo Open-Meteo', `https://api.open-meteo.com/v1/forecast?${q}&current=temperature_2m,wind_speed_10m,wind_gusts_10m,precipitation,weather_code&hourly=temperature_2m,wind_gusts_10m,precipitation&forecast_hours=24`),
      get('Mer Open-Meteo', `https://marine-api.open-meteo.com/v1/marine?${q}&hourly=wave_height&forecast_hours=24`),
    ]);
    if (!f?.hourly) return;
    const max = (a) => Math.max(...(a || []).filter((v) => v != null)), wave = max(m?.hourly?.wave_height);
    const w = { name: p.name, lat: p.lat, lng: p.lng, now: f.current, hours: f.hourly, gust: max(f.hourly.wind_gusts_10m), rain: max(f.hourly.precipitation), temp: max(f.hourly.temperature_2m), wave: Number.isFinite(wave) ? wave : null };
    live.weather[p.id] = w; assessWeather(p, w);
  }));
  const ids = places().map((p) => p.id); for (const k of Object.keys(live.weather)) if (!ids.includes(k)) delete live.weather[k];
  emit('refresh', 'weather');
}
export async function pollSatellites() {
  const all = await Promise.all([['resource', 'Observation'], ['weather', 'Météo'], ['stations', 'Stations']].map(async ([g, label]) => {
    const t = await get('Satellites CelesTrak', `https://celestrak.org/NORAD/elements/gp.php?GROUP=${g}&FORMAT=tle`, 'text'); if (!t) return [];
    const l = t.split(/\r?\n/), out = [];
    for (let i = 0; i + 2 < l.length; i += 3) if (l[i + 1].startsWith('1 ')) out.push({ name: l[i].trim(), group: label, l1: l[i + 1], l2: l[i + 2] });
    return out;
  }));
  if (all.flat().length) live.tle = all.flat();
}
drone.wind = () => live.weather.home?.now?.wind_gusts_10m ?? 0;

// ---- Intrusions : une position (navire, capteur, détection caméra) entre dans une zone surveillée ----
const lastHit = new Map();
export function observe({ lat, lng, label = 'objet', ref = '', source = 'capteur' }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('Position invalide');
  const hits = [];
  for (const z of db.zones.filter((x) => x.active && inside(x.polygon, lat, lng))) {
    if (z.ignore?.some((w) => w && (ref === w || label === w))) continue;
    const k = `${z.id}|${ref || label}`; if (Date.now() - (lastHit.get(k) || 0) < 15 * 60e3) continue;
    lastHit.set(k, Date.now());
    const a = raise({ kind: 'intrusion', level: 'alerte', title: `Présence dans « ${z.name} » : ${label}`, detail: `${ref ? 'Référence ' + ref + '. ' : ''}Signalé par ${source}. À vérifier par un opérateur.`, lat, lng, source });
    hits.push(a); if (z.droneMode !== 'off') propose(z, a);
  }
  return hits;
}

const timers = new Map();
function propose(zone, alert) {
  if (db.dispatches.some((d) => d.status === 'en attente' && d.zoneId === zone.id)) return;
  const target = { lat: alert.lat, lng: alert.lng }, blocked = drone.preflight(target), auto = zone.droneMode === 'auto' && !blocked.length;
  const d = { id: id(), zoneId: zone.id, zone: zone.name, alertId: alert.id, ...target, alt: zone.alt || 40, status: 'en attente', at: Date.now(), auto, launchAt: auto ? Date.now() + db.settings.autoCountdownS * 1000 : null, blocked };
  db.dispatches.unshift(d); db.dispatches.length = Math.min(db.dispatches.length, 100); save(); emit('dispatch', d);
  if (auto) timers.set(d.id, setTimeout(() => launch(d.id, 'pilotage automatique'), db.settings.autoCountdownS * 1000));
}
export function launch(did, by) {
  const d = db.dispatches.find((x) => x.id === did); if (!d || d.status !== 'en attente') throw new Error('Demande introuvable ou déjà traitée');
  clearTimeout(timers.get(did)); timers.delete(did);
  d.blocked = drone.preflight(d); if (drone.mission) d.blocked.push('une mission est déjà en cours');
  if (d.blocked.length) { d.auto = false; d.launchAt = null; save(); emit('dispatch', d); if (by !== 'pilotage automatique') throw new Error('Décollage refusé : ' + d.blocked.join(', ')); return d; }
  d.status = 'lancée'; d.by = by; save(); audit(by, 'drone.envoi', d.zone); emit('dispatch', d);
  drone.autopilot(`Vérification ${d.zone}`, [d], d.alt, 30).catch((e) => { d.status = 'échouée'; d.blocked = [e.message]; save(); emit('dispatch', d); });
  return d;
}
export function dismiss(did, by) {
  const d = db.dispatches.find((x) => x.id === did); if (!d || d.status !== 'en attente') throw new Error('Demande introuvable ou déjà traitée');
  clearTimeout(timers.get(did)); timers.delete(did); d.status = 'annulée'; d.by = by; save(); emit('dispatch', d); return d;
}
drone.on('telemetry', (t) => emit('drone', t));
drone.on('mission', (m) => { audit('drone', 'mission ' + m.status, `${m.name} ${m.reason || ''}`); emit('mission', m); });
drone.on('lost', () => raise({ kind: 'drone', level: 'critique', title: 'Liaison drone perdue', detail: 'Aucune télémétrie depuis 5 secondes. Reprenez la main avec la radiocommande.', lat: drone.t.lat, lng: drone.t.lng, source: 'drone' }));

// ---- Navires AIS en direct (clé gratuite aisstream.io) ----
let ws = null, wsRetry = null;
export function startAIS() {
  clearTimeout(wsRetry); try { ws?.close(); } catch {} ws = null;
  const key = db.secrets.ais && unseal(db.secrets.ais), zones = db.zones.filter((z) => z.active);
  if (!key || !zones.length || typeof WebSocket === 'undefined') { live.sources['Navires AIS'] = { ok: false, at: Date.now(), error: !key ? 'clé aisstream.io absente' : 'aucune zone active' }; return; }
  const s = ws = new WebSocket('wss://stream.aisstream.io/v0/stream');
  s.onopen = () => { live.sources['Navires AIS'] = { ok: true, at: Date.now() }; s.send(JSON.stringify({ APIKey: key, BoundingBoxes: zones.map((z) => { const a = z.polygon.map((p) => p[0]), o = z.polygon.map((p) => p[1]); return [[Math.min(...a) - 0.3, Math.min(...o) - 0.3], [Math.max(...a) + 0.3, Math.max(...o) + 0.3]]; }), FilterMessageTypes: ['PositionReport'] })); };
  s.onmessage = async (e) => {
    try {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : await e.data.text()), d = m.MetaData; if (!d) return;
      const v = { mmsi: String(d.MMSI), name: (d.ShipName || '').trim() || 'Navire ' + d.MMSI, lat: d.latitude, lng: d.longitude, at: Date.now() };
      live.vessels[v.mmsi] = v; live.sources['Navires AIS'] = { ok: true, at: Date.now() }; observe({ lat: v.lat, lng: v.lng, label: v.name, ref: v.mmsi, source: 'AIS' });
    } catch {}
  };
  s.onclose = () => { if (ws === s) { live.sources['Navires AIS'] = { ok: false, at: Date.now(), error: 'connexion fermée' }; wsRetry = setTimeout(startAIS, 60000); } };
  s.onerror = () => {};
}

export function risk() {
  const recent = db.alerts.filter((a) => !a.ack && Date.now() - a.at < 48 * 3600e3), w = { info: 1, attention: 5, alerte: 15, critique: 35 };
  const score = Math.min(100, recent.reduce((s, a) => s + w[a.level], 0));
  return { score, level: score < 15 ? 'Faible' : score < 40 ? 'Modéré' : score < 70 ? 'Élevé' : 'Critique', open: recent.length };
}

export function start() {
  // Les décomptes ne survivent pas à un redémarrage : jamais de décollage différé inattendu.
  for (const d of db.dispatches) if (d.status === 'en attente') { d.status = 'expirée'; d.launchAt = null; }
  const every = (f, min) => { f().catch(() => {}); setInterval(() => f().catch(() => {}), min * 60e3).unref(); };
  if (!process.env.MX_OFFLINE) { every(pollQuakes, 2); every(pollHazards, 10); every(pollWeather, 15); every(pollSatellites, 360); startAIS(); }
  setInterval(() => {
    for (const [k, v] of Object.entries(live.vessels)) if (Date.now() - v.at > 30 * 60e3) delete live.vessels[k];
    const n = db.people.length; db.people = db.people.filter((p) => p.expires > Date.now()); if (db.people.length !== n) { audit('système', 'biométrie.expiration', `${n - db.people.length} fiche(s) effacée(s)`); }
  }, 60e3).unref();
}
