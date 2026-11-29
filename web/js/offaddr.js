// (1.1.40) Номер будинку без мережі — «закривна задача» до пачок v2.
// У пачці номерів (tools/build_addr.py) є лише точка й номер, без назви вулиці: у «вулиці Олександра Довженка» у Львові три «6»
// за 53–65 м — не розрізнити. Але назви вулиць є в самій офлайн-карті (шар roads квадратів масштабу 14). Тож без мережі:
//   1) шукаємо вулицю з такою назвою в квадратах офлайн-карти навколо якоря (спіраллю, до ~7 км);
//   2) номери з пачок (або із запасу квадратів OpenFreeMap) — ті, що стоять біля лінії цієї вулиці (до 90 м);
//   3) показуємо вулицю й кандидатів-будинки, найближчі до лінії — першими.
// Справжнє рішення — пачки v2 зі словником вулиць (див. docs/history/1.1.41.md): тоді номер знатиме свою вулицю.
import { normName } from './route.js';
import { pmTileData } from './offline.js';
import { tileLoad } from './addr.js';

const Z = 14, N = 2 ** Z, D2R = Math.PI / 180;
export const ready = () => !!(pmTileData.ready && pmTileData.ready());
const tileXY = (lat, lon) => { const r = lat * D2R; return [Math.floor((lon + 180) / 360 * N), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * N)]; };
const toLL = (x, y, px, py, ext) => { const lon = (x + px / ext) / N * 360 - 180, yy = (y + py / ext) / N; return [Math.atan(Math.sinh(Math.PI * (1 - 2 * yy))) / D2R, lon]; };

/* ---------- читач квадрата MVT (лише те, що треба: шар, ключі, значення, лінії й точки) ---------- */
function rdr(b, o, end) {
  const r = { o, end,
    v() { let v = 0, s = 0, x; do { x = b[r.o++]; v += (x & 0x7f) * 2 ** s; s += 7; } while ((x & 0x80) && r.o < end); return v; },
    skip(wt) { if (wt === 0) r.v(); else if (wt === 2) { const n = r.v(); r.o += n; } else if (wt === 5) r.o += 4; else if (wt === 1) r.o += 8; else r.o = end; } };
  return r;
}
const zz = n => (n % 2 ? -(n + 1) / 2 : n / 2), td = new TextDecoder();
function val(b, o, end) { const r = rdr(b, o, end); let v = null; while (r.o < end) { const k = r.v(), f = k >>> 3, wt = k & 7; if (f === 1 && wt === 2) { const n = r.v(); v = td.decode(b.subarray(r.o, r.o + n)); r.o += n; } else if ((f === 4 || f === 5) && wt === 0) v = r.v(); else if (f === 6 && wt === 0) v = zz(r.v()); else if (f === 7 && wt === 0) v = !!r.v(); else r.skip(wt); } return v; }
/** Об'єкти шару: [{ props, lines: [[[px,py]…]…] }]; ext — розмір квадрата в одиницях геометрії. */
export function mvtLayer(buf, want) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), top = rdr(b, 0, b.length);
  while (top.o < b.length) {
    const k = top.v(), wt = k & 7; if (wt !== 2 || (k >>> 3) !== 3) { top.skip(wt); continue; }
    const len = top.v(), from = top.o, to = from + len; top.o = to;
    const L = rdr(b, from, to); let name = '', ext = 4096; const keys = [], vals = [], feats = [];
    while (L.o < to) { const kk = L.v(), ff = kk >>> 3, w = kk & 7; if (w === 2) { const m = L.v(), s = L.o; L.o += m; if (ff === 1) name = td.decode(b.subarray(s, s + m)); else if (ff === 2) feats.push([s, s + m]); else if (ff === 3) keys.push(td.decode(b.subarray(s, s + m))); else if (ff === 4) vals.push([s, s + m]); } else if (ff === 5 && w === 0) ext = L.v(); else L.skip(w); }
    if (name !== want) continue;
    const out = [];
    for (const [fs, fe] of feats) {
      const F = rdr(b, fs, fe); let tags = null, geom = null;
      while (F.o < fe) { const kk = F.v(), ff = kk >>> 3, w = kk & 7; if ((ff === 2 || ff === 4) && w === 2) { const m = F.v(); if (ff === 2) tags = [F.o, F.o + m]; else geom = [F.o, F.o + m]; F.o += m; } else F.skip(w); }
      if (!tags || !geom) continue;
      const props = {}, T = rdr(b, tags[0], tags[1]); while (T.o < tags[1]) { const ki = T.v(), vi = T.v(); if (keys[ki] != null && vals[vi]) props[keys[ki]] = val(b, vals[vi][0], vals[vi][1]); }
      const G = rdr(b, geom[0], geom[1]), lines = []; let cx = 0, cy = 0, cur = null;
      while (G.o < geom[1]) { const cmd = G.v(), id = cmd & 7, cnt = cmd >>> 3;
        if (id === 1 || id === 2) for (let c = 0; c < cnt; c++) { cx += zz(G.v()); cy += zz(G.v()); if (id === 1) { cur = [[cx, cy]]; lines.push(cur); } else if (cur) cur.push([cx, cy]); }
        else if (id !== 7) break; }
      out.push({ props, lines, ext });
    }
    return out;
  }
  return [];
}
async function gunzip(b) {
  if (b.length < 3 || b[0] !== 0x1f || b[1] !== 0x8b || typeof DecompressionStream === 'undefined') return b;
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/* ---------- вулиці з офлайн-карти й номери з пачок (із пам'яттю на сеанс) ---------- */
const roadMem = new Map(), houseMem = new Map();
async function roadsOf(x, y) {
  const k = x + '/' + y; if (roadMem.has(k)) return roadMem.get(k);
  let out = [];
  try {
    const t = await pmTileData(Z, x, y);
    if (t && t.byteLength) out = mvtLayer(await gunzip(new Uint8Array(t)), 'roads')
      .map(f => ({ name: f.props['name:uk'] || f.props.name || '', lines: f.lines.map(l => l.map(([px, py]) => toLL(x, y, px, py, f.ext))) })).filter(f => f.name);
  } catch (_) { out = []; }
  roadMem.set(k, out); if (roadMem.size > 400) roadMem.delete(roadMem.keys().next().value);
  return out;
}
async function housesOf(x, y) {
  const k = x + '/' + y; if (houseMem.has(k)) return houseMem.get(k);
  let out = [];
  try {
    const r = await tileLoad({ url: `reisaddr://${Z}/${x}/${y}` });
    const d = r && r.data ? new Uint8Array(r.data) : null;
    if (d && d.length) out = mvtLayer(d, 'housenumber').map(f => { const p = f.lines[0] && f.lines[0][0]; return p ? { n: String(f.props.housenumber || ''), ll: toLL(x, y, p[0], p[1], f.ext) } : null; }).filter(h => h && h.n);
  } catch (_) { out = []; }
  houseMem.set(k, out); if (houseMem.size > 400) houseMem.delete(houseMem.keys().next().value);
  return out;
}
// відстань від точки до ламаної, метри
function distLine(p, lines) {
  const kx = 111320 * Math.cos(p[0] * D2R), ky = 110540; let best = Infinity, at = null;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const a = l[i - 1], b = l[i], ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky, dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best) { best = d; at = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
  }
  return { d: best, at };
}
const hNorm = s => String(s || '').toLowerCase().replace(/[\s-]/g, '');
/**
 * Вулиця й будинки без мережі. words — слова вулиці (normName, як у queryParts), house — номер ('' — лише вулиця), at — якір.
 * Повертає [{ name, lat, lon, d (м від якоря), houses: [{ n, lat, lon, off (м від лінії) }] }] — до двох вулиць, найближчі першими.
 */
export async function findOffline(words, house, at, { radius = 4, maxHouses = 3 } = {}) {
  if (!ready() || !at || !words || !words.length) return [];
  const [x0, y0] = tileXY(at.lat, at.lon), found = new Map(), match = nm => { const ws = normName(nm).split(' '); return words.every(t => ws.some(w => w.startsWith(t))); };
  // спіраль: кільце за кільцем; знайшли вулицю — дочитуємо ще одне кільце (вулиця довга) і зупиняємось
  let stopAt = radius;
  for (let r = 0; r <= stopAt; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      for (const f of await roadsOf(x0 + dx, y0 + dy)) if (match(f.name)) { const g = found.get(f.name) || { name: f.name, lines: [], tiles: new Set() }; g.lines.push(...f.lines); g.tiles.add((x0 + dx) + '/' + (y0 + dy)); found.set(f.name, g); }
    }
    if (found.size && stopAt === radius) stopAt = Math.min(radius, r + 1);
  }
  const out = [];
  for (const g of found.values()) {
    const near = distLine([at.lat, at.lon], g.lines);
    const st = { name: g.name, lat: near.at[0], lon: near.at[1], d: Math.round(near.d), houses: [] };
    if (house) {
      const tiles = new Set();
      for (const l of g.lines) for (const p of l) { const [tx, ty] = tileXY(p[0], p[1]); tiles.add(tx + '/' + ty); }
      const seen = [];
      for (const k of tiles) { const [tx, ty] = k.split('/').map(Number);
        for (const h of await housesOf(tx, ty)) {
          if (hNorm(h.n) !== hNorm(house)) continue;
          const dl = distLine(h.ll, g.lines); if (dl.d > 90) continue;
          if (seen.some(s => Math.abs(s.lat - h.ll[0]) < 1e-6 && Math.abs(s.lon - h.ll[1]) < 1e-6)) continue;
          seen.push({ n: h.n, lat: h.ll[0], lon: h.ll[1], off: Math.round(dl.d) });
        } }
      st.houses = seen.sort((a, b) => a.off - b.off).slice(0, maxHouses);
    }
    out.push(st);
  }
  return out.sort((a, b) => (b.houses.length ? 1 : 0) - (a.houses.length ? 1 : 0) || a.d - b.d).slice(0, 2);
}
