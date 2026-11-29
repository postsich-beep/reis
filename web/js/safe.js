// «Безпечний шлях» (1.1.40), етапи 0 і 1: де фури групи справді проїхали.
//   Етап 0 — лише в телефоні: після збереженої поїздки програма робить «виписку проїздів» — не трек, а ділянки по 300 м
//   уздовж пройденого шляху (тільки за справжнім GPS, без підміни), проїзди трудних місць із web/data/hazards.json і
//   розвороти перед ними. Без початку й кінця шляху (випадково 1,5–3 км), без зон 1 км навколо «Дім», «Робота», «Улюблені»
//   і зупинок довших за 10 хв (склади клієнтів), без швидкості й точного часу — лише місяць і клас фури. Зберігається
//   до 90 днів; «Мої проїзди» показує рівно те, що пішло б.
//   Етап 1 — група: якщо водій сам погодився на екрані «Безпечний шлях» і задано код групи, раз на добу (через 12–36 год
//   після рейсу, у випадковому порядку) виписка йде закритим каналом позначок (reports.js, шифрування — sec.js).
//   Мітка проїзду — HMAC(секрет телефона, ділянка + місяць): одна фура на ділянці за місяць рахується раз, а різні
//   ділянки однієї фури не звʼязати. Кожен телефон сам рахує «пройдено фурами групи: N».
//   Позначка «пройдено фурами» НІКОЛИ не знімає й не пом'якшує червоне попередження — лише додає рядок.
//   Надсилання за замовчуванням вимкнене (Google Play, закон 2297-VI): лише після «Беру участь».
import { bus, db, log, S } from './core.js';
import { pos } from './nav.js';
import { hz, load as loadHazards } from './roads.js';
import * as favs from './favs.js';
import { pseud } from './sec.js';
import { post, groupOn } from './reports.js';

export const SP = {
  SEG_M: 300,              // довжина ділянки
  CUT_MIN: 1500, CUT_MAX: 3000,   // скільки відрізаємо від початку й кінця шляху (випадково, щоб не вгадати справжні кінці)
  ZONE_R: 1000,            // зона навколо «Дім», «Робота», «Улюблені» й довгих зупинок
  STOP_S: 600, STOP_KMH: 3,       // довга зупинка: повільніше 3 км/год щонайменше 10 хв
  KEEP_DAYS: 90,
  HZ_TOL: 25, HZ_STEP: 15,        // проїзд трудного місця: до 25 м від його лінії, уздовж дороги
  TURN_WIN: 400, TURN_R: 800,     // розворот: напрям змінився більш ніж на 150° за 400 м шляху, трудне місце попереду до 800 м
  DELAY_MIN_H: 12, DELAY_MAX_H: 36, EVERY_H: 24, CHUNK: 25,
  CONSENT_M: 20000,        // екран згоди — після першої збереженої поїздки, довшої за 20 км
  LAT_CELL: 0.0014, LON_CELL: 0.002,   // клітинка ~150 м
  SPOOF_BEFORE: 60, SPOOF_AFTER: 300   // навколо відкинутої підробленої точки (с) GPS не віримо
};
export const sp = { ready: false, trips: [], last: 0, sent: [], grp: {} };
const K = 'safe', KG = 'safeGrp', SPOOF_LS = 'reis.spoofs';
const R = 6371008.8, D2R = Math.PI / 180;
const havP = (a, b) => { const dφ = (b[0] - a[0]) * D2R, dλ = (b[1] - a[1]) * D2R, s = Math.sin(dφ / 2) ** 2 + Math.cos(a[0] * D2R) * Math.cos(b[0] * D2R) * Math.sin(dλ / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(s))); };
const brgP = (a, b) => { const y = Math.sin((b[1] - a[1]) * D2R) * Math.cos(b[0] * D2R), x = Math.cos(a[0] * D2R) * Math.sin(b[0] * D2R) - Math.sin(a[0] * D2R) * Math.cos(b[0] * D2R) * Math.cos((b[1] - a[1]) * D2R); return (Math.atan2(y, x) / D2R + 360) % 360; };
const lerp = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
const adiff = (a, b) => { const x = ((a - b) % 360 + 360) % 360; return Math.min(x, 360 - x); };
export const rhumb = brg => Math.round(((brg % 360) + 360) % 360 / 45) % 8;
export const cellKey = (lat, lon) => Math.floor(lat / SP.LAT_CELL) + ':' + Math.floor(lon / SP.LON_CELL);
/** Клас фури: висота вниз до 0,2 м, маса — до 12 / до 20 / понад 20 т. */
export function truckCls(tr = S.truck || {}) {
  const h = Math.floor((+tr.height || 4) * 5 + 1e-6) / 5, w = +tr.weight || 20;
  return 'h' + h.toFixed(1) + '|m' + (w <= 12 ? 12 : w <= 20 ? 20 : 40);
}
const monthOf = ts => { const d = new Date(ts * 1000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
function rnd() { const b = new Uint32Array(1); crypto.getRandomValues(b); return b[0] / 4294967296; }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* ---------- трудні місця: стабільний ключ (не номер групи — він міняється з кожним оновленням даних) ---------- */
let anchors = null, anchorsFor = '';
function anchorOf(gid) {
  if (anchorsFor !== hz.date || !anchors) { anchors = new Map(); anchorsFor = hz.date; for (const q of hz.pts) if (!anchors.has(q[3])) anchors.set(q[3], q); }
  return anchors.get(gid);
}
/** Ключ трудного місця: клітинка його першої точки + вид і значення (напр. «h:35512:12345:w15»). */
export function hzKey(gid, pre = 'h') {
  const g = hz.groups[gid], q = anchorOf(gid); if (!g || !q) return null;
  return pre + ':' + cellKey(q[0], q[1]) + ':' + g[0] + String(g[1]);
}
const CELL = 0.01;
function hzNear(lat, lon, fn) {
  if (!hz.ready || !hz.grid) return;
  const ci = Math.floor(lat / CELL), cj = Math.floor(lon / CELL);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const a = hz.grid.get((ci + di) + ':' + (cj + dj)); if (a) for (const i of a) fn(hz.pts[i]); }
}
/** Номер групи трудного місця за його точкою (картка в «Рейсі» дає lat/lon першої точки, що лягла на маршрут). */
export function gidAt(lat, lon) { let g = null; hzNear(lat, lon, q => { if (g == null && q[0] === lat && q[1] === lon) g = q[3]; }); return g; }

/* ---------- чиста логіка: виписка проїздів однієї поїздки ---------- */
/** pts — точки пройденого шляху [lat, lon, t (с), v (км/год), m (0 — GPS), j (розрив)]. o: { zones: [{lat, lon, r}], spoofs: [с], cutA, cutB }.
 *  Повертає { seg: [ключі ділянок], hz: [ключі проїздів трудних місць], turn: [ключі розворотів], stops: [[lat, lon]] }. */
export function extract(pts, o = {}) {
  const out = { seg: [], hz: [], turn: [], stops: [] }, n = pts.length; if (n < 2) return out;
  const cum = new Float64Array(n); for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + (pts[i][5] ? 0 : havP(pts[i - 1], pts[i]));
  const total = cum[n - 1], cutA = o.cutA ?? SP.CUT_MIN, cutB = o.cutB ?? SP.CUT_MIN;
  // довгі зупинки: стояли (повільніше 3 км/год) щонайменше 10 хв — і між сусідніми точками, і рядом повільних точок
  for (let i = 1; i < n; i++) { const a = pts[i - 1], b = pts[i]; if (b[2] - a[2] >= SP.STOP_S && havP(a, b) < 200) out.stops.push(lerp(a, b, 0.5)); }
  for (let i = 0; i < n;) { if (pts[i][3] >= SP.STOP_KMH) { i++; continue; } let j = i; while (j + 1 < n && pts[j + 1][3] < SP.STOP_KMH && havP(pts[i], pts[j + 1]) < 200) j++; if (pts[j][2] - pts[i][2] >= SP.STOP_S) out.stops.push([pts[i][0], pts[i][1]]); i = j + 1; }
  const zones = [...(o.zones || []).filter(z => z && isFinite(z.lat) && isFinite(z.lon)).map(z => ({ lat: +z.lat, lon: +z.lon, r: z.r || SP.ZONE_R })), ...out.stops.map(p => ({ lat: p[0], lon: p[1], r: SP.ZONE_R }))];
  const inZone = p => zones.some(z => havP(p, [z.lat, z.lon]) < z.r);
  const spoofs = (o.spoofs || []).filter(isFinite);
  const spoofed = t => spoofs.some(s => t >= s - SP.SPOOF_BEFORE && t <= s + SP.SPOOF_AFTER);
  const okPt = i => pts[i][4] === 0 && !spoofed(pts[i][2]) && cum[i] >= cutA && cum[i] <= total - cutB && !inZone(pts[i]);
  // пара точок годиться, якщо обидві годяться, між ними немає розриву й на всьому відрізку немає закритої зони
  const okPair = i => {
    if (pts[i][5] || !okPt(i - 1) || !okPt(i) || pts[i][2] - pts[i - 1][2] > 900) return false;
    const L = cum[i] - cum[i - 1]; for (let d = 200; d < L; d += 200) if (inZone(lerp(pts[i - 1], pts[i], d / L))) return false;
    return true;
  };
  const segs = new Set(), passed = new Set(), turns = new Set(), heads = [];      // heads: [відстань, напрям, точка] — для розворотів
  let cur = null;
  for (let i = 1; i < n; i++) {
    if (!okPair(i)) { cur = null; continue; }
    const a = pts[i - 1], b = pts[i], L = cum[i] - cum[i - 1]; if (L < 0.5) continue;
    const brg = brgP(a, b); if (L >= 20) heads.push([cum[i - 1] + L / 2, brg, lerp(a, b, 0.5)]);
    // ділянки по 300 м: ріжемо рівно через кожні SEG_M уздовж шляху
    let off = 0;
    if (!cur) cur = { len: 0, p0: a };
    while (cur.len + (L - off) >= SP.SEG_M) {
      const f = (off + SP.SEG_M - cur.len) / L, p1 = lerp(a, b, f);
      const mid = lerp(cur.p0, p1, 0.5); segs.add('s:' + cellKey(mid[0], mid[1]) + ':' + rhumb(brgP(cur.p0, p1)));
      off += SP.SEG_M - cur.len; cur = { len: 0, p0: p1 };
    }
    cur.len += L - off;
    // трудні місця: точки вздовж відрізка кожні 15 м — чи лягають на лінію трудного місця (до 25 м, уздовж дороги)
    for (let d = 0; d <= L; d += SP.HZ_STEP) {
      const p = lerp(a, b, d / L), kx = 111320 * Math.cos(p[0] * D2R);
      hzNear(p[0], p[1], q => {
        if (passed.has(q[3])) return;
        const dy = (q[0] - p[0]) * 111320; if (dy > SP.HZ_TOL || dy < -SP.HZ_TOL) return;
        const dx = (q[1] - p[1]) * kx; if (dx * dx + dy * dy > SP.HZ_TOL * SP.HZ_TOL) return;
        const dev = adiff(q[2], brg); if (dev > 35 && dev < 145) return;           // дорога навхрест (міст над нами)
        passed.add(q[3]);
      });
    }
  }
  // розвороти: напрям за 400 м шляху змінився більш ніж на 150°; попереду (у напрямку до розвороту) трудне місце, яке так і не проїхали
  for (let i = 0, j = 0; i < heads.length; i++) {
    while (j < heads.length && heads[j][0] - heads[i][0] < SP.TURN_WIN) j++;
    for (let k = i + 1; k < j; k++) {
      if (adiff(heads[i][1], heads[k][1]) < 150) continue;
      const u = heads[i][2], hd = heads[i][1]; let best = null, bd = Infinity;
      hzNear(u[0], u[1], q => {
        if (passed.has(q[3])) return;
        const d = havP(u, q); if (d > SP.TURN_R || d >= bd) return;
        if (adiff(brgP(u, q), hd) > 45) return;                                   // місце було попереду
        const dev = adiff(q[2], hd); if (dev > 35 && dev < 145) return;            // і на тій самій дорозі
        best = q[3]; bd = d;
      });
      if (best != null) turns.add(best);
      i = k; break;
    }
  }
  out.seg = [...segs];
  for (const g of passed) { const k = hzKey(g); if (k) out.hz.push(k); }
  for (const g of turns) { const k = hzKey(g, 'r'); if (k) out.turn.push(k); }
  return out;
}

/* ---------- сховище ---------- */
let saveT = 0, grpT = 0;
const persist = () => { clearTimeout(saveT); saveT = setTimeout(() => db.set('kv', K, { v: 1, trips: sp.trips, last: sp.last, sent: sp.sent }), 200); };
const persistGrp = () => { clearTimeout(grpT); grpT = setTimeout(() => db.set('kv', KG, sp.grp), 1000); };
function prune(now = Date.now()) {
  const lim = now - SP.KEEP_DAYS * 864e5;
  sp.trips = sp.trips.filter(t => t.at >= lim); sp.sent = sp.sent.filter(x => x.t >= lim);
  for (const [s, hs] of Object.entries(sp.grp)) { for (const [h, t] of Object.entries(hs)) if (t < lim) delete hs[h]; if (!Object.keys(hs).length) delete sp.grp[s]; }
}
let spoofs = [];
try { const v = JSON.parse(localStorage.getItem(SPOOF_LS) || '[]'); if (Array.isArray(v)) spoofs = v.filter(isFinite); } catch (_) {}
let lastSpoof = 0;
function onPos() {
  if (!pos.spoofAt || pos.spoofAt === lastSpoof) return;
  lastSpoof = pos.spoofAt; const s = Math.round(pos.spoofAt / 1000);
  if (spoofs[spoofs.length - 1] === s) return;
  spoofs.push(s); while (spoofs.length > 500) spoofs.shift();
  try { localStorage.setItem(SPOOF_LS, JSON.stringify(spoofs)); } catch (_) {}
}
const zonesNow = () => [S.home, S.work, ...favs.list()].filter(z => z && isFinite(z.lat) && isFinite(z.lon)).map(z => ({ lat: z.lat, lon: z.lon, r: SP.ZONE_R }));

/** Поїздку збережено в архів — робимо виписку проїздів (якщо «Готувати мої проїзди» увімкнено). */
export async function onSaved(p) {
  if (!p || !Array.isArray(p.pts) || p.sim || S.safePrep === false || S.vehicle === 'auto') return null;
  if (sp.trips.some(t => t.id === p.id)) return null;
  await loadHazards().catch(() => {});
  const cutA = SP.CUT_MIN + rnd() * (SP.CUT_MAX - SP.CUT_MIN), cutB = SP.CUT_MIN + rnd() * (SP.CUT_MAX - SP.CUT_MIN);
  const x = extract(p.pts, { zones: zonesNow(), spoofs, cutA, cutB });
  const items = [...x.seg, ...x.hz, ...x.turn];
  const tEnd = p.pts[p.pts.length - 1][2] || Math.round(Date.now() / 1000);
  const now = Date.now(), tr = { id: p.id, at: now, m: monthOf(tEnd), cls: truckCls(), items, n: { seg: x.seg.length, hz: x.hz.length, turn: x.turn.length },
    due: now + (SP.DELAY_MIN_H + rnd() * (SP.DELAY_MAX_H - SP.DELAY_MIN_H)) * 3600e3, sent: 0, skip: false };
  sp.trips.push(tr); prune(); persist(); bus.emit('safe', sp);
  log('info', `мої проїзди: ділянок ${x.seg.length}, трудних місць ${x.hz.length}, розворотів ${x.turn.length}`);
  return tr;
}
/** Рівно те, що пішло б із цього рейсу (без шифру): [{ s, m, c, h }]. */
export async function payload(tr) { return Promise.all(tr.items.map(async s => ({ s, m: tr.m, c: tr.cls, h: await pseud('sp|' + s + '|' + tr.m) }))); }

/* ---------- етап 1: група ---------- */
export const consented = () => !!(S.safeConsent && S.safeConsent.at) && S.safeSend === true;
export const canSend = () => consented() && S.safePrep !== false && groupOn() && navigator.onLine !== false;
let sending = false;
/** Надіслати групі виписки, яким уже час (через 12–36 год після рейсу), — не частіше ніж раз на добу. force — для перевірки на стенді. */
export async function sendDue(force = false) {
  if (sending || !canSend()) return 0;
  const now = Date.now();
  if (!force && now - sp.last < SP.EVERY_H * 3600e3) return 0;
  const due = sp.trips.filter(t => !t.sent && !t.skip && (force || t.due <= now)); if (!due.length) return 0;
  sending = true;
  try {
    const seen = new Set(), list = [];
    for (const tr of due) for (const x of await payload(tr)) { const k = x.s + '|' + x.m; if (!seen.has(k)) { seen.add(k); list.push(x); } }
    shuffle(list);
    for (let i = 0; i < list.length; i += SP.CHUNK) if (!await post({ k: 'sp', l: list.slice(i, i + SP.CHUNK) })) throw new Error('немає каналу');
    for (const tr of due) tr.sent = now;
    sp.last = now;
    for (const x of list) { sp.sent.push({ s: x.s, h: x.h, t: now }); (sp.grp[x.s] ||= {})[x.h] = now; }
    persist(); persistGrp(); bus.emit('safe', sp);
    log('info', `безпечний шлях: надіслано групі ${list.length} проїздів`);
    return list.length;
  } catch (e) { log('warn', 'безпечний шлях: не надіслалось — ' + e.message); return 0; }
  finally { sending = false; }
}
const okItem = x => x && typeof x.s === 'string' && x.s.length <= 48 && /^[shr]:-?\d+:-?\d+:[\w.]{1,8}$/.test(x.s) && typeof x.h === 'string' && /^[\w-]{8,24}$/.test(x.h);
function onGroup({ r, at }) {
  if (!Array.isArray(r.l)) return;
  let n = 0;
  for (const x of r.l.slice(0, 200)) {
    if (!okItem(x)) continue;
    if (r.k === 'sp') { if (x.m && !/^\d{4}-\d{2}$/.test(x.m)) continue; const hs = (sp.grp[x.s] ||= {}); if (!hs[x.h]) n++; hs[x.h] = Math.min(at, Date.now()); }
    else if (r.k === 'spx' && sp.grp[x.s] && sp.grp[x.s][x.h]) { delete sp.grp[x.s][x.h]; if (!Object.keys(sp.grp[x.s]).length) delete sp.grp[x.s]; n++; }
  }
  if (n) { persistGrp(); bus.emit('safe', sp); }
}
/** Скільки різних фур групи проїхало (за 90 днів). */
export const groupCount = key => key && sp.grp[key] ? Object.keys(sp.grp[key]).length : 0;
/** Скільки моїх рейсів (за 90 днів) мають цей проїзд. */
export const ownCount = key => key ? sp.trips.filter(t => t.items.includes(key)).length : 0;
/** Для картки трудного місця: { mine, group, turned } або null (даних немає). */
export function hzInfo(x) {
  if (!x || !hz.ready || !sp.ready) return null;
  const gid = gidAt(x.lat, x.lon); if (gid == null) return null;
  const k = hzKey(gid), rk = hzKey(gid, 'r');
  const o = { mine: ownCount(k), group: groupCount(k), turned: groupCount(rk) };
  return o.mine || o.group || o.turned ? o : null;
}

/* ---------- згода, відкликання, видалення ---------- */
export function consent() { S.safeConsent = { v: 1, at: Date.now() }; S.safeSend = true; S.safeAsked = Date.now(); bus.emit('safe', sp); setTimeout(() => sendDue(), 5000); }
export function decline() { S.safeAsked = Date.now(); }
/** «Надсилати» вимкнули — згоду відкликано одним дотиком; виписки лишаються в телефоні, поки їх не видалять. */
export function revoke() { S.safeSend = false; S.safeConsent = null; bus.emit('safe', sp); }
export function skipTrip(id, on = true) { const t = sp.trips.find(x => x.id === id); if (!t) return false; t.skip = !!on; persist(); bus.emit('safe', sp); return true; }
/** «Видалити мої дані»: усе своє з телефона; те, що вже пішло групі, — просимо телефони групи прибрати (k: spx). */
export async function wipe() {
  const sent = sp.sent.slice();
  if (sent.length && groupOn()) {
    try { for (let i = 0; i < sent.length; i += SP.CHUNK * 2) await post({ k: 'spx', l: sent.slice(i, i + SP.CHUNK * 2).map(x => ({ s: x.s, h: x.h })) }); }
    catch (e) { log('warn', 'безпечний шлях: прохання видалити не пішло — ' + e.message); }
  }
  for (const x of sent) if (sp.grp[x.s]) { delete sp.grp[x.s][x.h]; if (!Object.keys(sp.grp[x.s]).length) delete sp.grp[x.s]; }
  sp.trips = []; sp.sent = []; sp.last = 0; spoofs = [];
  try { localStorage.removeItem(SPOOF_LS); } catch (_) {}
  await db.set('kv', K, { v: 1, trips: [], last: 0, sent: [] }); persistGrp();
  bus.emit('safe', sp);
  return sent.length;
}

export function init() {
  Promise.all([db.get('kv', K), db.get('kv', KG)]).then(([s, gr]) => {
    if (s && Array.isArray(s.trips)) { sp.trips = s.trips; sp.last = +s.last || 0; sp.sent = Array.isArray(s.sent) ? s.sent : []; }
    if (gr && typeof gr === 'object') sp.grp = gr;
    prune(); sp.ready = true; bus.emit('safe', sp);
  }).catch(() => { sp.ready = true; });
  bus.on('pos', onPos);
  bus.on('journeySaved', p => {
    onSaved(p).catch(e => log('warn', 'мої проїзди: ' + e.message));
    if (p && !p.sim && p.st && p.st.dist >= SP.CONSENT_M && S.safePrep !== false && !S.safeAsked && !consented()) bus.emit('safeAsk');
  });
  bus.on('safeMsg', onGroup);
  bus.on('settings', k => { if (k === 'repKey' || k === 'safeSend') setTimeout(() => sendDue(), 5000); });
  window.addEventListener('online', () => setTimeout(() => sendDue(), 20000));
  setTimeout(() => sendDue(), 30000);
  setInterval(() => { prune(); sendDue(); }, 10 * 60000);
}
