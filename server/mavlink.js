// Codec MAVLink v1/v2 minimal (sans dépendance) : uniquement les messages utilisés par Mutator X.
const EXTRA = { 0: 50, 1: 124, 24: 24, 30: 39, 33: 104, 66: 148, 76: 152, 77: 143, 86: 5 };
const LEN = { 0: 9, 1: 31, 24: 30, 30: 28, 33: 28, 66: 6, 76: 33, 77: 3, 86: 53 };

function crc(buf, extra) {
  let c = 0xffff;
  const step = (b) => { let t = b ^ (c & 0xff); t = (t ^ (t << 4)) & 0xff; c = ((c >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff; };
  for (const b of buf) step(b);
  step(extra);
  return c;
}

export function encode(msgid, payload, { seq = 0, sys = 255, comp = 190 } = {}) {
  let n = payload.length;
  while (n > 1 && payload[n - 1] === 0) n--; // troncature MAVLink 2
  const f = Buffer.alloc(12 + n);
  f.set([0xfd, n, 0, 0, seq & 255, sys, comp, msgid & 255, (msgid >> 8) & 255, (msgid >> 16) & 255]);
  payload.copy(f, 10, 0, n);
  f.writeUInt16LE(crc(f.subarray(1, 10 + n), EXTRA[msgid]), 10 + n);
  return f;
}

export class Parser {
  constructor(onMessage) { this.buf = Buffer.alloc(0); this.on = onMessage; }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const b = this.buf, v2 = b[0] === 0xfd;
      // Indicateurs d'incompatibilité inconnus : la norme impose d'écarter la trame (souvent un octet parasite).
      if ((!v2 && b[0] !== 0xfe) || (v2 && b[2] > 1)) { this.buf = b.subarray(1); continue; }
      const head = v2 ? 10 : 6, signed = v2 && (b[2] & 1) ? 13 : 0, total = head + b[1] + 2 + signed;
      if (b.length < total) return;
      const msgid = v2 ? b.readUIntLE(7, 3) : b[5], end = head + b[1];
      if (EXTRA[msgid] !== undefined) {
        if (crc(b.subarray(1, end), EXTRA[msgid]) !== b.readUInt16LE(end)) { this.buf = b.subarray(1); continue; }
        const p = Buffer.alloc(Math.max(LEN[msgid], b[1]));
        b.copy(p, 0, head, end);
        this.on(decode(msgid, p, v2 ? b[5] : b[3], v2 ? b[6] : b[4]));
      }
      this.buf = b.subarray(total);
    }
  }
}

function decode(id, p, sys, comp) {
  const m = { id, sys, comp };
  if (id === 0) Object.assign(m, { mode: p.readUInt32LE(0), type: p[4], autopilot: p[5], base: p[6], armed: !!(p[6] & 128), status: p[7] });
  if (id === 1) Object.assign(m, { voltage: p.readUInt16LE(14) / 1000, battery: p.readInt8(30) });
  if (id === 24) Object.assign(m, { fix: p[28], sats: p[29] });
  if (id === 30) Object.assign(m, { roll: p.readFloatLE(4), pitch: p.readFloatLE(8), yaw: p.readFloatLE(12) });
  if (id === 33) Object.assign(m, { lat: p.readInt32LE(4) / 1e7, lng: p.readInt32LE(8) / 1e7, alt: p.readInt32LE(16) / 1000, vx: p.readInt16LE(20) / 100, vy: p.readInt16LE(22) / 100, vz: p.readInt16LE(24) / 100, hdg: p.readUInt16LE(26) / 100 });
  if (id === 76) Object.assign(m, { params: [0, 1, 2, 3, 4, 5, 6].map((i) => p.readFloatLE(i * 4)), command: p.readUInt16LE(28), tsys: p[30] });
  if (id === 77) Object.assign(m, { command: p.readUInt16LE(0), result: p[2] });
  if (id === 86) Object.assign(m, { lat: p.readInt32LE(4) / 1e7, lng: p.readInt32LE(8) / 1e7, alt: p.readFloatLE(12), mask: p.readUInt16LE(48), frame: p[52] });
  return m;
}

export const pack = {
  heartbeat({ mode = 0, type = 6, autopilot = 8, base = 0, status = 4 } = {}) {
    const p = Buffer.alloc(9); p.writeUInt32LE(mode, 0); p.set([type, autopilot, base, status, 3], 4); return p;
  },
  sysStatus({ voltage, battery }) {
    const p = Buffer.alloc(31); p.writeUInt16LE(Math.round(voltage * 1000), 14); p.writeInt16LE(-1, 16); p.writeInt8(Math.round(battery), 30); return p;
  },
  gps({ lat, lng, fix, sats }) {
    const p = Buffer.alloc(30); p.writeInt32LE(Math.round(lat * 1e7), 8); p.writeInt32LE(Math.round(lng * 1e7), 12); p[28] = fix; p[29] = sats; return p;
  },
  attitude({ roll = 0, pitch = 0, yaw = 0 }) {
    const p = Buffer.alloc(28); p.writeFloatLE(roll, 4); p.writeFloatLE(pitch, 8); p.writeFloatLE(yaw, 12); return p;
  },
  position({ lat, lng, alt, vx = 0, vy = 0, vz = 0, hdg = 0 }) {
    const p = Buffer.alloc(28); p.writeInt32LE(Math.round(lat * 1e7), 4); p.writeInt32LE(Math.round(lng * 1e7), 8);
    p.writeInt32LE(Math.round(alt * 1000), 12); p.writeInt32LE(Math.round(alt * 1000), 16);
    p.writeInt16LE(Math.round(vx * 100), 20); p.writeInt16LE(Math.round(vy * 100), 22); p.writeInt16LE(Math.round(vz * 100), 24);
    p.writeUInt16LE(Math.round(((hdg % 360) + 360) % 360 * 100), 26); return p;
  },
  requestStreams(tsys, tcomp, rate = 4) { const p = Buffer.alloc(6); p.writeUInt16LE(rate, 0); p.set([tsys, tcomp, 0, 1], 2); return p; },
  command(tsys, tcomp, command, params = []) {
    const p = Buffer.alloc(33); for (let i = 0; i < 7; i++) p.writeFloatLE(params[i] || 0, i * 4);
    p.writeUInt16LE(command, 28); p.set([tsys, tcomp, 0], 30); return p;
  },
  ack(command, result) { const p = Buffer.alloc(3); p.writeUInt16LE(command, 0); p[2] = result; return p; },
  goto(tsys, tcomp, lat, lng, alt) {
    const p = Buffer.alloc(53); p.writeInt32LE(Math.round(lat * 1e7), 4); p.writeInt32LE(Math.round(lng * 1e7), 8); p.writeFloatLE(alt, 12);
    p.writeUInt16LE(0x0df8, 48); p.set([tsys, tcomp, 6], 50); return p; // position seule, altitude relative
  },
};
