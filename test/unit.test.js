// Tests unitaires : alertes sismiques et météo, géométrie des zones, codec MAVLink.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxu-')); process.env.MX_DATA_DIR = dir;
const { default: db, seal, unseal, flush } = await import('../server/store.js');
const m = await import('../server/monitor.js');
const { encode, pack, Parser } = await import('../server/mavlink.js');
after(() => { flush(); fs.rmSync(dir, { recursive: true, force: true }); });

const H = db.settings.home, q = (id, mag, lat, lng, x = {}) => ({ id, mag, lat, lng, depth: 10, place: 'Test', at: Date.now(), ...x });
test('séismes : proches, lointains, anciens et doublons', () => {
  m.assessQuakes([q('a', 6.2, H.lat + 1, H.lng), q('b', 4.5, H.lat + 60, H.lng), q('c', 7.1, H.lat + 60, H.lng), q('d', 6, H.lat, H.lng, { at: Date.now() - 9e7 })]); m.assessQuakes([q('a', 6.2, H.lat + 1, H.lng)]);
  assert.deepEqual(db.alerts.map((a) => [a.key, a.level]).sort(), [['eq-a', 'critique'], ['eq-c', 'attention']]);
});
test('météo : seuils', () => {
  const p = { id: 'home', ...H }; m.assessWeather(p, { gust: 20, rain: 1, temp: 30, wave: null }); assert.equal(db.alerts.filter((a) => a.kind === 'météo').length, 0);
  m.assessWeather(p, { gust: 110, rain: 25, temp: 30, wave: 3.5 }); assert.deepEqual(db.alerts.filter((a) => a.kind === 'météo').map((a) => a.level).sort(), ['alerte', 'alerte', 'critique']);
});
test('zones', () => { const z = [[0, 0], [0, 2], [2, 2], [2, 0]]; assert.ok(m.inside(z, 1, 1)); assert.ok(!m.inside(z, 3, 1)); });
test('chiffrement', () => { assert.deepEqual(unseal(seal({ a: 'é' })), { a: 'é' }); const s = Buffer.from(seal('x'), 'base64'); s[s.length - 1] ^= 1; assert.throws(() => unseal(s.toString('base64'))); });
test('MAVLink : trames fragmentées, bruit et trame corrompue', () => {
  const got = [], p = new Parser((x) => got.push(x)), f = encode(33, pack.position({ lat: -1.2345678, lng: 9.5, alt: 42.5, hdg: 270 })), bad = Buffer.from(f); bad[14] ^= 1;
  for (const b of Buffer.concat([Buffer.from([1, 2, 0xfd]), bad, f, encode(0, pack.heartbeat({ mode: 4, autopilot: 3, base: 217 }))])) p.push(Buffer.from([b]));
  p.push(Buffer.alloc(300)); assert.deepEqual(got.map((x) => x.id), [33, 0]); assert.equal(got[0].lat, -1.2345678); assert.equal(got[0].alt, 42.5); assert.equal(got[1].armed, true);
});
