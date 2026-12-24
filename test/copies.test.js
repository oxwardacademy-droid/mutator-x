// Plusieurs copies lancées sur les mêmes données : une seule principale, relais, reprise après arrêt.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxc-')), base = 5100 + Math.floor(Math.random() * 300) * 3;
const run = (n) => { const p = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: base + n, HOST: '127.0.0.1', MX_LOCAL: '', MX_DATA_DIR: dir, MX_OFFLINE: '1', MX_SETUP_CODE: 'code-de-test' } }); p.log = ''; p.stdout.on('data', (d) => p.log += d); p.stderr.on('data', (d) => p.log += d); return p; };
const copies = [0, 1, 2].map(run), url = (n, p) => `http://127.0.0.1:${base + n}${p}`;
const status = async (n) => { for (let i = 0; i < 60; i++) { try { const r = await fetch(url(n, '/api/status')); if (r.ok) return await r.json(); } catch {} await new Promise((r) => setTimeout(r, 150)); } assert.fail('copie muette ' + n); };
after(async () => { for (const c of copies) c.kill(); await new Promise((r) => setTimeout(r, 500)); fs.rmSync(dir, { recursive: true, force: true }); });

test('copies multiples : une principale, données communes, reprise', async () => {
  let s = await Promise.all([0, 1, 2].map(status)); assert.equal(new Set(s.map((x) => x.instance)).size, 1, 'une seule copie principale');
  const mains = copies.filter((c) => c.log.includes('Copie principale')); assert.equal(mains.length, 1);
  const pw = 'motdepasse-essai-1', json = { 'content-type': 'application/json' };
  const made = await fetch(url(0, '/api/setup'), { method: 'POST', headers: json, body: JSON.stringify({ name: 'admin', password: pw, code: 'code-de-test' }) }); assert.equal(made.status, 200);
  const cookie = made.headers.get('set-cookie').split(';')[0];
  for (const n of [0, 1, 2]) assert.equal((await fetch(url(n, '/api/state'), { headers: { cookie } })).status, 200, 'session valable partout');
  const ctl = new AbortController(), live = await fetch(url(copies.indexOf(mains[0]) === 2 ? 1 : 2, '/api/stream'), { headers: { cookie }, signal: ctl.signal }).catch(() => null); if (live) assert.ok([200, 404].includes(live.status)); ctl.abort();
  assert.equal((await (await fetch(url(1, '/vendor/tf.min.js'))).arrayBuffer()).byteLength, fs.statSync(path.join(root, 'public/vendor/tf.min.js')).size, 'fichier relayé intact');
  await new Promise((r) => setTimeout(r, 400)); mains[0].kill('SIGKILL'); await new Promise((r) => mains[0].once('exit', r));
  const left = [0, 1, 2].filter((n) => copies[n] !== mains[0]); s = await Promise.all(left.map(status));
  assert.equal(new Set(s.map((x) => x.instance)).size, 1, 'une seule remplaçante'); assert.equal(s[0].setup, false, 'compte conservé');
  for (const n of left) assert.equal((await fetch(url(n, '/api/state'), { headers: { cookie } })).status, 200, 'session conservée');
});
