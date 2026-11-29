// Мінімальний читач MVT (protobuf): шари → об'єкти з властивостями й лініями в градусах
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
function rd(buf) { let p = 0; const u = () => { let r = 0n, s = 0n, b; do { b = buf[p++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return r; };
  return { get p() { return p; }, set p(v) { p = v; }, end: () => p >= buf.length, varint: () => Number(u()), big: u,
    bytes() { const n = Number(u()), b = buf.subarray(p, p + n); p += n; return b; },
    skip(wt) { if (wt === 0) u(); else if (wt === 2) { const n = Number(u()); p += n; } else if (wt === 5) p += 4; else if (wt === 1) p += 8; else throw new Error('wt ' + wt); } }; }
const zz = n => (n >> 1) ^ -(n & 1);
function value(b) { const r = rd(b); let v = null; while (!r.end()) { const k = r.varint(), f = k >> 3, wt = k & 7;
  if (f === 1) v = Buffer.from(r.bytes()).toString('utf8'); else if (f === 2) { v = Buffer.from(b.buffer, b.byteOffset + r.p, 4).readFloatLE(0); r.p += 4; } else if (f === 3) { v = Buffer.from(b.buffer, b.byteOffset + r.p, 8).readDoubleLE(0); r.p += 8; }
  else if (f === 4 || f === 5) v = r.varint(); else if (f === 6) v = zz(r.varint()); else if (f === 7) v = !!r.varint(); else r.skip(wt); } return v; }
export function readTile(file) {
  let buf = readFileSync(file); if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  const [, z, x, y] = file.match(/(\d+)_(\d+)_(\d+)\.mvt$/).map(Number), n = 2 ** z, out = {};
  const r = rd(buf);
  while (!r.end()) { const k = r.varint(); if ((k >> 3) !== 3) { r.skip(k & 7); continue; }
    const lb = r.bytes(), lr = rd(lb); let name = '', ext = 4096; const keys = [], vals = [], feats = [];
    while (!lr.end()) { const kk = lr.varint(), f = kk >> 3, wt = kk & 7;
      if (f === 1) name = Buffer.from(lr.bytes()).toString('utf8'); else if (f === 2) feats.push(lr.bytes()); else if (f === 3) keys.push(Buffer.from(lr.bytes()).toString('utf8')); else if (f === 4) vals.push(value(lr.bytes())); else if (f === 5) ext = lr.varint(); else lr.skip(wt); }
    const toLL = (px, py) => { const lon = (x + px / ext) / n * 360 - 180, yy = (y + py / ext) / n, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * yy))) * 180 / Math.PI; return [lat, lon]; };
    out[name] = feats.map(fb => { const fr = rd(fb); let type = 0, tags = [], geom = [];
      while (!fr.end()) { const kk = fr.varint(), f = kk >> 3, wt = kk & 7;
        if (f === 2) { const b = fr.bytes(), q = rd(b); while (!q.end()) tags.push(q.varint()); } else if (f === 3) type = fr.varint(); else if (f === 4) { const b = fr.bytes(), q = rd(b); while (!q.end()) geom.push(q.varint()); } else fr.skip(wt); }
      const props = {}; for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = vals[tags[i + 1]];
      const lines = []; let cx = 0, cy = 0, cur = null, i = 0;
      while (i < geom.length) { const cmd = geom[i] & 7, cnt = geom[i] >> 3; i++;
        if (cmd === 1) for (let c = 0; c < cnt; c++) { cx += zz(geom[i++]); cy += zz(geom[i++]); cur = [toLL(cx, cy)]; lines.push(cur); }
        else if (cmd === 2) for (let c = 0; c < cnt; c++) { cx += zz(geom[i++]); cy += zz(geom[i++]); cur.push(toLL(cx, cy)); }
        else if (cmd === 7) { if (cur && cur.length) cur.push(cur[0]); } }
      return { type, props, lines }; });
  }
  return out;
}
export function allRoads(dir) { const out = []; for (const f of readdirSync(dir)) if (f.endsWith('.mvt')) { const t = readTile(dir + '/' + f); for (const ft of (t.roads || [])) if (ft.type === 2) for (const l of ft.lines) if (l.length > 1) out.push({ ...ft.props, c: l }); } return out; }
