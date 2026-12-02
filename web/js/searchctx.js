// (1.1.40) Пошук «від людини»: де людина зараз (якір), де її домашній район, що вона вже шукала й куди зазвичай їде.
// Усе рахується й лежить лише в телефоні (localStorage) — на сервер нічого не йде.
//
// Якір — від чого міряти «поруч», по черзі:
//   GPS зараз (або розрахунок без GPS не довше 10 хв) — вага 1;
//   останнє відоме місце до 24 годин — 0,8; до 7 днів — 0,5;
//   домашній район — 0,6;
//   карта, яку посунув сам водій (не програма) — 0,3;
//   нічого — якоря немає: порядок сервера, карта на місці, підказка «Додайте місто».
// Середину карти, куди її перенесла сама програма, за «де я» НЕ беремо: саме так «Довженка 6» у Львові ставала Донецьком.
import { bus, S, hav } from './core.js';
import { pos } from './nav.js';
import * as favs from './favs.js';
import { getTrips, normName } from './route.js';
import * as mapM from './map.js';

const now = () => Date.now();
const rd = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (_) { return d; } };
const wr = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

/* ---------- якір ---------- */
// Скільки років приблизному місцю (вишки, Wi-Fi, збережене «останнє справжнє»): nav.js каже вік у мить, коли місце прийшло.
let apx = { lat: null, lon: null, at: 0 }, hand = null;
function trackApprox() {
  if (pos.mode !== 'approx' || pos.lat == null) return;
  if (pos.lat === apx.lat && pos.lon === apx.lon) return;
  let at = now() - (pos.approxAge || 0) * 1000;
  if (pos.approxSrc === 'saved') { const g = rd('reis.lastGood', null); if (g && g.t) at = g.t; }
  apx = { lat: pos.lat, lon: pos.lon, at };
}
// (1.1.57) «Знайдіть себе на карті»: водій дивиться на місце під хрестиком — пошук рахує від нього, а не від позначки, якій зараз не вірять
let fmAt = null;
export function setFindAnchor(p) { fmAt = p && p.lat != null ? { lat: p.lat, lon: p.lon, t: now() } : null; }
export function anchor() {
  trackApprox();
  if (fmAt && now() - fmAt.t < 30 * 60000) return { lat: fmAt.lat, lon: fmAt.lon, c: 0.9, src: 'map', age: 0 };
  if (pos.lat != null && pos.mode === 'gps') return { lat: pos.lat, lon: pos.lon, c: 1, src: 'gps', age: 0 };
  if (pos.lat != null && pos.mode === 'dr') {
    const age = (now() - (pos.lostSince || now())) / 1000;
    return { lat: pos.lat, lon: pos.lon, c: age <= 600 ? 1 : age <= 86400 ? 0.8 : 0.5, src: age <= 600 ? 'gps' : 'last', age: Math.round(age) };
  }
  if (pos.lat != null && pos.mode === 'approx') {
    const age = Math.max(0, (now() - apx.at) / 1000);
    if (age <= 7 * 86400) return { lat: pos.lat, lon: pos.lon, c: age <= 86400 ? 0.8 : 0.5, src: 'last', age: Math.round(age) };
  }
  const h = homeArea();
  if (h) return { lat: h.lat, lon: h.lon, c: 0.6, src: 'home', age: null };
  if (hand && now() - hand.t < 30 * 60000) return { lat: hand.lat, lon: hand.lon, c: 0.3, src: 'map', age: Math.round((now() - hand.t) / 1000) };
  return null;
}
export const anchorText = a => !a ? 'немає' : `${{ gps: 'GPS', last: 'останнє місце', home: 'домашній район', map: 'карта (водій)' }[a.src] || a.src} ${a.lat.toFixed(4)},${a.lon.toFixed(4)} ×${a.c}${a.age ? ' (' + Math.round(a.age / 60) + ' хв тому)' : ''}`;

/* ---------- домашній район (reis.homeStat) ----------
   Клітинки 0,2° (≈22×14 км). +1 за кожні 10 хвилин зі справжнім GPS; раз на добу все × 0,98 (старе забувається).
   Під час підрахунку додаються: +30 «Дім» і «Робота», +5 кожне улюблене, +3 кінець кожного рейсу з архіву.
   Дім — клітинка з найбільшою вагою; частка дому — її вага разом із сусідами від усієї ваги. */
const HS = 'reis.homeStat', CELL = 0.2, DAY = 864e5;
let hs = null, gpsT = 0;
function hsLoad() {
  if (hs) return hs;
  const v = rd(HS, null);
  hs = v && v.c ? v : { v: 1, day: Math.floor(now() / DAY), acc: 0, c: {} };
  const d = Math.floor(now() / DAY);
  if (d > hs.day) {                                         // забування: × 0,98 за кожну добу, що минула
    const k = Math.pow(0.98, d - hs.day);
    for (const id in hs.c) { const e = hs.c[id]; e[0] *= k; e[1] *= k; e[2] *= k; if (e[0] < 0.05) delete hs.c[id]; }
    hs.day = d; wr(HS, hs);
  }
  return hs;
}
const cellId = (lat, lon) => Math.floor(lat / CELL) + '_' + Math.floor(lon / CELL);
function addTo(c, lat, lon, w) { const id = cellId(lat, lon), e = c[id] || (c[id] = [0, 0, 0]); e[0] += w; e[1] += w * lat; e[2] += w * lon; }
function onPos() {
  trackApprox();
  if (pos.mode !== 'gps' || pos.lat == null || pos.sim) { gpsT = 0; return; }
  const t = now(); if (!gpsT) { gpsT = t; return; }
  const dt = Math.min(60, (t - gpsT) / 1000); gpsT = t;
  const h = hsLoad(); h.acc = (h.acc || 0) + dt;
  if (h.acc >= 600) { h.acc -= 600; addTo(h.c, pos.lat, pos.lon, 1); wr(HS, h); }
}
export function homeArea() {
  const c = {};
  for (const [id, e] of Object.entries(hsLoad().c)) c[id] = e.slice();
  for (const k of ['home', 'work']) { const v = S[k]; if (v && v.lat != null) addTo(c, v.lat, v.lon, 30); }
  for (const f of favs.list()) addTo(c, f.lat, f.lon, 5);
  for (const tr of getTrips().slice(-200)) if (tr && tr.b && tr.b.lat != null) addTo(c, tr.b.lat, tr.b.lon, 3);
  let tot = 0, best = null, bw = 0;
  for (const [id, e] of Object.entries(c)) { tot += e[0]; if (e[0] > bw) { bw = e[0]; best = id; } }
  if (!best || tot < 3) return null;
  const [i, j] = best.split('_').map(Number); let near = 0;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const e = c[(i + a) + '_' + (j + b)]; if (e) near += e[0]; }
  const e = c[best], s = Math.round(near / tot * 100) / 100;
  if (s < 0.2) return null;
  return { lat: e[1] / e[0], lon: e[2] / e[0], s, w: Math.round(tot) };
}

/* ---------- історія пошуку (reis.searchHist) ----------
   60 записів: що набрали, що вибрали (місце), місто, скільки разів, коли. Раніше зберігалось 8 місць без тексту й лічби (reis.recent —
   лишається для форми «Рейс»). При наборі — до двох прежніх адрес згори, без мережі. */
const SH = 'reis.searchHist', SH_MAX = 60;
export function histList() {
  let h = rd(SH, null);
  if (!Array.isArray(h)) {                                  // перший запуск 1.1.40: беремо недавні місця
    h = rd('reis.recent', []).filter(x => x && x.lat != null && x.label).map((x, i) => ({ q: '', lat: x.lat, lon: x.lon, label: x.label, sub: x.sub || '', city: '', n: 1, t: now() - (i + 1) * 60000 }));
    wr(SH, h);
  }
  return h.filter(x => x && Number.isFinite(x.lat) && Number.isFinite(x.lon) && x.label);
}
export function histAdd(q, p) {
  if (!p || p.lat == null || !p.label || p.me) return;
  const h = histList(), i = h.findIndex(x => hav(x, p) < 150 && normName(x.label) === normName(p.label));
  const old = i >= 0 ? h.splice(i, 1)[0] : null;
  h.unshift({ q: String(q || (old && old.q) || '').slice(0, 80), lat: p.lat, lon: p.lon, label: p.label, sub: p.sub || '', city: p.city || (old && old.city) || '', n: (old ? old.n || 1 : 0) + 1, t: now() });
  wr(SH, h.slice(0, SH_MAX));
}
/** Записи історії, що підходять до набраного: кожне набране слово — початок якогось слова запису (номер будинку — так само). */
export function histMatch(q, max = 2) {
  const toks = normName(q).split(/[\s,]+/).filter(Boolean); if (!toks.length) return [];
  // за назвою й тим, що набирали (не за містом у другому рядку: «Киї» — це місто Київ, а не стара адреса в Києві)
  return histList().filter(x => { const ws = normName([x.label, x.q].join(' ')).split(/[\s,]+/); return toks.every(t => ws.some(w => w.startsWith(t))); })
    .sort((a, b) => (b.n || 1) - (a.n || 1) || b.t - a.t).slice(0, max);
}
export function histClear() { wr(SH, []); }

/* ---------- (п. 8) «Мабуть, сюди»: куди людина, найпевніше, їде зараз ----------
   Фініші з архіву рейсів, зібрані в місця по 150 м. Вага рейсу: свіжість (половина за 30 днів) × година (той самий час доби — ×2)
   × день тижня (той самий — ×1,3; будні/вихідні не збіглися — ×0,6) × «звідси» (рейс починався поруч, до 2 км, — ×1,5).
   Показуємо місце лише після трьох рейсів туди; «не пропонувати» — назавжди (reis.sugNo). Історія не покидає телефон. */
const NO = 'reis.sugNo';
export const sugNoList = () => rd(NO, []);
export function sugNo(p) { const l = sugNoList(); if (!l.some(x => hav(x, p) < 150)) { l.push({ lat: p.lat, lon: p.lon, t: now() }); wr(NO, l.slice(-100)); } bus.emit('sug'); }
export function suggest(at = new Date(), here = anchor(), max = 3) {
  const T = at instanceof Date ? at : new Date(at), H = T.getHours() + T.getMinutes() / 60, D = T.getDay(), we = d => d === 0 || d === 6;
  const no = sugNoList(), groups = [];
  for (const tr of getTrips()) {
    const b = tr && tr.b; if (!b || b.lat == null || !tr.created) continue;
    let g = groups.find(x => hav(x, b) < 150);
    if (!g) groups.push(g = { lat: b.lat, lon: b.lon, label: b.label, sub: b.sub || '', n: 0, w: 0, last: 0 });
    const c = new Date(tr.created), dh = Math.abs(c.getHours() + c.getMinutes() / 60 - H), hd = Math.min(dh, 24 - dh);
    const age = Math.max(0, (T - c) / DAY);
    let w = Math.pow(0.5, age / 30) * (hd <= 1.5 ? 2 : hd <= 3 ? 1.2 : 0.6) * (c.getDay() === D ? 1.3 : we(c.getDay()) === we(D) ? 1 : 0.6);
    if (here && tr.a && tr.a.lat != null && hav(here, tr.a) < 2000) w *= 1.5;
    g.n++; g.w += w;
    if (tr.created > g.last) { g.last = tr.created; g.label = b.label; g.sub = b.sub || ''; }
  }
  return groups.filter(g => g.n >= 3 && !no.some(x => hav(x, g) < 150) && !(here && here.c >= 0.8 && hav(here, g) < 300))
    .sort((a, b) => b.w - a.w).slice(0, max).map(g => ({ lat: g.lat, lon: g.lon, label: g.label, sub: g.sub, n: g.n, w: Math.round(g.w * 100) / 100, sug: true }));
}

/* ---------- запуск ---------- */
export function init() {
  bus.on('pos', onPos);
  trackApprox();
  // карту посунув сам водій (жест пальцем) — її середина може бути «де я», коли інших даних немає; переліт програми — ні
  const hook = () => { const m = mapM.map; if (!m || !m.on) return false; m.on('moveend', e => { if (e && e.originalEvent) { const c = m.getCenter(); hand = { lat: c.lat, lon: c.lng, t: now() }; } }); return true; };
  if (!hook()) { const tm = setInterval(() => { if (hook()) clearInterval(tm); }, 500); }
}
