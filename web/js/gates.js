// (1.1.39) «Ворота»: рейс хорошими дорогами — як веде Google.
//
// Навіщо. Сервер маршрутів (Valhalla) здорожчує дороги в щільній забудові (до 44 %) і кожне міське перехрестя (до 3,5 раза),
// тож у місто він заходить об'їзною й дворами, а головною вулицею — ні. Приклад власника (27.11): рейс із південного
// передмістя до Львова — Google веде Стрийською до міста (23 хв); у нас такого варіанта не було зовсім, і запитом це не вимикається.
//
// Як. 1) З векторного квадрата карти (офлайн-карта в телефоні або OpenFreeMap) беремо головні дороги біля фінішу й старту.
//     2) «Ворота» — місця, де головна дорога (траса чи магістральна вулиця) перетинає коло довкола фінішу з боку старту
//        (і навпаки). Через кожні ворота просимо в сервера ще один варіант: «проїдь цією дорогою».
//     3) Усі варіанти оцінюємо самі — час за класом дороги (траса 80, магістральна 56, … місцева 22 км/год) плюс 20 с за кожен
//        різкий поворот (перехрестя, кільце) — і першим показуємо найкращий за цією оцінкою; час сервера важить лише чверть.
//        (п. 25, 29.11: правило «серед майже однакових — де більше головних доріг» прибрано: порядок залежав від стороннього варіанта.)
// Перевірено на справжній карті Львова (квадрат із нашої офлайн-карти): ворота на Стрийській знаходяться, шлях через них —
// той самий, що в Google. Сам сервер зі стенда недоступний — живий результат покаже дорога.
import { log, S, RouteIndex } from './core.js';
import { pmTileData } from './offline.js';
import { ofmTemplate } from './addr.js';
import { headingProfile, controlPoints } from './drpf.js';

const D2R = Math.PI / 180, KY = 110540;
const kx = lat => Math.cos(lat * D2R) * 111320;
/** Точки тут — [lat, lon]. */
export const dist = (a, b) => Math.hypot((b[1] - a[1]) * kx(a[0]), (b[0] - a[0]) * KY);
export const brg = (a, b) => (Math.atan2((b[1] - a[1]) * kx(a[0]), (b[0] - a[0]) * KY) / D2R + 360) % 360;
const adiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
export const RANK = { motorway: 5, trunk: 4, primary: 3, secondary: 2, tertiary: 1 };
/** Швидкість для оцінки, км/год: чим вищий клас дороги, тим швидше (це й є «спершу хороші дороги»). */
export const CLASS_KMH = { motorway: 100, trunk: 80, primary: 56, secondary: 46, tertiary: 36, minor: 22 };
export const GATE = { MIN_TRIP_M: 4000, RHO_K: 0.3, RHO_MIN: 1500, RHO_MAX: 6000, SIDE: 90, TAN: 60, TURN: 75, LOCAL_M: 60000, SEP: 25, MAX_END: 2, MAX_REQ: 2, LONG_M: 150000, TOL_M: 20, NEAR_M: 90, SNAP_M: 40, LOOP_M: 45, LOOP_GAP_M: 250, TILE_MS: 4500, MAX_TILES: 8, TURN_S: 20, W_CLASS: 0.75 };

/* ---------- векторний квадрат → головні дороги ---------- */
// Мінімальний читач MVT: лише шар доріг і лише потрібні властивості. Дві схеми: OpenMapTiles (OpenFreeMap) — шар transportation,
// клас у class, з'їзди — ramp; Protomaps (наша офлайн-карта) — шар roads, клас у kind_detail, з'їзди — «…_link».
function reader(b, o = 0, end = b.length) {
  const r = { o, end,
    varint() { let v = 0, s = 0, x; do { x = b[r.o++]; v += (x & 0x7f) * 2 ** s; s += 7; } while ((x & 0x80) && r.o < end); return v; },
    skip(wt) { if (wt === 0) r.varint(); else if (wt === 2) { const n = r.varint(); r.o += n; } else if (wt === 5) r.o += 4; else if (wt === 1) r.o += 8; else r.o = end; } };
  return r;
}
const zz = n => (n % 2 ? -(n + 1) / 2 : n / 2);
const utf8 = new TextDecoder();
function value(b, o, end) {
  const r = reader(b, o, end); let v = null;
  while (r.o < end) { const k = r.varint(), f = k >>> 3, wt = k & 7;
    if (f === 1 && wt === 2) { const n = r.varint(); v = utf8.decode(b.subarray(r.o, r.o + n)); r.o += n; }
    else if ((f === 4 || f === 5) && wt === 0) v = r.varint(); else if (f === 6 && wt === 0) v = zz(r.varint()); else if (f === 7 && wt === 0) v = !!r.varint();
    else r.skip(wt); }
  return v;
}
/** Головні дороги квадрата z/x/y: [{ cls, c: [[lat, lon], …] }] (без з'їздів і розв'язок). */
export function readRoads(buf, z, x, y) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), out = [], n = 2 ** z, top = reader(b);
  while (top.o < b.length) {
    const k = top.varint(), wt = k & 7;
    if (wt !== 2 || (k >>> 3) !== 3) { top.skip(wt); continue; }
    const len = top.varint(), from = top.o, to = from + len; top.o = to;
    const L = reader(b, from, to); let name = '', ext = 4096; const keys = [], vals = [], feats = [];
    while (L.o < to) { const kk = L.varint(), f = kk >>> 3, w = kk & 7;
      if (w === 2) { const m = L.varint(), s = L.o; L.o += m;
        if (f === 1) name = utf8.decode(b.subarray(s, s + m)); else if (f === 2) feats.push([s, s + m]); else if (f === 3) keys.push(utf8.decode(b.subarray(s, s + m))); else if (f === 4) vals.push([s, s + m]); }
      else if (f === 5 && w === 0) ext = L.varint(); else L.skip(w); }
    const omt = name === 'transportation', pm = name === 'roads';
    if (!omt && !pm) continue;
    const vcache = new Map(), val = i => { if (!vcache.has(i)) vcache.set(i, vals[i] ? value(b, vals[i][0], vals[i][1]) : null); return vcache.get(i); };
    const ll = (px, py) => { const lon = (x + px / ext) / n * 360 - 180, yy = (y + py / ext) / n; return [Math.atan(Math.sinh(Math.PI * (1 - 2 * yy))) / D2R, lon]; };
    for (const [fs, fe] of feats) {
      const F = reader(b, fs, fe); let type = 0, tags = null, geom = null;
      while (F.o < fe) { const kk = F.varint(), f = kk >>> 3, w = kk & 7;
        if (f === 3 && w === 0) type = F.varint(); else if ((f === 2 || f === 4) && w === 2) { const m = F.varint(); if (f === 2) tags = [F.o, F.o + m]; else geom = [F.o, F.o + m]; F.o += m; } else F.skip(w); }
      if (type !== 2 || !tags || !geom) continue;
      const P = {}, T = reader(b, tags[0], tags[1]);
      while (T.o < tags[1]) { const ki = T.varint(), vi = T.varint(), key = keys[ki]; if (key === 'class' || key === 'kind' || key === 'kind_detail' || key === 'ramp') P[key] = val(vi); }
      let cls = omt ? P.class : (P.kind === 'major_road' || P.kind === 'highway') ? P.kind_detail : null;
      if (!cls || (omt && P.ramp) || /_link$/.test(cls)) continue;
      if (!RANK[cls]) continue;
      const Gm = reader(b, geom[0], geom[1]); let cx = 0, cy = 0, cur = null;
      while (Gm.o < geom[1]) { const cmd = Gm.varint(), id = cmd & 7, cnt = cmd >>> 3;
        if (id === 1) for (let c = 0; c < cnt; c++) { cx += zz(Gm.varint()); cy += zz(Gm.varint()); cur = [ll(cx, cy)]; out.push({ cls, c: cur }); }
        else if (id === 2) for (let c = 0; c < cnt; c++) { cx += zz(Gm.varint()); cy += zz(Gm.varint()); if (cur) cur.push(ll(cx, cy)); }
        else if (id !== 7) break; }
    }
  }
  return out.filter(r => r.c.length > 1);
}
async function gunzipIfNeeded(b) {
  if (b.length < 3 || b[0] !== 0x1f || b[1] !== 0x8b || typeof DecompressionStream === 'undefined') return b;
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/* ---------- квадрати довкола кінців рейсу ---------- */
const tx = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const ty = (lat, z) => { const r = lat * D2R; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
const tileBox = (z, x, y) => { const n = 2 ** z, la = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v / n))) / D2R; return [la(y + 1), la(y), x / n * 360 - 180, (x + 1) / n * 360 - 180]; };   // [lat0, lat1, lon0, lon1]
const mem = new Map();                                   // розібрані квадрати — до перезапуску (той самий рейс будують повторно)
export const gateStat = { tiles: 0, net: 0, fails: 0, src: '', last: '' };
const flying = new Map();                                // квадрати, що саме вантажаться: другий запит того самого квадрата чекає на перший
function tileRoads(src, z, x, y, signal) {
  const key = src + '/' + z + '/' + x + '/' + y;
  if (mem.has(key)) return Promise.resolve(mem.get(key));
  if (flying.has(key)) return flying.get(key);
  const job = loadTile(key, src, z, x, y, signal).finally(() => flying.delete(key));
  flying.set(key, job); return job;
}
async function loadTile(key, src, z, x, y, signal) {
  let u8 = null;
  if (src === 'pm') { const t = await pmTileData(z, x, y); u8 = t ? new Uint8Array(t) : null; }
  else { const tpl = await ofmTemplate(); const r = await fetch(tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal }); if (!r.ok) throw new Error('HTTP ' + r.status); u8 = new Uint8Array(await r.arrayBuffer()); gateStat.net += u8.length; }
  const roads = u8 && u8.length ? readRoads(await gunzipIfNeeded(u8), z, x, y) : [];
  mem.set(key, roads); if (mem.size > 40) mem.delete(mem.keys().next().value);
  gateStat.tiles++;
  return roads;
}
/** Головні дороги довкола точок pts (радіус rho, м). Повертає { roads, cover: [[lat0, lat1, lon0, lon1], …], src } або null. */
export async function roadsAround(pts, rho, { ms = GATE.TILE_MS } = {}) {
  const src = pmTileData.ready() ? 'pm' : 'ofm', z = src === 'pm' ? 10 : 11, want = new Map();
  for (const p of pts) { const dLat = rho / KY, dLon = rho / kx(p[0]);
    for (let x = tx(p[1] - dLon, z); x <= tx(p[1] + dLon, z); x++) for (let y = ty(p[0] + dLat, z); y <= ty(p[0] - dLat, z); y++) if (want.size < GATE.MAX_TILES) want.set(x + '/' + y, [x, y]); }
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, timer = setTimeout(() => { if (ctl) ctl.abort(); }, ms);
  const roads = [], cover = [];
  try {
    const res = await Promise.all([...want.values()].map(([x, y]) => tileRoads(src, z, x, y, ctl && ctl.signal).then(r => ({ x, y, r }), e => ({ x, y, e }))));
    for (const t of res) { if (t.e) { gateStat.fails++; gateStat.last = String(t.e && t.e.message || t.e); continue; } for (const r of t.r) roads.push(r); cover.push(tileBox(z, t.x, t.y)); }
  } finally { clearTimeout(timer); }
  gateStat.src = src;
  return cover.length ? { roads, cover, src, z } : null;
}

/* ---------- ворота ---------- */
/** Місця, де головні дороги перетинають коло радіуса rho довкола C з боку O. → [{ p, cls, bg, off, inward }], найважливіші перші. */
export function gateways(roads, C, O, rho, { classes = ['motorway', 'trunk', 'primary'], side = GATE.SIDE, tan = GATE.TAN, turn = null, sep = GATE.SEP, max = GATE.MAX_END } = {}) {
  const toO = brg(C, O), found = [];
  if (turn == null) turn = dist(C, O) <= GATE.LOCAL_M ? GATE.TURN : 999;
  for (const r of roads) { if (!classes.includes(r.cls)) continue;
    for (let i = 1; i < r.c.length; i++) { const a = r.c[i - 1], b = r.c[i], da = dist(C, a), db = dist(C, b);
      if ((da < rho) === (db < rho)) continue;                                   // відрізок кола не перетинає
      const f = (rho - da) / (db - da), p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], bg = brg(C, p);
      if (adiff(bg, toO) > side) continue;                                        // з протилежного боку — це не дорога «звідти»
      // 1) дорога має вести ДО центру кола, а не повз нього: об'їзна лише «зачіпає» коло (кут до радіуса понад 60°) — це не в'їзд;
      // 2) у близькому рейсі (до 60 км) — ще й «кут ходу»: дорога у воротах не має вести вбік від прямої з іншого кінця рейсу
      //    більше ніж на 75° (траса, що йде крізь містечко поперек рейсу: Стрий → Дрогобич, М-06 — 78°; Стрийська у Львові — 46°).
      //    У далекому рейсі цей кут нічого не каже: траса підходить до міста зі свого боку (Одеса з Умані — із заходу).
      const inward = da > db ? brg(a, b) : brg(b, a), tn = adiff(inward, brg(p, C)), prog = adiff(inward, brg(O, p));
      if (tn > tan || prog > turn) continue;
      found.push({ p, cls: r.cls, bg, off: adiff(bg, toO), inward, tan: tn, prog }); } }
  // спершу — дорога просто «звідти» (найменший кут до напрямку на інший кінець рейсу), клас — лише серед рівних: інакше об'їзна
  // (траса, перетинає коло збоку) випереджала б головну вулицю, що веде в місто навпростець (Луцьк із Рівного, Київ зі Львова)
  found.sort((x, y) => (Math.round(x.off / 5) - Math.round(y.off / 5)) || (RANK[y.cls] - RANK[x.cls]) || (x.off - y.off));
  const out = [];
  for (const g of found) { if (out.some(o => adiff(o.bg, g.bg) < sep)) continue; out.push(g); if (out.length >= max) break; }   // дві смуги однієї дороги — одні ворота
  return out;
}

/* ---------- оцінка варіанта за класом дороги ---------- */
/** Сітка відрізків головних доріг: «який клас дороги в цій точці» (у межах tol метрів). */
export function classIndex(R) {
  const CELL = 60, lat0 = R.roads.length ? R.roads[0].c[0][0] : 49, KX = kx(lat0), grid = new Map();
  for (const r of R.roads) for (let i = 1; i < r.c.length; i++) { const a = r.c[i - 1], b = r.c[i], n = Math.max(1, Math.ceil(dist(a, b) / (CELL / 2)));
    let last = '';
    for (let k = 0; k <= n; k++) { const la = a[0] + (b[0] - a[0]) * k / n, lo = a[1] + (b[1] - a[1]) * k / n, key = Math.floor(la * KY / CELL) + ':' + Math.floor(lo * KX / CELL); if (key === last) continue; last = key; let l = grid.get(key); if (!l) grid.set(key, l = []); l.push(a, b, r.cls); } }
  const segD = (p, a, b) => { const bx = (b[1] - a[1]) * KX, by = (b[0] - a[0]) * KY, px = (p[1] - a[1]) * KX, py = (p[0] - a[0]) * KY, L2 = bx * bx + by * by, t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0; return Math.hypot(px - t * bx, py - t * by); };
  const covered = p => R.cover.some(c => p[0] >= c[0] && p[0] <= c[1] && p[1] >= c[2] && p[1] <= c[3]);
  const classAt = (p, tol = GATE.TOL_M) => { const cy = Math.floor(p[0] * KY / CELL), cx = Math.floor(p[1] * KX / CELL); let best = null;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const l = grid.get((cy + dy) + ':' + (cx + dx)); if (!l) continue; for (let i = 0; i < l.length; i += 3) if ((!best || RANK[l[i + 2]] > RANK[best]) && segD(p, l[i], l[i + 1]) <= tol) best = l[i + 2]; }
    return best || 'minor'; };
  return { classAt, covered };
}
/** Оцінка варіанта r (coords, time/timeSrv, dist): час за класом дороги там, де є дані карти; деінде — час сервера (за часткою довжини).
 *  → { t — оцінка, с; major — частка траси й магістральних вулиць; cov — частка шляху, де клас відомий; km — довжини за класами }. */
export function classTime(r, ix) {
  const c = r.coords, L = {}; let tIn = 0, lIn = 0, lAll = 0;
  for (let i = 1; i < c.length; i++) { const a = c[i - 1], b = c[i], d = dist(a, b); if (!d) continue; lAll += d;
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (!ix.covered(m)) continue;
    const k = ix.classAt(m); tIn += d / (CLASS_KMH[k] / 3.6); lIn += d; L[k] = (L[k] || 0) + d; }
  const srv = r.timeSrv != null ? r.timeSrv : r.time, tOut = lAll > 0 ? srv * (lAll - lIn) / lAll : srv;
  const major = lIn > 0 ? ((L.motorway || 0) + (L.trunk || 0) + (L.primary || 0)) / lIn : 0;
  return { t: tIn + tOut, major, cov: lAll > 0 ? lIn / lAll : 0, km: L };
}
/** Той самий шлях? Довжини в межах 3 % і п'ять точок уздовж — у межах 80 м. */
export function sameRoute(a, b) {
  if (Math.abs(a.dist - b.dist) > 0.03 * Math.max(a.dist, b.dist) + 50) return false;
  const at = (r, f) => { const c = r.coords; let need = f * r.dist, i = 1; for (; i < c.length; i++) { const d = dist(c[i - 1], c[i]); if (need <= d) { const k = d ? need / d : 0; return [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * k, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * k]; } need -= d; } return c[c.length - 1]; };
  return [0.2, 0.35, 0.5, 0.65, 0.8].every(f => dist(at(a, f), at(b, f)) <= 80);
}
/** Чи проходить варіант біля точки p (у межах m метрів). */
const segDist = (p, a, b) => { const KX = kx(p[0]), bx = (b[1] - a[1]) * KX, by = (b[0] - a[0]) * KY, px = (p[1] - a[1]) * KX, py = (p[0] - a[0]) * KY, L2 = bx * bx + by * by, t = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0; return Math.hypot(px - t * bx, py - t * by); };
export function passesNear(r, p, m = GATE.NEAR_M) { const c = r.coords; for (let i = 1; i < c.length; i++) if (segDist(p, c[i - 1], c[i]) <= m) return true; return false; }
/** Шлях проходить повз точку p більше ніж раз — петля. Так буває, коли сервер «причепив» ворота до зустрічної смуги дороги з
 *  розділювачем: їде повз, розвертається, проїжджає ворота назад і розвертається ще раз. Такий варіант — не «хороша дорога». */
export function loopsAt(r, p, m = GATE.LOOP_M, gap = GATE.LOOP_GAP_M) {
  const c = r.coords; let s = 0, lastNear = -Infinity, n = 0;
  for (let i = 1; i < c.length; i++) { const d = dist(c[i - 1], c[i]); if (segDist(p, c[i - 1], c[i]) <= m) { if (s - lastNear > gap) n++; lastNear = s + d; } s += d; }
  return n > 1;
}
/** Різкі повороти варіанта (перехрестя, кільця, круті з'їзди — ті самі червоні контрольні точки, що й без GPS) — лише там, де карта
 *  покрита квадратами: деінде час дає сервер, і повороти він уже врахував.
 *  at — (п. 27) масив, куди скласти місце кожного повороту (метрів від початку варіанта), щоб віднести його 20 с до свого маневру. */
export function sharpTurns(r, ix, at = null) {
  const c = r.coords; if (!c || c.length < 2) return 0;
  let n = 0, run = [], d0 = 0, s = 0;
  const flush = () => { if (run.length >= 2) { const idx = new RouteIndex(run); if (idx.total > 60) for (const p of controlPoints(headingProfile(idx))) if (p.cls === 'red') { n++; if (at) at.push(d0 + p.d); } } run = []; };
  for (let i = 0; i < c.length; i++) { const p = c[i]; if (i) s += dist(c[i - 1], p); if (ix.covered(p)) { if (!run.length) d0 = s; run.push(p); } else flush(); }
  flush();
  return n;
}
/* ---------- (п. 27, 29.11) час на картці — та сама оцінка, за якою ставимо порядок ----------
   Раніше на картці стояв час сервера (на прикладі ~34 хв там, де Google пише 23), а порядок — за прихованою оцінкою
   за класом доріг, тож «найшвидший» міг стояти не на першій картці. Тепер, коли карта покрита квадратами на 0,9 шляху й більше
   (у кожного показаного варіанта), на картці — одне число: час за класом доріг + 20 с за кожен різкий поворот, той самий, що
   важить три чверті в порядку. На прикладі: сервер помилився на +48 %, клас із поворотами — до −11 % (один рейс).
   Рахуємо по маневрах (як truckTime): кожен маневр — час за класом доріг на своїх метрах (фурі — не швидше за обмежувач,
   той самий «м'який мінімум»), де квадратів немає — його час від сервера, плюс 20 с за кожен різкий поворот на ньому.
   Так за цією ж оцінкою йдуть і час прибуття, і час до кожного маневру, і планова швидкість ведення без GPS. */
export const EST_COV = 0.9;
const softMin = (v, L) => L > 0 ? Math.pow(Math.pow(v, -6) + Math.pow(L, -6), -1 / 6) : v;
/** Оцінка варіанта r за класом доріг і поворотами: { t — с, mans — секунди кожного маневру, cov, turns }. kmh — обмежувач фури (0 — немає). */
export function estimate(r, ix, kmh = 0) {
  const c = r.coords, n = c.length, L = kmh > 0 ? kmh / 3.6 : 0, cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + dist(c[i - 1], c[i]);
  const at = [], turns = sharpTurns(r, ix, at);
  const part = (i0, i1, t0) => {                       // відрізок лінії [i0, i1]: час за класом там, де є квадрати; решта — частка t0 (час сервера)
    let tC = 0, lIn = 0, lAll = 0;
    for (let i = i0 + 1; i <= i1; i++) { const d = cum[i] - cum[i - 1]; if (!d) continue; lAll += d;
      const m = [(c[i - 1][0] + c[i][0]) / 2, (c[i - 1][1] + c[i][1]) / 2]; if (!ix.covered(m)) continue;
      tC += d / softMin(CLASS_KMH[ix.classAt(m)] / 3.6, L); lIn += d; }
    return { t: tC + (lAll > 0 ? t0 * (lAll - lIn) / lAll : t0), lIn, lAll };
  };
  const mans = (r.mans || []).filter(m => m), out = []; let tot = 0, lIn = 0, lAll = 0;
  if (mans.length) {
    for (let k = 0; k < mans.length; k++) {
      const m = mans[k], i0 = Math.max(0, Math.min(n - 1, m.i0 | 0)), i1 = Math.max(i0, Math.min(n - 1, m.i1 | 0)), P = part(i0, i1, m.time || 0);
      const last = k === mans.length - 1, nT = at.filter(d => d >= cum[i0] && (d < cum[i1] || (last && d <= cum[i1]))).length;
      const t = P.t + GATE.TURN_S * nT; out.push(t); tot += t; lIn += P.lIn; lAll += P.lAll;
    }
  } else { const P = part(0, n - 1, r.time || 0); tot = P.t + GATE.TURN_S * turns; lIn = P.lIn; lAll = P.lAll; }
  return { t: tot, mans: out, cov: lAll > 0 ? lIn / lAll : 0, turns };
}
/** Поставити оцінку на картки: лише коли КОЖЕН варіант списку покритий квадратами на EST_COV і більше (інакше на картках змішалися б
 *  два різні годинники — сервер і клас доріг). Час сервера лишається в timeSrv, час сервера для фури (обмежувач) — у timeTruck.
 *  → true, якщо поставили. */
export function applyEstimate(list, ix, kmh = 0) {
  if (!ix || !list.length) return false;
  const E = list.map(r => r.est ? null : estimate(r, ix, kmh));
  if (!list.every((r, i) => r.est || E[i].cov >= EST_COV)) return false;
  list.forEach((r, i) => {
    const e = E[i]; if (!e) return;
    if (r.timeSrv == null) { r.timeSrv = r.time; for (const m of r.mans || []) if (m.timeSrv == null) m.timeSrv = m.time; }   // легкова: час сервера — окремо
    (r.mans || []).forEach((m, k) => { if (e.mans[k] != null) { m.timeTruck = m.time; m.time = e.mans[k]; } });
    r.timeTruck = r.time; r.time = Math.round(e.t); r.est = 'class'; r.estCov = +e.cov.toFixed(2);
  });
  return true;
}
/** (п. 25, 29.11) Порядок варіантів. Оцінка = (час за класом доріг + 20 с × різкі повороти)^0,75 × (час сервера)^0,25: клас доріг і
 *  повороти важать три чверті, сервер — чверть (він знає обмеження швидкості, але не знає, що в місті головною вулицею швидше).
 *  На прикладі зі Львова шлях Стрийською стоїть першим, поки сервер дає йому до 41 хв при 34 в інших (раніше — до 34,6).
 *  Колишнє правило «серед майже рівних — де більше головних доріг» прибрано: від нього порядок залежав від стороннього третього варіанта.
 *  Числа підібрано за одним рейсом — далі не підганяти, поки немає журналу (routeLog) з 5–10 рейсів. */
export function rankByClass(list, ix) {
  const E = list.map((r, i) => {
    const e = classTime(r, ix), srv = r.timeSrv != null ? r.timeSrv : r.time, turns = sharpTurns(r, ix);
    const s = Math.pow(e.t + GATE.TURN_S * turns, GATE.W_CLASS) * Math.pow(srv, 1 - GATE.W_CLASS);
    r.gate = { ...(r.gate || {}), t: Math.round(e.t), major: +e.major.toFixed(3), cov: +e.cov.toFixed(2), turns, srv: Math.round(srv), score: Math.round(s) };
    return { r, i, s };
  });
  E.sort((x, y) => x.s - y.s || x.i - y.i);
  return E.map(x => x.r);
}

/* ---------- головне: додати варіанти крізь ворота ---------- */
const rhoOf = D => Math.max(GATE.RHO_MIN, Math.min(GATE.RHO_MAX, GATE.RHO_K * D));
/** Заздалегідь, поки сервер рахує рейс, прочитати квадрати карти довкола старту й фінішу: тоді ворота не додають очікування.
 *  ends: 'ab' — обидва кінці (рейс планують); 'b' — лише фініш (новий маршрут у дорозі: старт — це місце, де фура зараз). */
export function warmGates(a, b, ends = 'ab') {
  try { if (S.gates === false || !a || !b) return; const A = [a.lat, a.lon], B = [b.lat, b.lon], D = dist(A, B); if (D < GATE.MIN_TRIP_M) return;
    roadsAround(ends === 'b' ? [B] : [B, A], rhoOf(D)).catch(() => {}); } catch (_) {}
}
/** a, b — { lat, lon }; base — уже знайдені варіанти; ask(G) → Promise<варіант> — запит до сервера через ворота G ({ lat, lon, brg, rad, cls }).
 *  ends — 'ab' (рейс планують: ворота біля фінішу й біля старту) або 'b' (п. 30: «Новий маршрут» у дорозі — лише біля фінішу;
 *  навколо місця, де фура зараз, воріт не шукаємо: вона вже на якійсь дорозі, а запитів у дорозі — на один-два менше).
 *  → { list — усі варіанти в правильному порядку (або null, якщо даних карти немає), info — для журналу, meta — подробиці для журналу }. */
export async function withGates(a, b, base, ask, { pause = null, ends = 'ab' } = {}) {
  if (S.gates === false) return { list: null, info: 'вимкнено' };
  const A = [a.lat, a.lon], B = [b.lat, b.lon], D = dist(A, B);
  if (D < GATE.MIN_TRIP_M) return { list: null, info: 'короткий рейс' };
  const rho = rhoOf(D), both = ends !== 'b', fails0 = gateStat.fails;
  // карта не відповіла за кілька секунд — не чекаємо: рейс важливіший (лишається порядок сервера)
  let R = null; try { R = await Promise.race([roadsAround(both ? [B, A] : [B], rho), new Promise(res => setTimeout(() => res(null), GATE.TILE_MS + 800))]); } catch (e) { gateStat.last = String(e && e.message || e); }
  if (!R || !R.roads.length) return { list: null, info: 'немає даних карти' + (gateStat.last ? ' (' + gateStat.last + ')' : ''), meta: { src: gateStat.src, fails: gateStat.fails - fails0, last: gateStat.last } };
  const ix = classIndex(R), list = base.slice();
  const gs = [...gateways(R.roads, B, A, rho).map(g => ({ ...g, end: 'b' })), ...(both ? gateways(R.roads, A, B, rho).map(g => ({ ...g, end: 'a', inward: (g.inward + 180) % 360 })) : [])];
  // далекий рейс — один додатковий запит, не два: кожен такий запит — це весь рейс наново
  const tried = [], maxReq = D > GATE.LONG_M ? 1 : GATE.MAX_REQ; let asked = 0;
  for (const g of gs) {
    if (asked >= maxReq) break;
    if (list.some(r => passesNear(r, g.p))) { tried.push(g.cls + ' — уже є'); continue; }       // цією дорогою вже веде якийсь варіант
    asked++;
    try {
      if (pause) await pause();
      // rad: на дорозі з розділювачем точка з квадрата карти може лежати на зустрічній смузі — сервер сам вибере смугу за курсом
      // cls (п. 30): точку воріт сервер чіпляє лише до дороги того самого класу (search_filter.min_road_class) — не до дублера чи бічної вулиці
      const r = await ask({ lat: +g.p[0].toFixed(6), lon: +g.p[1].toFixed(6), brg: Math.round(g.inward), rad: GATE.SNAP_M, cls: g.cls });
      if (!r || !r.coords || r.coords.length < 2) continue;
      if (loopsAt(r, g.p)) { tried.push(g.cls + ' — петля'); continue; }                           // розворот біля воріт — не варіант
      const short = Math.min(...list.map(x => x.dist));
      if (r.dist > 1.6 * short + 500) { tried.push(g.cls + ' — гак'); continue; }                 // крізь ворота вийшов великий гак — не варіант
      if (list.some(x => sameRoute(x, r))) { tried.push(g.cls + ' — той самий шлях'); continue; }
      r.gate = { cls: g.cls, end: g.end, p: g.p.map(v => +v.toFixed(5)) }; list.push(r); tried.push(g.cls + ' — новий варіант');
    } catch (e) { tried.push(g.cls + ' — ' + String(e && e.message || e).slice(0, 40)); }
  }
  const ranked = rankByClass(list, ix);
  for (const r of ranked) r.gp = gatesOf(r, gs);                                                     // (п. 29) якими воротами йде кожен варіант
  const info = `ворота (${R.src}, z${R.z}${both ? '' : ', лише біля фінішу'}): знайдено ${gs.length}, запитів ${asked}: ${tried.join('; ') || '—'}; порядок: ` + ranked.map(r => `${Math.round(r.gate.t / 60)} хв${r.gate.cls ? '*' : ''} (${Math.round(r.gate.major * 100)} % головними, ${r.gate.turns} пов.)`).join(', ');
  log('info', info);
  return { list: ranked, info, ix, meta: { src: R.src, z: R.z, tiles: R.cover.length, fails: gateStat.fails - fails0, last: gateStat.fails > fails0 ? gateStat.last : '', ends: both ? 'ab' : 'b', found: gs.map(g => g.cls + '@' + g.end), asked, tried } };
}
/* ---------- (п. 29, 29.11) ворота й оцінка — і для перебудови в дорозі ----------
   Раніше з'їхали з рейсу — і програма віддавала вибір серверу: точки «назад на вибраний рейс» стоять раз на 3 км (далі — раз на 40),
   а повз ворота сервер знову заходить у місто об'їзною. Тепер ворота вибраного варіанта (точка, курс, клас дороги) лежать у самому рейсі
   (trip.gates) і йдуть у запит як точка «через», поки вони попереду; а «повернення на рейс» і «новий шлях» порівнюються тією самою
   оцінкою, що й під час побудови (квадрати карти здебільшого вже в пам'яті), а не часом сервера. */
function gatesOf(r, gs) {
  return gs.filter(g => passesNear(r, g.p)).slice(0, 2).map(g => ({ lat: +g.p[0].toFixed(6), lon: +g.p[1].toFixed(6), brg: Math.round(g.inward), cls: g.cls, end: g.end }));
}
/** Чи ворота G ({ lat, lon, brg }) ще попереду для фури в точці p на шляху до фінішу b — і чи не дадуть вони гака: до воріт — у їхньому
 *  напрямку (не з того боку, де довелося б розвертатися), і шлях «сюди → ворота → фініш» по прямій не довший за 1,25 прямої + 800 м. */
export function gateAhead(G, p, b) {
  if (!G || !p || !b || G.passed) return false;
  const P = [p.lat, p.lon], Q = [G.lat, G.lon], Bq = [b.lat, b.lon], dPG = dist(P, Q), dGB = dist(Q, Bq), dPB = dist(P, Bq);
  if (dPG < 60) return false;                                                       // уже на воротах — далі веде сам шлях
  if (G.brg != null && dPG > 150 && adiff(brg(P, Q), G.brg) > 75) return false;      // під'їжджаємо з іншого боку — крюк із розворотом
  return dPG + dGB <= 1.25 * dPB + 800;
}
/* ---------- (1.1.69) не дворами: з головної дороги перебудова не звертає на дрібні вулиці ----------
   Журнал водія 07.12 (місто, «вело як попало, навіть через гаражі»): фура їхала головною дорогою, а кожна перебудова «звідси» (шість
   за 3 хв) звертала праворуч на нову бічну вулицю й вела 0,5–1,7 км житловими вулицями назад на рейс — сервер для легкової рахує
   такі вулиці швидкими й короткими, а дрібних вулиць не штрафує (для «auto» в Valhalla такого параметра немає). Водій щоразу їхав
   прямо, і за пів хвилини звучала нова бічна вулиця. Тепер, коли ми на головній дорозі, а шлях звідси одразу йде дрібними вулицями,
   питаємо ще шлях «далі цією ж дорогою» (точка «через» за ~1,5 км попереду на ній, лише дорогою її класу) і беремо кращий за
   оцінкою класу доріг (та сама, що в порядку варіантів: дрібна вулиця — 22 км/год, різкий поворот — +20 с).
   MINOR_M — скільки метрів дрібними вулицями поспіль на перших FIRST_M метрах шляху вважаємо «дворами»; AHEAD_M — як далеко точка
   «через»; TOL — наскільки «далі цією ж дорогою» може бути гіршим за оцінкою і все одно взяте (водій уже на ній), але не більше MAX_S
   секунд (у далекому рейсі 8 % — це вже півгодини гака). */
export const KEEP = { MINOR_M: 250, FIRST_M: 3000, AHEAD_M: 1500, STEP_M: 25, NEAR_M: 30, ANG: 40, TOL: 0.08, MAX_S: 300, RAD: 40 };
/** Найдовший відрізок дрібними вулицями поспіль (м) на перших upto метрах варіанта r — там, де карта покрита квадратами. */
export function minorRun(r, ix, upto = KEEP.FIRST_M) {
  const c = r && r.coords; if (!c || c.length < 2 || !ix) return 0;
  let s = 0, run = 0, best = 0;
  for (let i = 1; i < c.length && s < upto; i++) {
    const a = c[i - 1], b = c[i], d = dist(a, b); s += d; if (!d) continue;
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!ix.covered(m)) { run = 0; continue; }
    if (ix.classAt(m) === 'minor') { run += d; if (run > best) best = run; } else run = 0;
  }
  return best;
}
/** Точка попереду на головній дорозі, якою їдемо: від p за курсом hdg уздовж дороги класу tertiary і вище (квадрати R) на len метрів.
 *  → { lat, lon, brg, cls, rad, walked } або null — поруч головної дороги в цьому напрямку немає (ми на дрібній вулиці) чи вона скінчилась. */
export function aheadOnRoad(R, p, hdg, len = KEEP.AHEAD_M) {
  if (!R || !R.roads || !R.roads.length || !p || hdg == null) return null;
  let cur = [p.lat, p.lon], h = hdg, walked = 0, cls = null;
  for (let step = 0; step < 400 && walked < len; step++) {
    let best = null;
    for (const r of R.roads) for (let i = 1; i < r.c.length; i++) {
      const a = r.c[i - 1], b = r.c[i], d = segDist(cur, a, b); if (d > (step ? KEEP.NEAR_M / 2 : KEEP.NEAR_M)) continue;
      let bg = brg(a, b), A = a, B = b; if (adiff(bg, h) > 90) { bg = (bg + 180) % 360; A = b; B = a; }
      const da = adiff(bg, h); if (da > KEEP.ANG) continue;
      // проєкція на відрізок: скільки ще лишилось до його кінця в напрямку руху (на самому кінці — це вже наступний відрізок)
      const KX = kx(A[0]), bx = (B[1] - A[1]) * KX, by = (B[0] - A[0]) * KY, L = Math.hypot(bx, by); if (L < 0.5) continue;
      const px = (cur[1] - A[1]) * KX, py = (cur[0] - A[0]) * KY, t0 = Math.max(0, Math.min(1, (px * bx + py * by) / (L * L))), left = (1 - t0) * L;
      if (left < 0.5) continue;
      const sc = d + da * 0.5 - RANK[r.cls] * 3;
      if (!best || sc < best.sc) best = { sc, A, B, cls: r.cls, bg, t0, L, left };
    }
    if (!best) break;
    if (!cls) cls = best.cls;
    const { A, B } = best, stp = Math.min(KEEP.STEP_M, best.left), t1 = Math.min(1, best.t0 + stp / best.L);
    cur = [A[0] + (B[0] - A[0]) * t1, A[1] + (B[1] - A[1]) * t1]; h = best.bg; walked += stp;
  }
  if (walked < len * 0.6) return null;                     // головна дорога скоро скінчилась (чи її немає) — «далі нею» не буває
  return { lat: cur[0], lon: cur[1], brg: Math.round(h), cls, rad: KEEP.RAD, walked: Math.round(walked) };
}

/** Оцінити варіанти тією самою оцінкою, що й під час побудови (rankByClass: r.gate.score, cov, turns). a — звідки, b — фініш.
 *  → ix (індекс класів доріг) або null — даних карти немає чи рейс короткий (тоді лишається час сервера). */
export async function scoreRoutes(list, a, b, { ms = 2500 } = {}) {
  if (S.gates === false || !a || !b || !list || !list.length) return null;
  const A = [a.lat, a.lon], B = [b.lat, b.lon], D = dist(A, B); if (D < GATE.MIN_TRIP_M) return null;
  let R = null; try { R = await Promise.race([roadsAround([B, A], rhoOf(D)), new Promise(res => setTimeout(() => res(null), ms))]); } catch (_) {}
  if (!R || !R.cover.length) return null;
  const ix = classIndex(R); rankByClass(list, ix); return ix;
}
