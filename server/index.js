// Mutator X — point d'entrée. © ON-PONY ManageCorp. Licence AGPL-3.0.
// Certains hébergeurs lancent plusieurs copies du programme. Les données vivent en mémoire : une seule copie
// (la principale) exécute l'application, les autres lui relaient les requêtes et la remplacent si elle s'arrête.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const LOCAL = process.env.MX_LOCAL === '1';
const PORT = Number(process.env.PORT) || 4848, HOST = LOCAL ? '127.0.0.1' : process.env.HOST || '0.0.0.0';
const DATA = path.resolve(process.env.MX_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
fs.mkdirSync(DATA, { recursive: true });
const WIN = process.platform === 'win32', LOCK = path.join(DATA, 'demarrage.lock');
const SOCK = WIN ? '\\\\.\\pipe\\mutator-x-' + crypto.createHash('sha256').update(DATA.toLowerCase()).digest('hex').slice(0, 24) : path.join(DATA, 'mutator-x.sock');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let app = null, electing = null;
const reach = () => new Promise((ok) => { const c = net.connect(SOCK); c.once('connect', () => { c.removeAllListeners('error'); ok(c); }); c.once('error', () => ok(null)); });

const server = http.createServer(route);

async function lead() {
  app = await import('./app.js');
  const inner = net.createServer((c) => server.emit('connection', c));
  if (!WIN) fs.rmSync(SOCK, { force: true });
  await new Promise((ok, ko) => { inner.once('error', ko); inner.listen(SOCK, ok); });
  if (!WIN) fs.chmodSync(SOCK, 0o600);
  app.start(); console.log('Copie principale active');
}
// Renvoie une connexion vers la copie principale, ou null si cette copie vient de le devenir.
async function elect() {
  for (let i = 0; i < 150; i++) {
    const c = await reach(); if (c) return c;
    try { fs.mkdirSync(LOCK); } catch {
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 15e3) fs.rmdirSync(LOCK); } catch {}
      await wait(100); continue;
    }
    try { const again = await reach(); if (again) return again; await lead(); return null; }
    finally { try { fs.rmdirSync(LOCK); } catch {} }
  }
  throw new Error('Aucune copie principale disponible');
}
async function route(req, res) {
  try {
    if (app) return await app.handler(req, res);
    let c = await reach();
    if (!c) { electing ??= elect().finally(() => { electing = null; }); const first = await electing; first?.destroy(); if (app) return await app.handler(req, res); c = await reach(); if (!c) throw new Error('Copie principale injoignable'); }
    relay(req, res, c);
  } catch (e) { console.error(e.message); if (!res.headersSent) res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'retry-after': '2' }); res.end('{"error":"Redémarrage en cours, réessayez"}'); }
}
function relay(req, res, c) {
  const p = http.request({ createConnection: () => c, method: req.method, path: req.url, headers: { ...req.headers, connection: 'close' } }, (r) => {
    const h = { ...r.headers }; delete h.connection; delete h['keep-alive']; delete h['transfer-encoding'];
    res.writeHead(r.statusCode, h); res.flushHeaders(); r.pipe(res); r.on('error', () => res.destroy());
  });
  p.on('error', () => { if (res.headersSent) res.destroy(); else { res.writeHead(503, { 'retry-after': '2' }); res.end(); } });
  res.on('close', () => p.destroy()); req.pipe(p);
}

server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Le port ${PORT} est déjà utilisé.` : e.message); process.exit(e.code === 'EADDRINUSE' ? 98 : 1); });
server.listen(PORT, HOST, () => {
  console.log(`Mutator X : http://${LOCAL ? 'localhost' : HOST}:${PORT}`);
  electing ??= elect().finally(() => { electing = null; }); electing.then((c) => c?.destroy(), (e) => console.error(e.message));
});
