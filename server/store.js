// Stockage JSON local (écriture atomique) et chiffrement AES-256-GCM des secrets.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.MX_DATA_DIR || path.join(ROOT, 'data'));
fs.mkdirSync(DATA, { recursive: true });

const keyFile = path.join(DATA, 'secret.key');
if (!process.env.MX_SECRET && !fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const KEY = crypto.createHash('sha256').update(process.env.MX_SECRET || fs.readFileSync(keyFile, 'utf8').trim()).digest();

export function seal(value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(text) {
  if (!text) return null;
  const b = Buffer.from(text, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

const DEFAULTS = {
  users: [], sessions: {}, alerts: [], zones: [], sites: [], devices: [], people: [], reports: [],
  mcpServers: [], hooks: [], records: [], dispatches: [], audit: [], secrets: {}, tokens: {},
  settings: {
    home: { name: 'Libreville', lat: 0.4162, lng: 9.4673 },
    quakeRadiusKm: 800, quakeMin: 4, quakeGlobalMin: 6.5,
    gustKmh: 70, rainMmH: 20, waveM: 3, heatC: 42,
    droneMaxRangeM: 2000, droneMaxAltM: 120, droneMinBattery: 40, droneMaxWindKmh: 35, autoCountdownS: 20,
  },
};

const file = path.join(DATA, 'db.json');
let db = structuredClone(DEFAULTS);
if (fs.existsSync(file)) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  db = { ...db, ...saved, settings: { ...DEFAULTS.settings, ...saved.settings } };
}
export default db;

let timer = null;
export function flush() {
  clearTimeout(timer); timer = null;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function save() { if (!timer) timer = setTimeout(flush, 150); }

export const id = () => crypto.randomBytes(9).toString('base64url');
export function audit(user, action, detail = '') {
  db.audit.unshift({ at: Date.now(), user: user || 'système', action, detail: String(detail).slice(0, 300) });
  db.audit.length = Math.min(db.audit.length, 1000);
  save();
}
