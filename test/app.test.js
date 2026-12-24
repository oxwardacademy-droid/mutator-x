// Tests de bout en bout : vrai serveur, données temporaires, caméra locale factice, drone simulé en MAVLink/UDP.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-')), PORT = 4900 + Math.floor(Math.random() * 90), B = `http://localhost:${PORT}`;
let srv, cam, camUrl, hookHits = [], cookie = '';
const pw = crypto.randomBytes(12).toString('hex');
const call = async (p, body, method, extra = {}) => { const r = await fetch(B + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', cookie, ...extra }, body: body ? JSON.stringify(body) : undefined }); const c = r.headers.get('set-cookie'); if (c && !extra.keep) cookie = c.split(';')[0]; return { status: r.status, j: await r.json().catch(() => null) }; };
const until = async (f, s, what) => { for (let i = 0; i < s * 5; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } assert.fail('Délai dépassé : ' + what); };
const state = async () => (await call('/api/state')).j;

before(async () => {
  cam = http.createServer((q, r) => { if (q.url === '/hook') { let s = ''; q.on('data', (d) => s += d); q.on('end', () => { hookHits.push(JSON.parse(s)); r.end('{}'); }); return; } if (q.url === '/page') { r.setHeader('content-type', 'text/html'); return r.end('<script>1</script>'); } if (q.headers.authorization !== 'Basic ' + Buffer.from('cam:essai').toString('base64')) { r.writeHead(401); return r.end(); } r.setHeader('content-type', 'image/jpeg'); r.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9])); });
  await new Promise((ok) => cam.listen(0, '127.0.0.1', ok)); camUrl = `http://127.0.0.1:${cam.address().port}`;
  srv = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT, HOST: '127.0.0.1', MX_LOCAL: '', MX_DATA_DIR: dir, MX_OFFLINE: '1', MX_SETUP_CODE: 'code-de-test', MX_SIM_SPEED: '60' }, stdio: 'inherit' });
  await until(() => fetch(B + '/api/status').then(() => true, () => false), 10, 'démarrage');
});
after(() => { srv?.kill(); cam?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('installation protégée, connexion et rôles', async () => {
  assert.equal((await call('/api/state')).status, 401);
  assert.equal((await call('/api/setup', { name: 'admin', password: pw, code: 'faux' })).status, 403);
  assert.equal((await call('/api/setup', { name: 'admin', password: 'court', code: 'code-de-test' })).status, 400);
  assert.equal((await call('/api/setup', { name: 'admin', password: pw, code: 'code-de-test' })).status, 200);
  assert.equal((await call('/api/setup', { name: 'pirate', password: pw, code: 'code-de-test' })).status, 403);
  assert.equal((await call('/api/users', { name: 'lecteur', password: pw, role: 'viewer' })).status, 200);
  const admin = cookie; assert.equal((await call('/api/login', { name: 'lecteur', password: 'mauvais' }, 'POST', { keep: '1' })).status, 401);
  await call('/api/login', { name: 'lecteur', password: pw });
  assert.equal((await call('/api/drone/connect', { kind: 'sim' })).status, 403); assert.equal((await call('/api/people')).status, 403); assert.equal((await state()).users, undefined);
  cookie = admin; assert.equal((await state()).me.role, 'admin');
});
test('protections web : origine, chemins, en-têtes', async () => {
  assert.equal((await call('/api/settings', { gustKmh: 1 }, 'POST', { origin: 'https://exemple.test' })).status, 403);
  for (const p of ['/..%2fpackage.json', '/%2e%2e/data/db.json', '/..%5cserver%5cindex.js']) assert.notEqual((await fetch(B + p)).status, 200);
  const r = await fetch(B + '/'); assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(B + '/media/presentation.mp4', { headers: { range: 'bytes=0-9' } })).status, 206);
});
test('caméra IP : test, flux authentifié, secret masqué, contenu non vidéo refusé', async () => {
  const d = (await call('/api/devices', { name: 'Quai', kind: 'snapshot', url: camUrl + '/shot', user: 'cam', password: 'essai', lat: 0.4, lng: 9.4 })).j;
  assert.equal(d.login, true); assert.equal((await call(`/api/devices/${d.id}/test`, {})).j.ok, true);
  const r = await fetch(`${B}/api/camera/${d.id}`, { headers: { cookie } }); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.equal((await r.arrayBuffer()).byteLength, 4);
  assert.ok(!fs.readFileSync(path.join(dir, 'db.json'), 'utf8').includes('essai'));
  const bad = (await call('/api/devices', { name: 'Page', kind: 'mjpeg', url: camUrl + '/page' })).j; assert.equal((await call('/api/camera/' + bad.id)).status, 502);
  assert.equal((await call('/api/devices', { name: 'x', url: 'file:///c:/' })).status, 400);
});
test('MCP : serveur protégé et client interrogeant ce même serveur', async () => {
  assert.equal((await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  const { token } = (await call('/api/tokens/mcp', {})).j, s = (await call('/api/mcpServers', { name: 'Boucle', url: B + '/mcp', token })).j;
  const { tools } = (await call(`/api/mcp/${s.id}/tools`, {})).j; assert.ok(tools.some((t) => t.name === 'seismes')); assert.ok(!tools.some((t) => /takeoff|decoll|pilot/i.test(t.name)));
  const r = (await call(`/api/mcp/${s.id}/call`, { tool: 'ajouter_site', args: { nom: 'Moanda', ressource: 'manganèse', lat: -1.56, lng: 13.2 } })).j; assert.ok(!r.isError);
  assert.ok((await state()).sites.some((x) => x.name === 'Moanda'));
  assert.equal((await call(`/api/mcp/${s.id}/call`, { tool: 'ajouter_site', args: { nom: 'x' } })).j.isError, true);
});
test('biométrie : consentement, empreinte (signature réelle), fichier chiffré', async () => {
  assert.equal((await call('/api/people', { name: 'Essai', purpose: 'accès' })).status, 400);
  const p = (await call('/api/people', { name: 'Essai', purpose: 'accès', consent: true })).j, k = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const auth = (f = 5) => Buffer.concat([crypto.createHash('sha256').update('localhost').digest(), Buffer.from([f, 0, 0, 0, 1])]);
  const client = async (type) => Buffer.from(JSON.stringify({ type, origin: B, challenge: (await call(`/api/people/${p.id}/challenge`, {})).j.challenge }));
  const c = await client('webauthn.create'); assert.equal((await call(`/api/people/${p.id}/key`, { id: 'cle1', alg: -7, publicKey: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), clientData: c.toString('base64url'), authData: auth().toString('base64url') })).status, 200);
  const check = async (key, f) => { const d = await client('webauthn.get'), a = auth(f); return call(`/api/people/${p.id}/verify`, { id: 'cle1', clientData: d.toString('base64url'), authData: a.toString('base64url'), signature: crypto.sign('sha256', Buffer.concat([a, crypto.createHash('sha256').update(d).digest()]), key).toString('base64url') }); };
  assert.equal((await check(k.privateKey)).j.ok, true); assert.equal((await check(crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)).j.ok, false); assert.equal((await check(k.privateKey, 1)).status, 400);
  const f = (await call(`/api/people/${p.id}/files`, { name: 'releve.txt', kind: "relevé d'empreintes", data: Buffer.from('DONNEE-SENSIBLE').toString('base64') })).j.files[0];
  assert.equal(await (await fetch(`${B}/api/people/${p.id}/files/${f.id}`, { headers: { cookie } })).text(), 'DONNEE-SENSIBLE'); await new Promise((r) => setTimeout(r, 300)); assert.ok(!fs.readFileSync(path.join(dir, 'db.json'), 'utf8').includes(Buffer.from('DONNEE-SENSIBLE').toString('base64')));
  await call('/api/people/' + p.id, null, 'DELETE'); assert.equal((await call('/api/people')).j.length, 0);
});
test('drone : garde-fous, décollage automatique sur intrusion, retour à la base', async () => {
  await call('/api/hooks', { name: 'Poste', url: camUrl + '/hook' });
  const d = (await call('/api/drone/connect', { kind: 'sim' })).j; assert.equal(d.connected, true); await until(async () => (await state()).drone.home, 5, 'position de départ');
  assert.equal((await call('/api/drone/command', { action: 'takeoff', alt: 900 })).status, 400);
  const h = (await state()).settings.home, box = (la, lo, r) => [[la - r, lo - r], [la - r, lo + r], [la + r, lo + r], [la + r, lo - r]];
  await call('/api/settings', { autoCountdownS: 10 });
  await call('/api/zones', { name: 'Côte test', kind: 'côte', polygon: box(h.lat + 0.003, h.lng, 0.001), droneMode: 'auto', alt: 30, ignore: ['AMI'] });
  await call('/api/zones', { name: 'Trop loin', polygon: box(h.lat + 1, h.lng, 0.01), droneMode: 'auto' });
  const { token } = (await call('/api/tokens/ingest', {})).j, send = async (b) => (await call('/api/ingest', b, 'POST', { authorization: 'Bearer ' + token })).j;
  assert.equal((await send({ type: 'position', label: 'ami', ref: 'AMI', lat: h.lat + 0.003, lng: h.lng })).alerts, 0);
  assert.equal((await send({ type: 'position', label: 'dehors', ref: 'D', lat: h.lat, lng: h.lng })).alerts, 0);
  assert.equal((await send({ type: 'position', label: 'loin', ref: 'L', lat: h.lat + 1, lng: h.lng })).alerts, 1);
  assert.equal((await send({ type: 'position', label: 'pirogue', ref: 'P1', lat: h.lat + 0.003, lng: h.lng })).alerts, 1);
  assert.equal((await send({ type: 'position', label: 'pirogue', ref: 'P1', lat: h.lat + 0.003, lng: h.lng })).alerts, 0);
  let s = await state(); const far = s.dispatches.find((x) => x.zone === 'Trop loin'), near = s.dispatches.find((x) => x.zone === 'Côte test');
  assert.equal(far.auto, false); assert.match(far.blocked.join(), /portée/); assert.equal(near.auto, true); assert.equal(s.drone.armed, false, 'aucun décollage avant la fin du décompte');
  await until(async () => (await state()).drone.alt > 25, 25, 'décollage automatique'); await until(async () => (await state()).drone.lat > h.lat + 0.0028, 25, 'arrivée sur zone');
  await call('/api/drone/command', { action: 'rtl' }); s = await until(async () => { const x = await state(); return !x.drone.armed && x; }, 30, 'retour à la base'); assert.equal(s.drone.mission, null); assert.ok(Math.abs(s.drone.lat - h.lat) < 0.0001);
  assert.ok(hookHits.some((x) => /pirogue/.test(x.alert.title)));
  assert.equal((await call('/api/drone/disconnect', {})).status, 200);
});
