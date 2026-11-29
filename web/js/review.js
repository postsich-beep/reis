// (п. 58, 29.11 — просьба власника) «Огляд рейсу»: розібрати рейс спокійно, без поїздки.
//
// Власник: «подумай, може бути ще режим зробити… без їзди… просто подивитись, не в рейс, а подивитись, особливо якщо це на
// планшеті, де більший екран, щоб можна було проаналізувати». Водій порівнює варіанти на планшеті (сторінка ≈1000×540 набік).
//
// Що на екрані:
//  • карта з усім рейсом і список уздовж шляху по порядку — відстань від старту й плановий час: контрольні повороти (ті самі, що
//    без GPS: drpf.controlPoints), обмеження для фури з довідника проблемних місць (roads.js; «впритул» — окремо), «ворота» й
//    головні дороги (ділянки з номерами М/Н/Р/Е), перевірені місця біля траси, стоянки й АЗС із загальної бази (без слів «для фур» —
//    рішення 1.1.22), «перерва приблизно тут» (де за плановим часом закінчаться 4,5 год за кермом; лічильник — poi.js), спека й
//    тривоги — лише якщо програма вже знає їх для рейсу (нових запитів не робимо);
//  • дотик до рядка — карта туди; «попереднє / наступне»; згори зведення: км, час, «обмежень: N», габарити фури з налаштувань;
//  • «Прогнати» — позначка їде вздовж рейсу з прискоренням ×20…×200, список підсвічує, де вона; без голосу й без ведення;
//  • «Фініш згори» — знімок із супутника біля фінішу (де в'їзд на склад); без інтернету — схема й підказка;
//  • планшет і будь-який екран набік — список колонкою праворуч (≈38 % ширини), карта ліворуч; телефон — шторка знизу, карта згори.
//    Вихід — та сама жовта галочка «Готово» праворуч унизу (рішення 25.11); «Поїхали» починає рейс.
// У мережу огляд сам нічого не шле: лише те, що вже є в телефоні для рейсу (довідники — файли застосунку). Квадрати карти — як і на
// будь-якому перегляді карти; знімки супутника — лише після дотику до «Фініш згори».
import { bus, log, S, fmtDist, fmtDur, fmtClock, RouteIndex, clamp } from './core.js';
import * as P from './platform.js';
import * as mapM from './map.js';
import { g } from './guide.js';
import { hz, load as loadHazards, hazardsAlong, hazardText, kyivOnRoute, indexOf as indexOfRoute } from './roads.js';
import { heatApplies } from './weather.js';
import { headingProfile, controlPoints } from './drpf.js';
import { vp, txt as vpTxt, onMap as vpOnMap } from './vplaces.js';
import { sdb, alongRoute, F, brandOf, score as dbScore } from './stopsdb.js';
import { poi } from './poi.js';
import { feed } from './feed.js';
import { oblastName } from './route.js';
import * as places from './places.js';
import { $, ICON, esc, toast, closePanel, currentPanel } from './ui_base.js';
import { ptTag } from './pticons.js';
import { t } from './i18n.js';

/** Значок «Огляд» (око) — на шторці вибору маршруту, у «Деталях» і в «Архіві рейсів». */
export const RV_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3.2"/></svg>';
export const RV = { SPEEDS: [20, 50, 100, 200], SPEED0: 50, DRIVE_S: 4.5 * 3600, BREAK_NEAR_M: 30000, BREAK_OFF_M: 3000, VP_OFF_M: 3000, FUEL_OFF_M: 300, PARK_OFF_M: 800, FUEL_WIN_M: 25000, PARK_WIN_M: 5000, ROAD_MIN_M: 1500 };
/** Стан огляду (для перевірок — window.__app.review.rv). */
export const rv = { open: false, trip: null, route: null, idx: null, tp: null, cps: null, items: [], cur: -1, filter: 'all', from: '', opts: null, tall: false, sat: false, run: null, stats: null };
export const rvIsOpen = () => rv.open;

/* ---------- плановий час уздовж рейсу ---------- */
// Вузли [відстань, час] — кінці маневрів (час маневру — той, що на картці варіанта: для фури з обмежувачем — truckTime у route.js).
// Сума підганяється під route.time, тож «Прогнати» доїжджає до фінішу рівно за плановий час рейсу.
function timeProfile(route, idx) {
  const D = [0], T = [0], total = route.time > 0 ? route.time : idx.total / 18;
  let tt = 0;
  for (const m of route.mans || []) {
    const i0 = clamp(m.i0 | 0, 0, idx.c.length - 1), i1 = clamp(m.i1 | 0, 0, idx.c.length - 1); if (i1 <= i0) continue;
    const d1 = idx.cum[i1], d0 = Math.max(idx.cum[i0], D[D.length - 1]); if (d1 <= D[D.length - 1] + 1) continue;
    tt += m.time > 0 ? m.time * (d1 - d0) / Math.max(1, idx.cum[i1] - idx.cum[i0]) : (d1 - d0) / 18;
    D.push(d1); T.push(tt);
  }
  if (tt <= 0 || D.length < 2) return { D: [0, idx.total], T: [0, total], total };
  if (D[D.length - 1] < idx.total - 1) { tt += (idx.total - D[D.length - 1]) / Math.max(1, D[D.length - 1]) * tt; D.push(idx.total); T.push(tt); }
  const k = total / tt; for (let i = 0; i < T.length; i++) T[i] *= k;
  return { D, T, total };
}
const lerpIn = (X, Y, x) => {
  if (x <= X[0]) return Y[0]; const n = X.length - 1; if (x >= X[n]) return Y[n];
  let lo = 0, hi = n; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (X[m] <= x) lo = m; else hi = m; }
  const f = X[hi] > X[lo] ? (x - X[lo]) / (X[hi] - X[lo]) : 0; return Y[lo] + (Y[hi] - Y[lo]) * f;
};
export const timeAt = d => rv.tp ? lerpIn(rv.tp.D, rv.tp.T, d) : 0;
export const distAt = s => rv.tp ? lerpIn(rv.tp.T, rv.tp.D, s) : 0;
const hm = s => { const m = Math.round(Math.max(0, s) / 60); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
const num1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');
const numT = v => String(Math.round(v * 10) / 10).replace('.', ',');

/* ---------- що лежить уздовж рейсу ---------- */
const GROUP = { start: '', finish: '', turn: 'turn', limit: 'lim', tight: 'lim', warn: 'lim', kyiv: 'lim', road: 'road', gate: 'road', vp: 'place', stop: 'place', brk: 'place', wx: 'lim', air: 'lim' };   // спека й тривоги — теж «на що зважати»
const DOT = { start: '#2f9e62', finish: '#e5484d', turnred: '#a3162a', turnyellow: '#f6bd16', limit: '#e5484d', tight: '#f5a300', warn: '#e0a800', kyiv: '#f5a300', road: '#2f6bff', gate: '#2f9e62', vp: '#7c3aed', stop: '#5a6470', brk: '#e07b00', wx: '#0891b2', air: '#e0a800' };
const REF = /^\s*([МНРЕMHPE])\s*-?\s*(\d{1,3}(?:-\d{2})?)\s*$/i;
function refOf(streets) {
  let best = null;
  for (const s of streets || []) {
    const m = String(s).match(REF); if (!m) continue;
    const L = m[1].toUpperCase().replace('M', 'М').replace('H', 'Н').replace('P', 'Р').replace('E', 'Е'), ref = L + '-' + m[2].padStart(2, '0');
    if (!best || (best[0] === 'Е' && L !== 'Е')) best = ref;            // національний номер — першим (М-06, а не Е40)
  }
  return best;
}
/** Головні дороги рейсу: ділянки з номером (сусідні маневри тієї самої траси — одна ділянка). */
function roadSegs(route, idx) {
  const out = []; let cur = null;
  for (const m of route.mans || []) {
    const i0 = clamp(m.i0 | 0, 0, idx.c.length - 1), i1 = clamp(m.i1 | 0, 0, idx.c.length - 1); if (i1 <= i0) continue;
    const ref = refOf(m.streets); if (!ref) continue;
    const d0 = idx.cum[i0], d1 = idx.cum[i1];
    if (cur && cur.ref === ref && d0 - cur.d1 < 3000) { cur.d1 = d1; continue; }
    cur = { ref, d0, d1 }; out.push(cur);
  }
  return out.filter(s => s.d1 - s.d0 >= RV.ROAD_MIN_M);
}
/** Рейс для фури: «суворо» або «як Google»; «Легкова» — ні (обмежень для фур не рахуємо — як на картках варіантів). */
const truckTrip = tr => S.vehicle !== 'auto' && !!tr && (tr.costing !== 'auto' || !!tr.free);
const at = d => { const p = rv.idx.at(clamp(d, 0, rv.idx.total)); return { lat: p.lat, lon: p.lon }; };
function manNear(route, d, tol = 250) {
  let best = null, bd = tol;
  for (const m of route.mans || []) { const i0 = clamp(m.i0 | 0, 0, rv.idx.c.length - 1), dd = Math.abs(rv.idx.cum[i0] - d); if (dd < bd && m.type !== 4 && m.ins) { bd = dd; best = m; } }
  return best;
}
// загальна назва місця з бази: «для фур» не пишемо (рішення 1.1.22) — назва з карти «Стоянка для фур» стає просто видом місця
const truckWord = /фур|вантаж|грузов|truck|hgv|тир\b/i;
function stopRow(x) {
  const [, , ty, f, name, , info] = x.r, fa = (info && info.fa) || [];
  const kind = ty === 'f' ? t('stop_fuel') : ty === 's' ? t(info && info.k === 'ra' ? 'stop_rest' : 'stop_services') : ty === 'm' ? t('stop_motel') : t('stop_parking');
  const title = ty === 'f' ? brandOf(name) : (name && !truckWord.test(name) ? name : kind);
  const feats = [f & F.SHOWER && t('f_shower'), f & F.FOOD && t('f_food'), (f & F.WC || fa.includes('wc')) && t('f_wc'), f & F.H24 && '24/7'].filter(Boolean);
  return { k: 'stop', d: x.d, lat: x.r[0], lon: x.r[1], ty, title, sub: [title !== kind ? kind : '', ...feats, x.off > 150 ? t('rvOff', fmtDist(x.off)) : ''].filter(Boolean).join(' · ') };
}
// найкращі з кожного «вікна» (АЗС — одна на 25 км, стоянка чи зона сервісу — одна на 5 км): список не тоне в сотні заправок
function thin(list, win) {
  const best = new Map();
  for (const x of list) { const k = Math.floor(x.d / win), b = best.get(k), s = dbScore(x.r) * 1000 - x.off; if (!b || s > b.s) best.set(k, { x, s }); }
  return [...best.values()].map(v => v.x).sort((a, b) => a.d - b.d);
}
function vpAlong(idx) {
  if (!vp.ready) return [];
  const out = [];
  for (const p of vp.list) { if (!vpOnMap(p)) continue; const l = idx.locate(p, null); if (l && l.off <= RV.VP_OFF_M) out.push({ p, d: l.d, off: l.off }); }
  return out.sort((a, b) => a.d - b.d);
}
const CLS = { motorway: 'rvCls_motorway', trunk: 'rvCls_trunk', primary: 'rvCls_primary', secondary: 'rvCls_secondary', tertiary: 'rvCls_tertiary' };
// Скільки вже за кермом без перерви 45 хв: лічильник poi.js (оновлюється, коли є положення); без GPS — його ж запис у телефоні
function drivenNow() {
  let d = poi.drive || 0;
  try { const s = JSON.parse(localStorage.getItem('reis.drive') || 'null'); if (s && Date.now() - s.t < 45 * 60000 && (s.stand || 0) < 45 * 60) d = Math.max(d, +s.drive || 0); } catch (_) {}
  return d;
}
export function buildItems(trip, route) {
  const idx = rv.idx, total = idx.total, items = [], truck = truckTrip(trip);
  items.push({ k: 'start', d: 0, ...at(0), title: trip.a && trip.a.label || t('rvStart'), sub: t('rvStart') });
  // контрольні повороти — ті самі, що на карті без GPS
  if (!rv.cps) rv.cps = controlPoints(headingProfile(idx));          // рахуємо раз на огляд: на рейсі в 1000 км це десятки мілісекунд
  for (const c of rv.cps) {
    const m = manNear(route, c.d), side = t(c.ang > 0 ? 'cpRight' : 'cpLeft');
    const title = c.sgn === 0 ? t('rvTurnComplex') : t(c.cls === 'red' ? 'cpRed' : 'cpYellow', side);
    items.push({ k: 'turn', lvl: c.cls, d: c.d, ...at(c.d), ang: c.ang, sgn: c.sgn, title: title[0].toUpperCase() + title.slice(1), sub: [m ? m.ins.replace(/\.$/, '') : '', Math.abs(c.ang) + '°'].filter(Boolean).join(' · ') });
  }
  // обмеження для фури: червоні — не проїде або заборонено; «впритул» — висота із запасом 0,1–0,3 м; решта жовтих — увага
  let red = 0, tight = 0;
  if (truck && hz.ready) for (const x of hazardsAlong(route)) {
    const tx = hazardText(x), k = x.level === 'red' ? 'limit' : x.kind === 'h' ? 'tight' : 'warn';
    if (k === 'limit') red++; else if (k === 'tight') tight++;
    const sub = [x.name, k === 'tight' ? t('hzYourGap', num1(+((S.truck || {}).height) || 4), Math.max(0, Math.round((x.value - ((+(S.truck || {}).height) || 4)) * 100))) : tx.sub].filter(Boolean).join(' · ');
    items.push({ k, d: x.d0, lat: x.lat, lon: x.lon, tag: tx.tag, hk: x.kind, title: k === 'tight' ? t('hzCardTight', num1(x.value)) : tx.title, sub });
  }
  if (truck) {
    const ky = kyivOnRoute(route, 0, d => Date.now() + timeAt(d) * 1000);
    if (ky && !ky.inside) items.push({ k: 'kyiv', d: ky.d, ...at(ky.d), title: t(ky.rush ? 'kyivRush' : 'kyivOk', fmtClock(ky.when)), sub: t('kyivRule') });
  }
  // головні дороги й «ворота»
  for (const s of roadSegs(route, idx)) items.push({ k: 'road', d: s.d0, ...at(s.d0), ref: s.ref, title: s.ref, sub: t('rvRoadSub', fmtDist(s.d1 - s.d0)) });
  const G = route.gate;
  if (G && G.cls && Array.isArray(G.p)) { const l = idx.locate({ lat: G.p[0], lon: G.p[1] }, null); if (l) items.push({ k: 'gate', d: l.d, lat: l.lat, lon: l.lon, title: t(G.end === 'a' ? 'rvGateA' : 'rvGateB'), sub: t('rvGateSub', t(CLS[G.cls] || 'rvCls_tertiary')) }); }
  // перевірені місця біля траси
  const vps = vpAlong(idx);
  for (const x of vps) items.push({ k: 'vp', d: x.d, lat: x.p.lat, lon: x.p.lon, id: x.p.id, title: x.p.name, sub: [t('rvVp'), t('vpKind_' + (x.p.kind || 'food')), x.off > 150 ? t('rvOff', fmtDist(x.off)) : ''].filter(Boolean).join(' · ') });
  // стоянки й АЗС із загальної бази
  if (sdb.ready) {
    for (const x of thin(alongRoute(idx, ['p', 's'], RV.PARK_OFF_M), RV.PARK_WIN_M)) items.push(stopRow(x));
    for (const x of thin(alongRoute(idx, ['f'], RV.FUEL_OFF_M), RV.FUEL_WIN_M)) items.push(stopRow(x));
  }
  // перерва: де за плановим часом закінчаться 4,5 год за кермом (з урахуванням уже проїханого — лічильник у poi.js), далі — кожні 4,5 год
  const tot = rv.tp.total, driven = Math.max(0, Math.min(RV.DRIVE_S - 60, drivenNow()));
  let brkN = 0;
  for (let s = RV.DRIVE_S - driven; s < tot - 300 && brkN < 6; s += RV.DRIVE_S, brkN++) {
    const d = distAt(s), p = at(d), near = vps.filter(x => Math.abs(x.d - d) <= RV.BREAK_NEAR_M && x.off <= RV.BREAK_OFF_M).sort((a, b) => Math.abs(a.d - d) - Math.abs(b.d - d)).slice(0, 3);
    const town = places.nearest(p.lat, p.lon);
    const sub = [t('rvBreakSub', fmtClock(new Date(Date.now() + s * 1000))) + (brkN === 0 && driven > 300 ? ' ' + t('rvBreakDriven', fmtDur(driven)) : ''), town ? t('rvNear', town) : ''].filter(Boolean).join(' · ');
    items.push({ k: 'brk', d, ...p, title: t('rvBreak'), sub, near: near.map(x => ({ id: x.p.id, name: x.p.name, rel: Math.abs(x.d - d) < 500 ? t('rvRelHere') : t(x.d < d ? 'rvRelBefore' : 'rvRelAfter', fmtDist(Math.abs(x.d - d))) })) });
  }
  // спека й тривоги — лише те, що програма вже знає для цього рейсу
  const h = route.heat && route.heat.first;
  if (truck && h && heatApplies()) items.push({ k: 'wx', d: h.d, ...at(h.d), title: t('heatTitle', Math.round(route.heat.maxT), fmtClock(new Date(h.when))), sub: [h.town, t('heatRule')].filter(Boolean).join(' · ') });
  for (const it of feed.items || []) {
    if (it.src !== 'wx' || it.lat == null || Date.now() - (it.time || 0) > 3 * 3600e3) continue;
    const l = idx.locate({ lat: it.lat, lon: it.lon }, null); if (!l || l.off > 3000) continue;
    items.push({ k: 'wx', d: l.d, lat: it.lat, lon: it.lon, title: String(it.sum || it.text || '').replace(/\s+/g, ' ').slice(0, 90), sub: it.locName || '' });
  }
  for (const r of trip.regions || []) if (feed.air && feed.air[r.id]) items.push({ k: 'air', d: r.d || 0, ...at(r.d || 0), title: t('airOn', oblastName(r.id)).replace(/\.$/, ''), sub: t('rvAirSub') });
  items.push({ k: 'finish', d: total, ...at(total), title: trip.b && trip.b.label || t('rvFinish'), sub: t('rvFinish') });
  const ord = { start: 0, finish: 2 };
  items.sort((a, b) => (ord[a.k] ?? 1) - (ord[b.k] ?? 1) || a.d - b.d);
  items.forEach((x, i) => { x.i = i; x.t = timeAt(x.d); x.key = x.k + ':' + Math.round(x.d); });
  rv.stats = { red, tight, turns: items.filter(x => x.k === 'turn').length, brk: brkN, hz: hz.ready, truck };
  return items;
}

/* ---------- розкладка ---------- */
const side = () => innerWidth > innerHeight;                  // планшет чи телефон набік — колонка праворуч; інакше шторка знизу
function box() { let b = $('rv'); if (!b) { b = document.createElement('section'); b.id = 'rv'; b.setAttribute('role', 'dialog'); b.hidden = true; document.body.appendChild(b); b.addEventListener('click', onClick); } return b; }
/** Вільна частина карти (екранні координати): поза колонкою чи шторкою й кнопками масштабу. */
function freeRect() {
  const b = $('rv'), r = b && !b.hidden ? b.getBoundingClientRect() : null, W = innerWidth, H = innerHeight;
  const st = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--st')) || 0;
  if (!r) return { l: 0, t: 0, r: W, b: H };
  return side() ? { l: 0, t: st, r: Math.max(120, r.left - 66), b: H } : { l: 0, t: st, r: W - 62, b: Math.max(120, r.top) };
}
const hold = () => { mapM.view.follow = false; mapM.view.lastTouch = Date.now() + 3600e3; bus.emit('view', mapM.view); };
function offsetFor(fr) { const W = innerWidth, H = innerHeight; return [Math.round((fr.l + fr.r) / 2 - W / 2), Math.round((fr.t + fr.b) / 2 - H / 2)]; }
export function fitAll() {
  const m = mapM.map; if (!m || !rv.open || !rv.route) return;
  const fr = freeRect(), W = innerWidth, H = innerHeight, cs = rv.route.coords, b = new maplibregl.LngLatBounds(), step = Math.max(1, Math.floor(cs.length / 300));
  for (let i = 0; i < cs.length; i += step) b.extend([cs[i][1], cs[i][0]]); b.extend([cs[cs.length - 1][1], cs[cs.length - 1][0]]);
  hold(); try { m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); } catch (_) {}
  let pad = { top: fr.t + 58, bottom: H - fr.b + 26, left: fr.l + 30, right: W - fr.r + 26 };          // згори — запас на шпильку фінішу
  const fx = W - pad.left - pad.right, fy = H - pad.top - pad.bottom;
  if (fx < 80 || fy < 80) pad = { top: 10, bottom: 10, left: 10, right: 10 };
  m.fitBounds(b, { padding: pad, bearing: 0, pitch: 0, duration: 500, maxZoom: 15 });
}
function flyItem(it) {
  const m = mapM.map; if (!m || !it) return;
  const z = { turn: 16.4, limit: 16, tight: 16.4, warn: 15, kyiv: 11, road: 13, gate: 15.5, vp: 15.5, stop: 15.5, brk: 12.5, wx: 12, air: 9.5, start: 15, finish: 16 }[it.k] || 14;
  hold(); try { m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); } catch (_) {}
  m.easeTo({ center: [it.lon, it.lat], zoom: z, bearing: 0, pitch: 0, duration: 600, offset: offsetFor(freeRect()) });
}

/* ---------- на карті: точки списку, вибрана, позначка «Прогнати», знімок супутника ---------- */
let selMk = null, runMk = null, mapHooked = false;
function geo() {
  return { type: 'FeatureCollection', features: shown().filter(x => x.k !== 'start' && x.k !== 'finish').map(x => ({ type: 'Feature', properties: { i: x.i, c: DOT[x.k === 'turn' ? 'turn' + x.lvl : x.k] || '#5a6470', s: x.k === 'turn' ? 0 : 1 }, geometry: { type: 'Point', coordinates: [x.lon, x.lat] } })) };
}
let layT = 0, layN = 0;
function layersOn() {
  const m = mapM.map; clearTimeout(layT); if (!m || !rv.open) return;
  // стиль карти саме довантажує джерела (щойно змінили лінії рейсу) — пробуємо ще раз за мить, а не чекаємо наступної події карти
  const later = () => { if (++layN < 40) layT = setTimeout(layersOn, 250); };
  try {
    if (!m.getSource('route')) { later(); return; }
    if (!m.getSource('rv-pts')) m.addSource('rv-pts', { type: 'geojson', data: geo() }); else m.getSource('rv-pts').setData(geo());
    if (!m.getLayer('rv-dot')) m.addLayer({ id: 'rv-dot', type: 'circle', source: 'rv-pts', paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, ['case', ['==', ['get', 's'], 1], 4, 2.6], 12, ['case', ['==', ['get', 's'], 1], 7, 5], 16, ['case', ['==', ['get', 's'], 1], 10, 8]],
      'circle-color': ['get', 'c'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 7, 1, 13, 2.2], 'circle-opacity': 0.96 } });
    if (rv.sat && !m.getLayer('rv-sat') && !m.getLayer('reis-sat')) satLayer(true);
    layN = 0;
  } catch (e) { if (layN === 5) log('warn', 'огляд: шари карти — ' + e.message); later(); }
  if (!mapHooked) {
    mapHooked = true;
    m.on('styledata', () => { if (rv.open && m.isStyleLoaded() && m.getSource('route') && !m.getSource('rv-pts')) layersOn(); });
    m.on('click', 'rv-dot', e => { const f = e.features && e.features[0]; if (f && rv.open) select(+f.properties.i, { scroll: true }); });
  }
}
function layersOff() {
  const m = mapM.map; clearTimeout(layT); layN = 0; if (!m) return;
  try { if (m.getLayer('rv-dot')) m.removeLayer('rv-dot'); if (m.getSource('rv-pts')) m.removeSource('rv-pts'); } catch (_) {}
  satLayer(false);
  if (selMk) { selMk.remove(); selMk = null; } if (runMk) { runMk.remove(); runMk = null; }
}
function markSel(it) {
  if (!mapM.map) return;
  if (!it) { if (selMk) { selMk.remove(); selMk = null; } return; }
  if (!selMk) { const el = document.createElement('div'); el.className = 'rvm-sel'; el.innerHTML = '<i></i>'; selMk = new maplibregl.Marker({ element: el }); }
  selMk.getElement().dataset.k = it.k; selMk.setLngLat([it.lon, it.lat]).addTo(mapM.map);
}
// Знімок супутника лише на час огляду фінішу — вибір типу карти водія (S.mapType) не чіпаємо
function satLayer(on) {
  const m = mapM.map; if (!m) return false;
  try {
    if (on) {
      if (m.getLayer('reis-sat')) return true;                    // водій і так дивиться супутник
      if (!m.getSource('rv-sat')) m.addSource('rv-sat', { type: 'raster', tiles: [S.satUrl || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 18, attribution: mapM.SAT_ATTR });
      const before = ['rough-dot', 'route-alts-case'].find(id => m.getLayer(id));
      if (!m.getLayer('rv-sat')) m.addLayer({ id: 'rv-sat', type: 'raster', source: 'rv-sat', paint: { 'raster-fade-duration': 150 } }, before);
      document.body.classList.add('rv-sat'); return true;
    }
    if (m.getLayer('rv-sat')) m.removeLayer('rv-sat'); if (m.getSource('rv-sat')) m.removeSource('rv-sat');
  } catch (e) { log('warn', 'огляд: супутник — ' + e.message); }
  document.body.classList.remove('rv-sat'); return false;
}
function satOff() { if (!rv.sat) return; rv.sat = false; satLayer(false); toolsSync(); }

/* ---------- вигляд ---------- */
const FILTERS = ['all', 'lim', 'turn', 'road', 'place'];
const shown = () => rv.items.filter(x => rv.filter === 'all' || x.k === 'start' || x.k === 'finish' || GROUP[x.k] === rv.filter);
const PIC = {
  f: '<path d="M5.5 20V5.6A1.6 1.6 0 0 1 7.1 4h4.8a1.6 1.6 0 0 1 1.6 1.6V20"/><path d="M4 20h11"/><path d="M7.6 7.4h3.8v3.2H7.6z" fill="#fff" stroke="none"/><path d="M13.5 11.2h1.3a1.5 1.5 0 0 1 1.5 1.5v3.8a1.5 1.5 0 0 0 3 0V8.6L17 6.2"/>',
  p: '<path d="M8.2 20.2V4h4.9a4.6 4.6 0 0 1 0 9.2H8.2" stroke-width="2.8"/>',
  turn: '<path d="M7 20v-7.5A4.5 4.5 0 0 1 11.5 8H18"/><path d="m14.5 4.5 3.5 3.5-3.5 3.5"/>',
  round: '<circle cx="12" cy="10" r="4.2"/><path d="M12 14.2V21M15 7l3.5-3.5"/><path d="M14.6 3.5h3.9v3.9"/>',
  road: '<path d="M8 21 10 3M16 21 14 3M12 6.5v2.2M12 12v2.2M12 17.5v2.2"/>',
  gate: '<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.2 5.2l1.8 1.8M17 17l1.8 1.8M5.2 18.8 7 17M17 7l1.8-1.8"/>',
  air: '<path d="M12 3.5 21 19H3Z"/><path d="M12 9.5v4.5M12 16.8v.01"/>'
};
const pic = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
function icoHtml(x) {
  switch (x.k) {
    case 'start': return ptTag('a', 'rv-ic pt');
    case 'finish': return ptTag('b', 'rv-ic pt');
    case 'turn': return `<i class="rv-ic turn ${x.lvl}">${x.sgn === 0 ? pic(PIC.round) : pic(PIC.turn, x.ang < 0 ? ' style="transform:scaleX(-1)"' : '')}</i>`;
    case 'limit': case 'tight': case 'warn': return `<i class="rv-ic hz ${x.k}">${esc(x.tag || '!')}</i>`;
    case 'kyiv': return '<i class="rv-ic hz warn">К</i>';
    case 'road': return `<i class="rv-ic road">${esc(x.ref)}</i>`;
    case 'gate': return `<i class="rv-ic gate">${pic(PIC.gate)}</i>`;
    case 'vp': return '<i class="rv-ic vp">★</i>';
    case 'stop': return `<i class="rv-ic stop ${x.ty === 'f' ? 'f' : 'p'}">${pic(x.ty === 'f' ? PIC.f : PIC.p)}</i>`;
    case 'brk': return `<i class="rv-ic brk">${pic(PIC.clock)}</i>`;
    case 'wx': return `<i class="rv-ic wx">${pic(PIC.sun)}</i>`;
    case 'air': return `<i class="rv-ic air">${pic(PIC.air, ' stroke="#231a00"')}</i>`;
  }
  return '<i class="rv-ic"></i>';
}
function rowHtml(x) {
  const near = x.k === 'brk' ? `<span class="rv-near">${x.near.length ? x.near.map(n => `<em data-rvvp="${esc(n.id)}">★ ${esc(n.name)} · ${esc(n.rel)}</em>`).join('') : `<em class="none">${t('rvBreakNone')}</em>`}</span>` : '';
  const dist = x.k === 'start' || x.d < 50 ? t('rvKm0') : fmtDist(x.d);
  return `<button class="rv-row k-${x.k}${x.lvl ? ' lv-' + x.lvl : ''}${x.i === rv.cur ? ' on' : ''}" data-i="${x.i}" role="listitem">${icoHtml(x)}
    <span class="rv-tx"><b>${esc(x.title)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}${near}</span><span class="rv-d"><b>${esc(dist)}</b><small>${hm(x.t)}</small></span></button>`;
}
function listHtml() { const L = shown(); return L.length > 2 ? L.map(rowHtml).join('') : L.map(rowHtml).join('') + `<div class="rv-empty">${t('rvNone')}</div>`; }
function chipsHtml() {
  const n = f => f === 'all' ? rv.items.length : rv.items.filter(x => GROUP[x.k] === f).length;
  return FILTERS.map(f => `<button class="rv-chip${rv.filter === f ? ' on' : ''}" data-rvf="${f}" aria-pressed="${rv.filter === f}"><b>${n(f)}</b><small>${t('rvF_' + f)}</small></button>`).join('');
}
function kvHtml() {
  const r = rv.route, st = rv.stats || {}, tr = S.truck || {};
  const lim = !st.truck ? `<div class="rv-kv-c wide"><b>${t('vehCar')}</b><small>${t('rvCarSub')}</small></div>`
    : `<div class="rv-kv-c${st.red ? ' bad' : ''}"><b>${st.hz ? t('altLimits', st.red) : '…'}</b><small>${st.tight ? t('rvTight', st.tight) : t('rvLimSub')}</small></div>`;
  return `<div class="rv-kv-c"><b>${fmtDist(r.dist)} · ${fmtDur(r.time)}</b><small>${t('rvArr', fmtClock(new Date(Date.now() + r.time * 1000)))}</small></div>${lim}
    ${st.truck ? `<div class="rv-kv-c"><b>${t('rvDims', num1(+tr.height || 4), numT(+tr.weight || 20))}</b><small>${t('rvDimsSub')}</small></div>` : ''}`;
}
function toolsHtml() {
  const r = rv.run;
  if (r) {
    const k = r.k, pc = rv.tp.total ? r.t / rv.tp.total * 100 : 0;
    return `<div class="rv-runbar"><button class="btn sm rv-pp" data-rv="pause" aria-label="${t(r.on ? 'rvPause' : 'rvPlay')}">${r.on ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5Z" fill="currentColor"/></svg>'}</button>
      <button class="btn sm rv-spd" data-rv="speed" aria-label="${t('rvSpeed')}">×${k}</button>
      <span class="rv-prog"><b id="rvProgT">${hm(r.t)} / ${hm(rv.tp.total)}</b><small id="rvProgD">${fmtDist(r.d)}</small><i><u id="rvProgBar" style="width:${pc.toFixed(1)}%"></u></i></span>
      <button class="btn sm rv-stop" data-rv="stop" aria-label="${t('rvStop')}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/></svg></button></div>`;
  }
  return `<div class="rv-tools"><button class="btn sm rv-runb" data-rv="run"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5v13l10.5-6.5Z" fill="currentColor"/></svg><span>${t('rvRun')}</span></button>
    <button class="btn sm rv-fin${rv.sat ? ' on' : ''}" data-rv="fin" aria-pressed="${rv.sat}">${ptTag('b', 'rv-fin-t pt')}<span>${t(rv.sat ? 'rvScheme' : 'rvFinTop')}</span></button></div>${rv.sat ? `<div class="rv-satattr">${esc(mapM.SAT_ATTR)}</div>` : ''}`;
}
function html() {
  const tr = rv.trip, L = shown(), pos = L.findIndex(x => x.i === rv.cur);
  return `<div class="rv-zoom"><button data-rv="zin" aria-label="${t('qZoomIn')}">+</button><button data-rv="zout" aria-label="${t('qZoomOut')}">−</button><button data-rv="fit" aria-label="${t('rpFit')}">${ICON.route}</button></div>
    <div class="rv-head"><span class="rv-h"><b>${t('rvTitle')}</b><small>${esc([tr.a && tr.a.label, tr.b && tr.b.label].filter(Boolean).join(' → '))}</small></span>
      <button class="rv-tall" data-rv="tall" aria-expanded="${rv.tall}" aria-label="${t(rv.tall ? 'rvLess' : 'rvMore')}">${ICON.down}</button></div>
    <div class="rv-kv">${kvHtml()}</div>
    <div class="rv-toolw" id="rvTools">${toolsHtml()}</div>
    <div class="rv-chips" role="toolbar">${chipsHtml()}</div>
    <div class="rv-list" id="rvList" role="list">${listHtml()}</div>
    <div class="rv-foot"><button class="btn rv-nav" data-rv="prev" aria-label="${t('rvPrev')}">${ICON.arrowL}</button><span class="rv-pos" id="rvPos">${pos >= 0 ? t('rvPos', pos + 1, L.length) : t('rvPosNone', L.length)}</span><button class="btn rv-nav rv-next" data-rv="next" aria-label="${t('rvNext')}">${ICON.arrowL}</button>
      ${rv.opts && rv.opts.onGo ? `<button class="btn pri rv-go" data-rv="go">${ICON.go}<span>${t('go')}</span></button>` : '<span class="grow"></span>'}</div>
    <button class="pl-ok" data-rv="done" aria-label="${t('done')}">${ICON.check}</button>`;
}
function render() {
  const b = box(); b.className = (side() ? 'side' : 'sheet') + (rv.tall ? ' tall' : '') + (rv.run ? ' running' : '');
  const L = $('rvList'), st = L ? L.scrollTop : 0;
  b.innerHTML = html(); b.hidden = false;
  const L2 = $('rvList'); if (L2) L2.scrollTop = st;
}
function toolsSync() { const e = $('rvTools'); if (e) e.innerHTML = toolsHtml(); const b = $('rv'); if (b) b.classList.toggle('running', !!rv.run); }
function listSync() { const L = $('rvList'); if (L) { const st = L.scrollTop; L.innerHTML = listHtml(); L.scrollTop = st; } const c = document.querySelector('#rv .rv-chips'); if (c) c.innerHTML = chipsHtml(); const k = document.querySelector('#rv .rv-kv'); if (k) k.innerHTML = kvHtml(); posSync(); }
function posSync() { const e = $('rvPos'); if (!e) return; const L = shown(), p = L.findIndex(x => x.i === rv.cur); e.textContent = p >= 0 ? t('rvPos', p + 1, L.length) : t('rvPosNone', L.length); }
function rowOf(i) { return document.querySelector(`#rvList .rv-row[data-i="${i}"]`); }
function scrollTo(row) {
  const L = $('rvList'); if (!L || !row) return;
  const lr = L.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (r.top < lr.top + 4) L.scrollTop -= lr.top + 4 - r.top; else if (r.bottom > lr.bottom - 4) L.scrollTop += r.bottom - lr.bottom + 4;
}
/** Вибрати рядок: підсвітити, показати на карті. */
export function select(i, o = {}) {
  const it = rv.items[i]; if (!it) return;
  if (rv.sat && it.k !== 'finish') satOff();
  document.querySelectorAll('#rvList .rv-row.on').forEach(e => e.classList.remove('on'));
  rv.cur = i; const row = rowOf(i); if (row) { row.classList.add('on'); if (o.scroll !== false) scrollTo(row); }
  posSync(); markSel(it);
  if (o.fly !== false) flyItem(it);
}
function step(dir) {
  const L = shown(); if (!L.length) return;
  let p = L.findIndex(x => x.i === rv.cur);
  p = p < 0 ? (dir > 0 ? 0 : L.length - 1) : clamp(p + dir, 0, L.length - 1);
  if (rv.run) runStop();
  select(L[p].i);
}

/* ---------- «Прогнати» ---------- */
const RUN_SVG = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4 41 42 24 33 7 42Z" fill="#f5a300" stroke="#1c1500" stroke-width="3" stroke-linejoin="round"/></svg>';
function runStart() {
  satOff();
  const it = rv.items[rv.cur], fromT = it && it.k !== 'finish' ? it.t : 0;
  rv.run = { on: true, k: (rv.run && rv.run.k) || RV.SPEED0, t: fromT, d: distAt(fromT), last: performance.now(), raf: 0, hi: -1, ui: 0, zoomed: false };
  if (!runMk && mapM.map) { const el = document.createElement('div'); el.className = 'rvm-run'; el.innerHTML = RUN_SVG; runMk = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }); }
  const p = rv.idx.at(rv.run.d); if (runMk) runMk.setLngLat([p.lon, p.lat]).setRotation(p.brg).addTo(mapM.map);
  hold(); if (mapM.map) { try { mapM.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); } catch (_) {} mapM.map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(12.5, Math.min(14, mapM.map.getZoom())), bearing: 0, pitch: 0, duration: 500, offset: offsetFor(freeRect()) }); }
  toolsSync(); markSel(null);
  log('info', `огляд: «Прогнати» ×${rv.run.k} від ${fmtDist(rv.run.d)}`);
  rv.run.raf = requestAnimationFrame(frame);
  bus.emit('reviewRun', true);
}
function frame(now) {
  const r = rv.run; if (!r || !r.on || !rv.open) return;
  const dt = Math.min(0.25, Math.max(0, (now - r.last) / 1000)); r.last = now;
  r.t = Math.min(rv.tp.total, r.t + dt * r.k); r.d = distAt(r.t);
  const p = rv.idx.at(r.d);
  if (runMk) runMk.setLngLat([p.lon, p.lat]).setRotation(p.brg);
  const m = mapM.map;
  // карта за позначкою; водій торкнувся карти (роздивляється) — 2,5 с не смикаємо
  if (m && !mapM.view.down && Date.now() - (mapM.view.touchT || 0) > 2500 && now - (r.cam || 0) > 60) { r.cam = now; mapM.view.follow = false; mapM.view.lastTouch = Date.now() + 3600e3; m.easeTo({ center: [p.lon, p.lat], duration: 0, offset: offsetFor(freeRect()) }); }
  // список: що зараз під позначкою (останнє, до якого доїхали)
  const L = shown(); let hi = -1; for (const x of L) { if (x.d <= r.d + 30) hi = x.i; else break; }
  if (hi !== r.hi) { const o = rowOf(r.hi); if (o) o.classList.remove('run'); r.hi = hi; const n = rowOf(hi); if (n) { n.classList.add('run'); scrollTo(n); } }
  if (now - r.ui > 200) { r.ui = now; const a = $('rvProgT'), b = $('rvProgD'), c = $('rvProgBar'); if (a) a.textContent = `${hm(r.t)} / ${hm(rv.tp.total)}`; if (b) b.textContent = fmtDist(r.d); if (c) c.style.width = (r.t / rv.tp.total * 100).toFixed(1) + '%'; }
  if (r.t >= rv.tp.total) { r.on = false; toolsSync(); toast(t('rvRunDone', fmtDur(rv.tp.total)), 'green', 6000); bus.emit('reviewRun', false); return; }
  r.raf = requestAnimationFrame(frame);
}
function runPause() {
  const r = rv.run; if (!r) return;
  if (r.on) { r.on = false; cancelAnimationFrame(r.raf); }
  else { if (r.t >= rv.tp.total) { r.t = 0; r.d = 0; } r.on = true; r.last = performance.now(); r.raf = requestAnimationFrame(frame); }
  toolsSync();
}
function runSpeed() { const r = rv.run; if (!r) return; const i = RV.SPEEDS.indexOf(r.k); r.k = RV.SPEEDS[(i + 1) % RV.SPEEDS.length]; toolsSync(); }
export function runStop() {
  const r = rv.run; if (!r) return;
  cancelAnimationFrame(r.raf); rv.run = null;
  const o = rowOf(r.hi); if (o) o.classList.remove('run');
  if (runMk) { runMk.remove(); runMk = null; }
  toolsSync(); bus.emit('reviewRun', false);
  if (r.hi >= 0 && rv.open) select(r.hi, { fly: false });
}

/* ---------- «Фініш згори» ---------- */
function finishTop() {
  if (rv.sat) { satOff(); return; }
  if (rv.run) runStop();
  const fi = rv.items.findIndex(x => x.k === 'finish'), it = rv.items[fi];
  const can = P.online();
  if (can) { rv.sat = true; satLayer(true); } else toast(t('rvSatOffline'), 'yellow', 6000);
  toolsSync();                                         // спершу кнопки (рядок «Супутник: …» зменшує список), потім — прокрутка до фінішу
  select(fi, { fly: false });
  const m = mapM.map; if (m && it) { hold(); try { m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); } catch (_) {} m.easeTo({ center: [it.lon, it.lat], zoom: 17.2, bearing: 0, pitch: 0, duration: 700, offset: offsetFor(freeRect()) }); }
  log('info', 'огляд: фініш згори' + (can ? ' (супутник)' : ' — без інтернету, схема'));
}

/* ---------- відкрити й закрити ---------- */
/** Відкрити огляд рейсу. opts: { from: 'pick' | 'info' | 'arch', onGo(), onDone() }. */
export function openReview(trip, opts = {}) {
  const route = trip && trip.route; if (!route || !route.coords || route.coords.length < 2) return false;
  if (rv.open) closeReview('again');
  Object.assign(rv, { open: true, trip, route, idx: indexOfRoute(route) || new RouteIndex(route.coords), cps: null, from: opts.from || '', opts, cur: -1, filter: 'all', tall: false, sat: false, run: null, fkey: '' });
  rv.tp = timeProfile(route, rv.idx);
  rv.items = buildItems(trip, route);
  rv.fkey = (trip.regions || []).filter(r => feed.air && feed.air[r.id]).map(r => r.id).join() + '|' + (feed.items || []).filter(x => x.src === 'wx').length;
  const pk = $('routePick'); if (pk && !pk.hidden && !pk.dataset.mode) pk.hidden = true;
  if (currentPanel()) closePanel();
  { const q = $('quick'); if (q) q.hidden = true; const pi = $('pick'); if (pi) pi.hidden = true; }
  document.body.classList.add('rv-on'); mapM.setClean(true); mapM.previewAlts(null);
  render(); layersOn();
  requestAnimationFrame(fitAll);
  if (!hz.ready) loadHazards();
  places.load();
  log('info', `огляд рейсу: ${fmtDist(route.dist)}, ${rv.items.length} рядків (поворотів ${rv.stats.turns}, обмежень ${rv.stats.red}, впритул ${rv.stats.tight}, перерв ${rv.stats.brk})`);
  bus.emit('review', true);
  return true;
}
/** Закрити огляд. why: 'done' (Готово, «Назад») — повертаємось туди, звідки прийшли; 'go' — «Поїхали». */
export function closeReview(why = 'done') {
  if (!rv.open) return;
  const o = rv.opts || {};
  if (rv.run) { cancelAnimationFrame(rv.run.raf); rv.run = null; }
  rv.open = false; rv.sat = false;
  layersOff(); mapM.freeView();                        // карта знову вільна: за машиною — як звичайно (кнопкою чи сама, коли рушили)
  const b = $('rv'); if (b) { b.hidden = true; b.innerHTML = ''; }
  document.body.classList.remove('rv-on', 'rv-sat'); mapM.setClean(false);
  rv.items = []; rv.cur = -1;
  bus.emit('review', false);
  if (why === 'go' && o.onGo) o.onGo();
  else if (why !== 'again' && o.onDone) o.onDone();
}
/** Перерахувати список (довідник проблемних місць довантажився, з'явилась тривога чи погода на рейсі…). */
export function rebuild() {
  if (!rv.open) return;
  const key = rv.items[rv.cur] && rv.items[rv.cur].key;
  rv.items = buildItems(rv.trip, rv.route);
  rv.cur = key ? rv.items.findIndex(x => x.key === key) : -1;
  listSync(); layersOn();
}
function onClick(e) {
  const vpb = e.target.closest('[data-rvvp]');
  if (vpb) { const it = rv.items.find(x => x.k === 'vp' && x.id === vpb.dataset.rvvp); if (it) { if (rv.run) runStop(); select(it.i); } return; }
  const row = e.target.closest('.rv-row');
  if (row) { if (rv.run) runStop(); select(+row.dataset.i, { scroll: false }); return; }
  const f = e.target.closest('[data-rvf]');
  if (f) { rv.filter = f.dataset.rvf; listSync(); const L = $('rvList'); if (L) L.scrollTop = 0; scrollTo(rowOf(rv.cur)); posSync(); layersOn(); return; }
  const b = e.target.closest('[data-rv]'); if (!b) return;
  const k = b.dataset.rv;
  if (k === 'zin' || k === 'zout') { hold(); mapM.zoomBy(k === 'zin' ? 1 : -1); hold(); }
  else if (k === 'fit') { satOff(); fitAll(); }
  else if (k === 'tall') { rv.tall = !rv.tall; render(); requestAnimationFrame(() => { const it = rv.items[rv.cur]; if (it) flyItem(it); else fitAll(); }); }
  else if (k === 'prev') step(-1);
  else if (k === 'next') step(1);
  else if (k === 'run') runStart();
  else if (k === 'pause') runPause();
  else if (k === 'speed') runSpeed();
  else if (k === 'stop') runStop();
  else if (k === 'fin') finishTop();
  else if (k === 'go') closeReview('go');
  else if (k === 'done') closeReview('done');
}
export function init() {
  bus.on('hazards', rebuild); bus.on('vplaces', rebuild); bus.on('stopsdb', rebuild);
  // стрічка подій: перераховуємо, лише коли змінились тривоги в областях рейсу чи погода (стрічка оновлюється часто)
  bus.on('feed', () => { if (!rv.open) return; const k = (rv.trip.regions || []).filter(r => feed.air && feed.air[r.id]).map(r => r.id).join() + '|' + (feed.items || []).filter(x => x.src === 'wx').length; if (k !== rv.fkey) { rv.fkey = k; rebuild(); } });
  bus.on('trip', () => { if (rv.open && g.active) closeReview('again'); });
  let wasSide = null;
  window.addEventListener('resize', () => { if (!rv.open) return; const s = side(); if (s !== wasSide) { wasSide = s; render(); requestAnimationFrame(fitAll); } });
}
