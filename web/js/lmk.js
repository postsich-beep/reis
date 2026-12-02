// Орієнтири без мережі (1.1.59, прохання власника: «закачай базу кафе й магазинів в офлайн, якомога більше орієнтирів»).
// Магазини й супермаркети, кафе, аптеки, пошта, церкви, СТО всієї України з OpenStreetMap — пачками (tools/build_lmk.py,
// робочий процес «Орієнтири», гілка lmk сховища), як номери будинків (addr.js): застосунок сам кладе їх у телефон, щойно є
// мережа, і раз на місяць оновлює. Потрібні там, де людина шукає себе без GPS: «Знайдіть себе на карті» (перемикачі
// «Магазини й кафе» та «Інші орієнтири») і список «Орієнтир» на «Перевірці місця» (landmarks.js).
// Пачка — квадрат масштабу 8 (≈100×100 км), JSON у gzip: {"v":1,"r":[[широта×1e5, довгота×1e5, вид, назва], ...]}.
import { bus, log } from './core.js';
import * as P from './platform.js';
import { cellular, dataSaver } from './addr.js';

// pz — масштаб пачки; idxMs — як часто перепитувати каталог; gapMs — пауза між спробами докачати; startMs — коли перша спроба
// після запуску; keep — скільки розібраних пачок тримати в пам'яті; minZoom — дрібніше цього на карті не малюємо (надто густо)
export const LMK = { pz: 8, idxMs: 24 * 3600e3, gapMs: 5 * 60e3, startMs: 9000, keep: 12, minZoom: 11 };
// вид → колір кружечка на карті й у списку «Орієнтир»
export const KINDS = {
  S: { ty: 'shop', color: '#7c3aed' },     // магазин, супермаркет — фіолетовий
  E: { ty: 'e', color: '#c2410c' },        // кафе, ресторан — помаранчевий (у списку — той самий вид «кафе», що й із бази піт-стопів)
  A: { ty: 'pharm', color: '#15803d' },    // аптека — зелений
  P: { ty: 'post', color: '#dc2626' },     // пошта — червоний
  C: { ty: 'church', color: '#a16207' },   // церква — золотаво-брунатний
  R: { ty: 'car', color: '#475569' }       // СТО, шиномонтаж, мийка — сірий
};
const CACHE = 'reis-lmk-1', IDX_KEY = 'reis.lmkIdx';
export const lmk = { index: null, indexAt: 0, busy: false, done: 0, total: 0, err: '', net: 0, ver: 0 };

const repo = () => { try { return (P.appInfo() || {}).repo || ''; } catch (_) { return ''; } };
const bases = () => { const r = repo(); return r ? ['https://raw.githubusercontent.com/' + r + '/lmk/v1/', 'https://cdn.jsdelivr.net/gh/' + r + '@lmk/v1/'] : []; };
async function get(name, asJson) {
  let last = new Error('невідомо, де лежать орієнтири');
  for (const b of bases()) {
    try { const r = await fetch(b + name, { cache: 'no-store' }); if (r.ok) return asJson ? await r.json() : new Uint8Array(await r.arrayBuffer()); last = new Error('HTTP ' + r.status); }
    catch (e) { last = e; }
  }
  throw last;
}
async function gunzip(b) {
  if (b.length < 3 || b[0] !== 0x1f || b[1] !== 0x8b) return b;
  if (typeof DecompressionStream === 'undefined') throw new Error('у цьому WebView немає розпаковування gzip');
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/* ---------- каталог: раз на добу з мережі, решту часу — з пам'яті телефона ---------- */
let idxBusy = null, idxTried = 0;
export function index(force = false) {
  if (lmk.index && !force && Date.now() - lmk.indexAt < LMK.idxMs) return Promise.resolve(lmk.index);
  if (idxBusy) return idxBusy;
  idxBusy = (async () => {
    let saved = null; try { saved = JSON.parse(localStorage.getItem(IDX_KEY) || 'null'); } catch (_) {}
    if (saved && saved.i && !force && Date.now() - saved.t < LMK.idxMs) { lmk.index = saved.i; lmk.indexAt = saved.t; return saved.i; }
    if (P.online() && bases().length && (force || Date.now() - idxTried > 60000)) {
      idxTried = Date.now();
      try {
        const i = await get('index.json', true);
        if (i && i.v === 1 && i.packs) { lmk.index = i; lmk.indexAt = Date.now(); lmk.err = ''; try { localStorage.setItem(IDX_KEY, JSON.stringify({ t: lmk.indexAt, i })); } catch (_) {} return i; }
      } catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); }
    }
    if (saved && saved.i) { lmk.index = saved.i; lmk.indexAt = Date.now() - LMK.idxMs + 600000; return saved.i; }
    return null;
  })().finally(() => { idxBusy = null; });
  return idxBusy;
}

/* ---------- пачки в телефоні (Cache Storage; без нього — у пам'яті до перезапуску) ---------- */
const mem = new Map();
const url = k => location.origin + '/__lmk/' + k;
const store = async () => { try { return typeof caches !== 'undefined' ? await caches.open(CACHE) : null; } catch (_) { return null; } };
async function stored(k) {
  const c = await store(); if (!c) return mem.get(k) || null;
  try { const r = await c.match(url(k)); return r ? { gz: new Uint8Array(await r.arrayBuffer()), date: r.headers.get('x-reis-date') || '' } : null; } catch (_) { return null; }
}
async function put(k, gz, date) {
  const c = await store();
  if (c) { try { await c.put(url(k), new Response(gz, { headers: { 'content-type': 'application/octet-stream', 'x-reis-date': String(date || '') } })); return; } catch (_) {} }
  mem.set(k, { gz, date });
}
export async function have() {
  const out = new Map(), c = await store();
  if (!c) { for (const [k, v] of mem) out.set(k, v.date); return out; }
  try { for (const rq of await c.keys()) { const k = rq.url.slice(rq.url.lastIndexOf('/') + 1), r = await c.match(rq); out.set(k, r ? r.headers.get('x-reis-date') || '' : ''); } } catch (_) {}
  return out;
}
const parsed = new Map(), opening = new Map();
/** Розібрана пачка: [[lat, lon, вид, назва], ...] (градуси); null — немає (ще не зібрано, мережі немає). */
function open(k) {
  if (parsed.has(k)) { const v = parsed.get(k); parsed.delete(k); parsed.set(k, v); return Promise.resolve(v); }
  if (!opening.has(k)) opening.set(k, open1(k).finally(() => opening.delete(k)));
  return opening.get(k);
}
async function open1(k) {
  const idx = await index();
  let st = await stored(k);
  if (!st) {
    if (!idx) return null;
    if (!idx.packs[k]) return [];                                     // у цьому квадраті орієнтирів немає зовсім
    if (!P.online()) return null;
    try { const gz = await get(k + '.json.gz'); await put(k, gz, idx.date); st = { gz, date: idx.date }; lmk.net++; }
    catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); return null; }
  } else if (idx && idx.packs[k] && st.date !== idx.date && P.online()) {
    get(k + '.json.gz').then(gz => put(k, gz, idx.date)).then(() => { parsed.delete(k); lmk.ver++; }).catch(() => {});   // є новіші — тихо оновимо
  }
  let rows;
  try { const j = JSON.parse(new TextDecoder().decode(await gunzip(st.gz))); rows = (j && j.r || []).map(r => [r[0] / 1e5, r[1] / 1e5, r[2], r[3]]); }
  catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); return null; }
  parsed.set(k, rows); while (parsed.size > LMK.keep) parsed.delete(parsed.keys().next().value);
  return rows;
}
const packX = lon => Math.floor((lon + 180) / 360 * (1 << LMK.pz));
const packY = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * (1 << LMK.pz)); };
const keysFor = (w, s, e, n) => { const out = []; for (let x = packX(w); x <= packX(e); x++) for (let y = packY(n); y <= packY(s); y++) out.push(x + '_' + y); return out; };

/** Орієнтири в прямокутнику (для карти): [[lat, lon, вид, назва], ...] лише заданих видів. */
export async function inBox(w, s, e, n, kinds) {
  const keys = keysFor(w, s, e, n); if (keys.length > 9) return [];          // дрібний масштаб — не малюємо (і не качаємо пів країни)
  const out = [];
  for (const k of keys) { const rows = await open(k); if (!rows) continue; for (const r of rows) if (kinds.includes(r[2]) && r[0] >= s && r[0] <= n && r[1] >= w && r[1] <= e) out.push(r); }
  return out;
}

/* ---------- уздовж рейсу (для «Орієнтир») ---------- */
// Рахується раз на рейс у фоні: пачки вздовж лінії, і в кожній — лише точки ближче maxOff (сітка 0,02°, як alongRoute у stopsdb.js)
const route = { idx: null, rows: null, busy: false, retryAt: 0 };
export function routeRows(idx) {
  if (!idx) return null;
  if (route.idx === idx) return route.rows;
  const part = route.part === idx ? route.rows : null;
  if (!route.busy && Date.now() >= route.retryAt) prepRoute(idx);
  return part;
}
async function prepRoute(idx, maxOff = 450) {
  route.busy = true; const my = idx;
  try {
    const cell = 0.02, grid = new Map(), keys = new Set(), key = (la, lo) => Math.floor(la / cell) + ':' + Math.floor(lo / cell);
    for (let d = 0; d <= idx.total; d += 250) {
      const p = idx.at(d), g = key(p.lat, p.lon); let a = grid.get(g); if (!a) grid.set(g, a = []); a.push([p.lat, p.lon, d]);
      keys.add(packX(p.lon) + '_' + packY(p.lat));
    }
    const out = []; let missing = false;
    for (const k of keys) {
      const rows = await open(k); if (!rows) { missing = true; continue; }
      for (const r of rows) {
        const ci = Math.floor(r[0] / cell), cj = Math.floor(r[1] / cell); let best = null, bd = maxOff;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
          const a = grid.get((ci + di) + ':' + (cj + dj)); if (!a) continue;
          for (const q of a) { const dd = Math.hypot((q[0] - r[0]) * 111000, (q[1] - r[1]) * 71500); if (dd < bd) { bd = dd; best = q; } }
        }
        if (best) out.push({ r, d: best[2], off: Math.round(bd) });
      }
    }
    // якоїсь пачки ще немає (мережі не було, дані ще не зібрані) — не запам'ятовуємо, спробуємо за хвилину
    if (missing) { route.retryAt = Date.now() + 60000; if (out.length) { route.rows = out.sort((a, b) => a.d - b.d); route.part = my; lmk.ver++; bus.emit('lmk', { route: out.length, part: true }); } }
    else { route.idx = my; route.rows = out.sort((a, b) => a.d - b.d); lmk.ver++; bus.emit('lmk', { route: out.length }); }
  } catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); }
  route.busy = false;
}

/* ---------- сама, без дотиків: уся Україна в телефоні ---------- */
// Як номери будинків: щойно є мережа, кладемо в телефон усі пачки й раз на місяць оновлюємо; мобільна мережа з
// «Економією трафіку» — чекаємо на Wi-Fi (пачку свого району беремо однаково, коли вона потрібна).
let autoAt = 0, autoRun = null, fullFor = '';
export function auto(force = false) { if (!autoRun) autoRun = auto1(force).catch(() => 'fail').finally(() => { autoRun = null; }); return autoRun; }
async function auto1(force) {
  if (lmk.busy || !bases().length) return 'skip';
  if (!P.online()) return 'offline';
  if (!force && Date.now() - autoAt < LMK.gapMs) return 'later';
  if (cellular() && dataSaver()) return 'wifi';
  autoAt = Date.now();
  const idx = await index(force); if (!idx) return 'noindex';
  if (fullFor === idx.date) return 'full';
  const hv = await have(), todo = Object.keys(idx.packs).filter(k => hv.get(k) !== idx.date);
  if (!todo.length) { fullFor = idx.date; return 'full'; }
  lmk.busy = true; lmk.done = Object.keys(idx.packs).length - todo.length; lmk.total = Object.keys(idx.packs).length; lmk.err = '';
  log('info', 'орієнтири: кладу в телефон ' + todo.length + ' пачок (дані від ' + idx.date + ')');
  let i = 0, fail = null;
  const worker = async () => { while (i < todo.length && !fail) { const k = todo[i++]; try { const gz = await get(k + '.json.gz'); await put(k, gz, idx.date); parsed.delete(k); lmk.done++; } catch (e) { fail = e; } } };
  await Promise.all([worker(), worker(), worker()]);
  lmk.busy = false;
  if (fail) { lmk.err = String(fail && fail.message || fail).slice(0, 80); log('warn', 'орієнтири: не все завантажено — ' + lmk.err + '; спробую згодом'); bus.emit('lmk', { auto: 'fail' }); return 'fail'; }
  const c = await store(); if (c) for (const [k] of hv) if (!idx.packs[k]) await c.delete(url(k));
  fullFor = idx.date; autoAt = 0; lmk.ver++; route.idx = null; route.retryAt = 0;      // тепер усе в телефоні — орієнтири рейсу перерахувати
  log('info', 'орієнтири: уся Україна в телефоні — ' + idx.total + ' місць');
  bus.emit('lmk', { auto: 'done', total: idx.total, first: hv.size === 0 });
  return 'done';
}
export async function info() {
  const idx = await index(), hv = await have(), all = idx ? Object.keys(idx.packs) : [];
  let n = 0, bytes = 0; if (idx) for (const k of all) if (hv.get(k) === idx.date) { n += idx.packs[k][0]; bytes += idx.packs[k][1]; }
  return { index: idx ? { date: idx.date, total: idx.total, bytes: idx.bytes, packs: all.length, kinds: idx.kinds } : null, have: hv.size, n, bytes, busy: lmk.busy, err: lmk.err };
}
export function init() {
  setTimeout(() => { auto().catch(() => {}); }, LMK.startMs);
  setInterval(() => { auto().catch(() => {}); }, 10 * 60e3);
  addEventListener('online', () => setTimeout(() => { auto().catch(() => {}); }, 4000));
}
export const _test = { route, parsed, keysFor, packX, packY, open, reset: () => { parsed.clear(); mem.clear(); route.idx = null; route.rows = null; lmk.index = null; lmk.indexAt = 0; fullFor = ''; autoAt = 0; idxTried = 0; } };
