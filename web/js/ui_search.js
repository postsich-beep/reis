// (1.1.29) Пошук адреси чи місця — як у Google Maps, усе українською.
// Без рейсу — рядок «Пошук адреси чи місця» згори карти; у рейсі — лупа праворуч (під кнопкою звуку).
// Екран пошуку: «Дім», «Робота», недавні; поки набираєте — населені пункти з довідника в телефоні (миттєво, без інтернету) і адреси,
// вулиці, місця з сервера. Під вулицею без номера — «Вказати номер будинку». Дотик до результату — місце на карті й картка:
// без рейсу «Їхати сюди», у рейсі «Заїхати по дорозі»; «Зберегти як…» — Дім, Робота, улюблене. Просто подивитись, де це, — теж можна.
// (1.1.40) Пошук «від людини» (випадок 29.11: у Львові «Довженка 6» → Донецьк):
//   • карта летить у місто лише на ПОВНУ назву міста чи селища від 20 тисяч і після паузи 0,7 с; від перших літер вулиці — ніколи;
//     догадка відпала або пошук закрито без вибору — карта повертається туди, де була;
//   • «Шевченка 6» — вулиця біля мене, а не село Шевченка (село — нижче);
//   • відлік — від того, де людина (якір: GPS, останнє місце, домашній район), а не від середини карти; нічого не знаємо — «Додайте місто»;
//   • порядок — за балом «від людини» (route.js, scorer); згори — до двох прежніх адрес з історії й улюблені за своєю назвою;
//   • сервер спершу питаємо «біля мене» (рамка ±0,6°), пауза перед запитом — 0,5 с;
//   • без мережі «Довженка 6» шукаємо у вулицях офлайн-карти й номерах із пачок (offaddr.js);
//   • мікрофон у рядку пошуку; «Мабуть, сюди» — куди найпевніше їдете; у журнал — рядок про кожен пошук.
import { bus, S, log, fmtDist, hav, sleep } from './core.js';
import { $, ICON, RL, esc, toast, closePanel, currentPanel } from './ui_base.js';
import * as favs from './favs.js';
import { t } from './i18n.js';
import { g, setVia } from './guide.js';
import { pos } from './nav.js';
import * as P from './platform.js';
import * as places from './places.js';
import { geocode, normName, rankPlaces, scorer, queryParts, HOUSE_RE } from './route.js';
import * as mapM from './map.js';
import { routeTo, quickOpen } from './ui.js';
import * as ctxM from './searchctx.js';
import * as offaddr from './offaddr.js';
import { sayToQuery } from './ukspeech.js';
import { chat } from './chat.js';
import * as LK from './lmk.js';

const sr = { open: false, q: '', res: [], busy: false, err: '', note: '', hint: '', ctx: null, setFor: null, pick: null, seq: 0, card: null, city: null, cityHand: false, rest: '', pq: null,
  view0: null, typedAt: 0, voice: false, mic: { on: false, err: '', partial: '' }, menu: '', ask: '' };
let timer = 0, flyT = 0, micBroken = false;
export const FLY_MS = 700, NET_MS = 500, FLY_POP = 20000;
// схоже на адресу (цифри, «вул», «просп»…) — тоді спершу адреси з сервера, а не населені пункти
const ADDR = /\d|вул|просп|пров|пл\.|бульв|шосе|ул\.|улиц|street|майдан|узвіз|тупик|проїзд/i;
const near = (a, b) => Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.015 && normName(a.label) === normName(b.label);
const sameP = (a, b) => !!a && !!b && Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lon - b.lon) < 1e-5;
const hw = k => S[k] && S[k].lat != null ? S[k] : null;
const KB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>';
const SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1"/></svg>';
const micAvail = () => !micBroken && P.canListen();

/* ---------- екран пошуку ---------- */
// setFor: 'home' | 'work' — шукаємо адресу дому чи роботи (зберігаємо й лишаємось у пошуку).
// (1.1.36) pick: { ph, hint, done(p, me), back() } — місце вибирає інший екран («Улюблені місця»: додати місце, змінити адресу, Дім, Робота):
// торкнулись результату — пошук закривається й викликається done; «назад» — back. Карта під пошуком тут не потрібна (місто не «вгадуємо»).
// (1.1.40) o.listen — одразу слухати (мікрофон на плашці «Вказати адресу»; лупа в рейсі): клавіатура — за кнопкою.
export function openSearch(setFor = null, pick = null, o = {}) {
  if (currentPanel()) closePanel();
  quickOpen(false); closeCard(false);
  sr.open = true; sr.setFor = setFor; sr.pick = pick; sr.q = ''; sr.res = []; sr.err = ''; sr.note = ''; sr.hint = ''; sr.ctx = null; sr.view0 = null; sr.pq = null; cityMode(null);
  // (1.1.62) позначка «Поруч»: щоразу вимкнена (звичайний пошук — «як Google»); у «Знайдіть себе на карті» (pick.from) — увімкнена
  sr.near = !!(pick && pick.from);
  sr.voice = !!o.listen && micAvail(); sr.mic = { on: false, err: '', partial: '' };
  const box = $('search'); box.hidden = false; document.body.classList.add('sr-on');
  box.innerHTML = `<div class="sr-head"><button class="sr-back" data-sr="back" aria-label="${t('srBack')}">${ICON.arrowL}</button>
    <input id="srIn" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(pick ? pick.ph : t(setFor ? (setFor === 'home' ? 'srFindHome' : 'srFindWork') : 'srPh'))}">
    <button class="sr-clr" data-sr="clr" aria-label="${t('clear')}" hidden>${ICON.x}</button><button class="sr-mic" data-sr="mic" aria-label="${t('srMicAria')}" hidden>${ICON.mic}</button><button class="sr-kb" data-sr="kb" aria-label="${t('srKb')}" hidden>${KB}</button></div>
    <div class="sr-chips"><button class="sr-chip" data-sr="near" role="switch" aria-checked="false">${ICON.center}<span>${t('srNear')}</span></button><small id="srMode"></small></div><div class="sr-body" id="srBody"></div>`;
  const inp = $('srIn');
  inp.addEventListener('input', () => { sr.q = inp.value; micStop(); sr.mic.err = ''; headSync(); if (!inp.value.trim()) sr.ctx = null; schedule(); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); sr.typedAt = 0; run(true); inp.blur(); } });
  inp.addEventListener('focus', () => { if (sr.voice) { sr.voice = false; headSync(); } });
  headSync(); render();
  if (sr.voice) setTimeout(() => { if (sr.open) startMic(); }, 60);
  else setTimeout(() => { try { inp.focus(); } catch (_) {} }, 60);
}
// праворуч у полі: ✕ (є текст) або мікрофон (поле порожнє); «клавіатура» — коли пошук відкрили голосом
function headSync() {
  const box = $('search'); if (!box || box.hidden) return;
  const inp = $('srIn'), has = !!(inp && inp.value), head = box.querySelector('.sr-head');
  box.querySelector('.sr-clr').hidden = !has || sr.mic.on;
  const mic = box.querySelector('.sr-mic'); mic.hidden = !micAvail() || (has && !sr.mic.on); mic.classList.toggle('on', sr.mic.on); mic.setAttribute('aria-label', t(sr.mic.on ? 'srMicStop' : 'srMicAria'));
  box.querySelector('.sr-kb').hidden = !sr.voice;
  head.classList.toggle('listen', sr.mic.on);
  const chip = box.querySelector('.sr-chip'); chip.classList.toggle('on', !!sr.near); chip.setAttribute('aria-checked', String(!!sr.near));
  chip.setAttribute('aria-label', t(sr.near ? 'srNearAriaOn' : 'srNearAriaOff'));
  $('srMode').textContent = t(sr.near ? (sr.pick && sr.pick.from ? 'srModeNearFm' : 'srModeNear') : 'srModeWide');
  if (inp) inp.placeholder = sr.mic.on ? t('srMicListen') : (sr.pick ? sr.pick.ph : t(sr.setFor ? (sr.setFor === 'home' ? 'srFindHome' : 'srFindWork') : 'srPh'));
}
// restore — пошук закрито без вибору: карта повертається туди, де була до перельоту в місто
export function closeSearch(restore = true) {
  if (!sr.open) return;
  micStop();
  sr.open = false; sr.setFor = null; sr.pick = null; clearTimeout(timer); clearTimeout(flyT); sr.seq++;
  const box = $('search'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('sr-on');
  const had = !!sr.city;
  cityMode(null);
  if (restore) restoreView(); else { sr.view0 = null; if (had) mapM.view.lastTouch = Date.now(); }
  zbSync(); sugRender();
}
/* ---------- (1.1.32 → 1.1.40) місто: карта летить туди лише на повну назву ----------
   1.1.32: «Київ» (чи «Кие», «Львів», «николаев») — від трьох літер місто вгадувалось, карта одразу переносилась туди і на годину
   не поверталась. Через це на «Дов» («Довженка») карта летіла в Довжанськ, а пошук без GPS рахував відстань від нього.
   1.1.40 (погодив власник): карта летить, лише коли назву міста чи селища від 20 тисяч набрано ЦІЛКОМ і ви на 0,7 с зупинились.
   Решта збігів (перші літери, село, менше місто) — рядок із кнопкою «Показати на карті». Догадка відпала або пошук закрито
   без вибору — карта повертається, де була. Далі пишете вулицю: «Київ, Хрещатик» чи «Київ хрещатик» — шукаємо в цьому місті. */
const CITY_Z = { c: 11.6, t: 13.2, v: 14.4 };
// Розбір набраного: що назване на початку.
//   { kind: 'place', cands, city, fly } — лише назва населеного пункту (усі однойменні — cands); fly — куди летить карта
//   { kind: 'inCity', city, rest, fly } — назване місто, далі вулиця: шукаємо в ньому
//   { kind: 'addr', settle } — «Шевченка 6»: назва збіглася з селом, але далі лише номер і коми немає — це вулиця біля мене
//   null — нічого не назване
export function parseQuery(raw) {
  const words = String(raw || '').trim().split(/[\s,]+/).filter(Boolean);
  const byPop = (a, b) => (b.pop || 0) - (a.pop || 0);
  // карта летить лише в місто чи селище від 20 тисяч — і не в те, де людина й так є (до 20 км від якоря GPS чи свіжого місця):
  // у Львові «Львівська» не тягне карту в центр Львова
  // «цілком» — саме назва, українською чи російською («Київ», «Киев»): «Стри» чи «Тернопіл» — ще не місто (normName їх зрівнює)
  const A = ctxM.anchor(), here = c => A && A.c >= 0.8 && hav(A, c) < 20000;
  const key = s => String(s || '').toLowerCase().replace(/[ʼ'’`]/g, '').replace(/ё/g, 'е').replace(/[-\s]+/g, ' ').trim();
  const flyOf = (c, cand) => c && c.kind !== 'v' && (c.pop || 0) >= FLY_POP && !here(c) && (key(cand) === key(c.label) || (!!c.alt && key(cand) === key(c.alt))) ? c : null;
  for (let k = Math.min(3, words.length); k >= 1; k--) {
    const cand = words.slice(0, k).join(' '); if (cand.replace(/[^\p{L}]/gu, '').length < 3) continue;
    const rest = words.slice(k);
    let full = places.search(cand, 12).filter(p => p.m === 3);
    if (sr.city && normName(sr.city.label) === normName(cand)) full = [sr.city, ...full.filter(p => !sameP(p, sr.city))];   // місто, яке вже на карті
    if (!full.length) continue;
    const town = sr.city && normName(sr.city.label) === normName(cand) && sr.city.kind !== 'v' ? sr.city : full.filter(p => p.kind !== 'v').sort(byPop)[0] || null;
    // кома одразу після назви: «Зелена, Центральна 3»
    const cut = (() => { let s = String(raw).trim(), n = 0; const re = /[^\s,]+/g; let m; while ((m = re.exec(s))) { if (++n === k) return s.slice(m.index + m[0].length); } return ''; })();
    const comma = /^\s*,/.test(cut), mine = !!sr.city && normName(sr.city.label) === normName(cand);
    if (!rest.length) { const main = town || (mine ? sr.city : full.slice().sort(byPop)[0]); return { kind: 'place', cands: full, city: main, fly: flyOf(town, cand) }; }
    // населений пункт, який водій сам показав на карті («Показати на карті»), — далі вулиця чи номер саме в ньому
    if (mine) return { kind: 'inCity', city: sr.city, rest: rest.join(' '), fly: null };
    const onlyHouse = rest.every(w => HOUSE_RE.test(w) || /^[\p{L}]$/u.test(w));
    if (town && (!onlyHouse || comma)) return { kind: 'inCity', city: town, rest: rest.join(' '), fly: flyOf(town, cand) };
    if (!town && comma && !onlyHouse) { const v = sr.city && normName(sr.city.label) === normName(cand) ? sr.city : full.slice().sort(byPop)[0]; return { kind: 'inCity', city: v, rest: rest.join(' '), fly: null }; }
    if (onlyHouse && !comma) return { kind: 'addr', settle: full.slice(0, 2) };
    break;
  }
  return null;
}
function cityMode(c, byHand = false) {
  const was = sr.city; sr.city = c || null; sr.cityHand = !!c && byHand;
  document.body.classList.toggle('sr-map', !!sr.city && sr.open);
  if (sr.city && (!was || !sameP(was, sr.city))) { if (!sr.view0) sr.view0 = saveView(); flyCity(sr.city); }
  zbSync();
}
function guessOff() { clearTimeout(flyT); if (!sr.city) return; cityMode(null); restoreView(); }
function saveView() { const m = mapM.map; if (!m || !m.getCenter) return null; const c = m.getCenter(); return { lat: c.lat, lon: c.lng, z: m.getZoom(), pitch: m.getPitch(), brg: m.getBearing(), follow: mapM.view.follow }; }
function restoreView() {
  const v = sr.view0; sr.view0 = null; if (!v || !mapM.map) return;
  mapM.view.lastTouch = Date.now();
  if (v.follow) mapM.setFollow(true);
  else mapM.map.easeTo({ center: [v.lon, v.lat], zoom: v.z, pitch: v.pitch, bearing: v.brg, duration: 500 });
}
function flyCity(c) {
  requestAnimationFrame(() => {
    const body = $('srBody'), head = $('search').querySelector('.sr-head'), H = window.innerHeight;
    const top = Math.max(head ? head.getBoundingClientRect().bottom : 0, body && body.offsetHeight ? body.getBoundingClientRect().bottom : 0);
    const bot = document.body.classList.contains('kb') ? H : $('bottom').getBoundingClientRect().top;
    // поки пошук відкритий, карта сама за машиною не повертається; закрили — правило звичайне (див. closeSearch)
    mapM.flyTo(c, CITY_Z[c.kind] || 12, H / 2 - (top + bot) / 2); mapM.view.lastTouch = Date.now() + 3600e3;
  });
}
export const searchOpen = () => sr.open;

function schedule() { clearTimeout(timer); clearTimeout(flyT); sr.typedAt = Date.now(); render(); timer = setTimeout(run, 150); }
// згори списку: до двох прежніх адрес з історії й улюблені за своєю назвою («Склад») — без мережі
function topRows(raw) {
  if (sr.ctx || sr.pick || sr.setFor) return [];             // місце для іншого екрана чи адреса дому — без підказок з історії
  const out = ctxM.histMatch(raw, 2).map(h => ({ lat: h.lat, lon: h.lon, label: h.label, sub: h.sub || t('srHistSub'), city: h.city || '', hist: true, n: h.n }));
  const toks = normName(raw).split(/[\s,]+/).filter(Boolean);
  for (const f of favs.list()) {
    if (out.length >= 4) break;
    const ws = normName([favs.title(f), f.label].join(' ')).split(/[\s,]+/);
    if (toks.length && toks.every(x => ws.some(w => w.startsWith(x))) && !out.some(o => hav(o, f) < 60)) out.push({ ...favs.toPlace(f), sub: favs.subOf(f) || t('srFavSub'), fav: true });
  }
  return out;
}
const merge = (top, list) => top.concat(list.filter(r => !top.some(x => hav(x, r) < 60)));
// (1.1.60) Орієнтири з офлайн-бази за назвою — без мережі: «атб», «нова пошта 12», «зупинка лісова», «аптека» (найближчі).
// Стрічка: назва, під нею — вид і найближчий населений пункт. Стають одразу за точними збігами назви й історією, не більше п'яти.
const LMK_TY = { S: 'lmTyShop', E: 'lmTyFood', A: 'lmTyPharm', P: 'lmTyPost', C: 'lmTyChurch', R: 'lmTyCar', B: 'lmTyStop', T: 'lmTyRail', M: 'lmTyTall', G: 'lmTyGov', U: 'lmTySchool', H: 'lmTyMed', L: 'lmTyLodge', N: 'lmTyMemo', K: 'lmTyCem', D: 'lmTyRoad', Q: 'lmTyPlace' };
async function lmkRows(raw, at) {
  let rs = []; try { rs = await LK.search(raw, at, { limit: 5 }); } catch (e) { log('warn', 'пошук орієнтирів: ' + e.message); }
  return rs.map(r => ({ lat: r.lat, lon: r.lon, label: r.label, sub: [LMK_TY[r.g] ? t(LMK_TY[r.g]) : '', places.nearest(r.lat, r.lon)].filter(Boolean).join(' · '), lmk: r.g }));
}
function withLmk(list, lm, raw) {
  const base = list.filter(r => !r.lmk); if (!lm.length) return base;
  const q = normName(raw), add = lm.filter(r => !base.some(x => hav(x, r) < 60));
  let at = 0; while (at < base.length && (base[at].hist || base[at].fav || normName(base[at].label) === q)) at++;
  return base.slice(0, at).concat(add, base.slice(at)).slice(0, 12);
}
async function run(now = false) {
  const raw = sr.q.trim(), my = ++sr.seq;
  clearTimeout(flyT); sr.note = ''; sr.hint = '';
  if (!raw) { sr.res = []; sr.busy = false; sr.err = ''; sr.pq = null; guessOff(); return render(); }
  await places.load();
  if (my !== sr.seq) return;
  // (1.1.62) «Поруч»: місто з набраного не вгадуємо й карту нікуди не несемо — шукаємо довкола якоря
  const nearMode = !!sr.near;
  const pq = sr.setFor || sr.pick || sr.ctx || nearMode ? null : parseQuery(raw);
  sr.pq = pq;
  // карта: туди, де вже стоїть місто з набраного, — лишається; повна назва міста від 20 тис. — летить після паузи 0,7 с; решта — назад
  const keep = pq && pq.city && sr.city && sameP(pq.city, sr.city);
  if (!keep) {
    if (sr.city) guessOff();
    if (pq && pq.fly) { const c = pq.fly, wait = now ? 0 : Math.max(0, FLY_MS - (Date.now() - sr.typedAt)); flyT = setTimeout(() => { if (sr.open && sr.pq === pq) { cityMode(c); render(); } }, wait); }
  }
  const inCity = pq && pq.kind === 'inCity' ? pq : null;
  sr.rest = inCity ? inCity.rest : '';
  // «Вказати номер будинку» / вулиця в названому місті: шукаємо в тому самому місті
  const ctx = sr.ctx || (inCity ? { city: inCity.city.label, lat: inCity.city.lat, lon: inCity.city.lon } : null);
  const q = inCity ? inCity.rest + ', ' + inCity.city.label : ctx && ctx.city && !normName(raw).includes(normName(ctx.city)) ? raw + ', ' + ctx.city : raw;
  // від чого міряти: місто з запиту, інакше — де людина (якір); середину карти, куди її перенесла програма, — ніколи
  const A = ctxM.anchor(), ref = ctx ? { lat: ctx.lat, lon: ctx.lon, c: 1 } : A;
  // порядок: «Поруч» — від ближчого; місто вже назване («Київ, Хрещатик», «Вказати номер будинку») — від ближчого до нього;
  // інакше — «як Google» (rankPlaces у route.js)
  const opt = { home: ctx ? null : ctxM.homeArea(), hist: ctxM.histList(), mode: nearMode || ctx ? 'near' : 'wide' };
  const rq = inCity ? inCity.rest : raw, addrLike = ADDR.test(raw) || (!!pq && pq.kind === 'addr');
  const top = topRows(raw);
  // населені пункти з довідника: беремо ширше (40) і лишаємо шість. (1.1.62) Звичайний пошук — шість найпомітніших (обласні центри,
  // міста, менші міста, села: на «Довж» — Довжанськ); «Поруч» — шість найближчих з усіх, що підходять (Довжанка за 108 км від Львова)
  const local = inCity ? [] : pq && pq.kind === 'addr' ? pq.settle.map(p => ({ ...p, m: 1 })) : rankPlaces(places.search(raw, addrLike ? 3 : 40, nearMode && ref ? ref : null), rq, ref, opt).slice(0, addrLike ? 3 : 6);
  sr.res = merge(top, rankPlaces(local, rq, ref, opt)); sr.err = '';
  if (!ref && addrLike) sr.hint = t('srAddCity');
  else if (!ref && nearMode) sr.hint = t('srNearNoRef');
  sr.busy = raw.length >= 3; render();
  // орієнтири з телефона (без мережі) — щойно знайдуться, стають у список; номер будинку («Шевченка 6») серед них не шукаємо
  let lm = [];
  // (1.1.61, власник зі знімками: набрав «з» — Запоріжжя перше; набрав «за» — згори садки й урочища біля мене, Запоріжжя шосте)
  // орієнтири — лише там, де шукають ПОРУЧ: у «Знайдіть себе на карті» (pick.from — місце під прицілом). У звичайному пошуку їх немає.
  // (1.1.62) …і в будь-якому пошуку з позначкою «Поруч»
  const lmOn = nearMode && !sr.setFor && !(addrLike && !LK.parseQuery(raw).groups.length);
  const lmP = !lmOn ? Promise.resolve() : lmkRows(raw, ref || A).then(r => { lm = r; if (my === sr.seq && lm.length) { sr.res = withLmk(sr.res, lm, raw); render(); } });
  if (!sr.busy) { await lmP; if (my === sr.seq) { sr.doneQ = raw; sr.doneSeq = my; } return; }
  let remote = [], failed = !P.online(), off = [];
  if (!failed) {
    // пауза перед запитом до сервера: набір по літері більше не дає вісім запитів на одну адресу
    const wait = now ? 0 : NET_MS - (Date.now() - sr.typedAt);
    if (wait > 0) { await sleep(wait); if (my !== sr.seq) return; }
    try { remote = await geocode(q, ref, { box: !ctx && !!A && !(pq && pq.kind === 'place'), addr: addrLike, mode: opt.mode }); }
    catch (e) { failed = true; log('warn', 'пошук: ' + e.message); }
    if (my !== sr.seq) return;
  }
  // без мережі (чи сервер не відповів) — вулиця з офлайн-карти й номери з пачок
  if (failed && addrLike && ref) off = await offlineRows(rq, ref);
  if (my !== sr.seq) return;
  const rem = remote.filter(r => !local.some(l => near(l, r)));
  await lmP; if (my !== sr.seq) return;
  sr.res = withLmk(merge(top, rankPlaces(local.concat(rem, off), rq, ref, opt)).slice(0, 12), lm, raw); sr.busy = false;
  sr.err = failed && !off.length && !lm.length ? t(P.online() ? 'srNetErr' : 'srOffline') : '';
  if (failed && lm.length && !off.length) sr.note = t('srLmkNote');
  if (off.length) sr.note = t('srOffNote');
  else if (A && !ctx && addrLike && remote.length) {          // поблизу (150 км) нічого схожого — кажемо прямо
    const S1 = scorer(rq, A), hit = sr.res.filter(r => !r.hist && !r.fav && S1.text(r) >= 0);
    if (hit.length && hit.every(r => hav(A, r) > 150000)) sr.note = t('srNoNear', fmtDist(hav(A, hit[0])));
  }
  sr.doneQ = raw; sr.doneSeq = my;                           // для перевірок: цей запит дороблено до кінця
  render(); journal(raw, A, pq, sr.res);
}
// (п. 10) Без мережі: вулиця з офлайн-карти + кандидати-будинки з пачок біля її лінії
async function offlineRows(rq, ref) {
  if (!offaddr.ready()) return [];
  const qp = queryParts(rq); if (!qp.words.length) return [];
  let st = [];
  try { st = await offaddr.findOffline(qp.words, qp.house, ref); } catch (e) { log('warn', 'пошук без мережі: ' + e.message); }
  const out = [];
  for (const s of st) {
    const town = places.nearest(s.lat, s.lon);
    for (const h of s.houses) out.push({ lat: h.lat, lon: h.lon, label: s.name + ' ' + h.n, sub: [town, s.houses.length > 1 ? t('srOffMany', s.houses.length) : t('srOffHouse')].filter(Boolean).join(' · '), house: h.n, road: s.name, city: town, off: true, offD: h.off, adj: -h.off / 30 });
    out.push({ lat: s.lat, lon: s.lon, label: s.name, sub: [town, t('srOffStreet')].filter(Boolean).join(' · '), street: true, road: s.name, city: town, off: true });
  }
  return out;
}
// (п. 11) Журнал: запит, якір, догадка про місто, три перші відповіді — щоб наступний дивний результат можна було розібрати
let lastLog = '';
function journal(raw, A, pq, res) {
  const city = pq && pq.city ? `${pq.kind === 'inCity' ? 'у місті' : pq.kind === 'place' ? 'назва' : pq.kind} ${pq.city.label}${pq.fly ? ' (карта летить)' : ''}` : pq && pq.kind === 'addr' ? 'вулиця біля мене' : '—';
  const line = `пошук «${raw}»${sr.near ? ' («Поруч»)' : ''} · якір: ${ctxM.anchorText(A)} · місто: ${city} · перші: ${res.slice(0, 3).map((r, i) => `${i + 1}) ${r.label}${r.city && !String(r.label).includes(r.city) ? ', ' + r.city : ''}${A ? ' · ' + fmtDist(hav(A, r)) : ''}`).join('; ') || '—'}`;
  if (line !== lastLog) { lastLog = line; log('info', line); }
}

function rowHtml(r, i, ico, firstLocal) {
  // відстань — від мене; у «Знайдіть себе на карті» — від прицілу (позначці там якраз не вірять)
  const from = sr.pick && sr.pick.from ? sr.pick.from : pos.lat != null ? pos : null;
  const d = from ? fmtDist(hav(from, r)) : '';
  const isCity = sr.city && r.local && sameP(r, sr.city) && !sr.rest;
  const show = !sr.city && !sr.setFor && !sr.pick && r.local && i === firstLocal;
  const sub = r.street ? `<button class="sr-house" data-srh="${i}">${ICON.plus}<span>${t('srHouse')}</span></button>`
    : isCity ? `<button class="sr-house" data-srs="${i}">${ICON.search}<span>${t('srStreetIn', esc(r.label))}</span></button>`
    : show ? `<div class="sr-acts"><button class="sr-house" data-srm="${i}">${ICON.pin}<span>${t('srShowMap')}</span></button><button class="sr-house" data-srv="${i}">${ICON.search}<span>${t('srStreet')}</span></button></div>` : '';
  const ic = r.hist ? ICON.clock : r.fav ? ICON.heart : r.lmk ? `<i class="sr-lmk" style="background:${(LK.GROUPS[r.lmk] || {}).color || '#6b7280'}"></i>` : ico;
  return `<div class="sr-item${isCity ? ' sr-city' : ''}${r.hist ? ' sr-hist' : ''}${r.fav ? ' sr-fav' : ''}${r.off ? ' sr-off' : ''}"><button class="sr-row" data-sri="${i}"><span class="sr-ico">${ic}</span><span class="sr-tx"><b>${esc(r.label)}</b><small>${esc(r.sub || '')}</small></span>${d ? `<span class="sr-d">${d}</span>` : ''}</button>
    ${sub}</div>`;
}
function sugHtml(list) {
  if (!list.length) return '';
  return `<div class="sr-sec">${t('srSugHead')}</div>` + list.map((s, i) => `<div class="sr-item sr-sugi"><button class="sr-row" data-srg="${i}" aria-label="${esc(t('srSugAria', s.label))}"><span class="sr-ico go">${ICON.route}</span><span class="sr-tx"><b>${esc(s.label)}</b><small>${esc([s.sub, t('srSugSub', s.n)].filter(Boolean).join(' · '))}</small></span></button><button class="sr-sgno" data-srgx="${i}" aria-label="${t('srSugNo')}">${ICON.x}</button></div>`).join('');
}
function micHtml() {
  if (sr.mic.on) return `<div class="sr-note sr-say">${ICON.mic}<span>${t('srMicSay')}</span></div>`;
  const e = sr.mic.err; if (!e) return '';
  if (e === 'nohear') return `<div class="sr-mice">${t('srMicNoHear')}</div>`;
  if (e === 'denied') return `<div class="sr-mice">${t('srMicDenied')} <button class="btn sm" data-sr="micperm">${t('srMicAllow')}</button></div>`;
  if (e === 'network') { const can = P.micCapable() && ((P.micInfo() || {}).sdk || 0) >= 33; return `<div class="sr-mice">${t(can ? 'srMicNet' : 'srMicNetOld')}${can ? ` <button class="btn sm" data-sr="miclang">${t('srMicLang')}</button>` : ''}</div>`; }
  return `<div class="sr-mice">${t('srMicErr', esc(e))}</div>`;
}
function render() {
  const body = $('srBody'); if (!body) return;
  requestAnimationFrame(zbSync);
  const q = sr.q.trim();
  if (!q) {
    const rec = places.recent(), sug = sr.setFor || sr.pick ? [] : ctxM.suggest();
    sr.res = rec; sr.sug = sug;
    const tile = (k, ico) => { const v = hw(k); return `<button class="sr-hw" data-srk="${k}"><span class="sr-hw-i">${ico}</span><span class="sr-tx"><b>${t(k === 'home' ? 'srHome' : 'srWork')}</b><small>${esc(v ? v.label : t('srAdd'))}</small></span></button>`; };
    body.innerHTML = micHtml() + (sr.pick ? `<div class="sr-set">${esc(sr.pick.hint)}</div>` : sr.setFor ? `<div class="sr-set">${t(sr.setFor === 'home' ? 'srSetHome' : 'srSetWork')}</div>` : `<div class="sr-hws">${tile('home', ICON.home)}${tile('work', ICON.work)}</div>`) +
      ((sr.setFor || sr.pick) && pos.lat != null ? `<div class="sr-item"><button class="sr-row" data-srme="1"><span class="sr-ico me">${ICON.pin}</span><span class="sr-tx"><b>${t('srMyPlace')}</b><small>${t('srMyPlaceSub')}</small></span></button></div>` : '') +
      sugHtml(sug) +
      (rec.length ? `<div class="sr-sec">${t('srRecent')}</div>` + rec.map((r, i) => rowHtml(r, i, ICON.clock, -1)).join('') : sug.length ? '' : `<div class="sr-empty">${t('srHint')}</div>`);
    return;
  }
  const firstLocal = sr.res.findIndex(r => r.local);
  body.innerHTML = micHtml() + (sr.hint ? `<div class="sr-set sr-hint">${esc(sr.hint)}</div>` : '') + (sr.note ? `<div class="sr-note">${esc(sr.note)}</div>` : '') +
    sr.res.map((r, i) => rowHtml(r, i, ICON.pin, firstLocal)).join('') +
    (sr.busy ? `<div class="sr-wait">${RL} ${t('srBusy')}</div>` : '') +
    (!sr.busy && sr.err ? `<div class="sr-err">${esc(sr.err)}</div>` : '') +
    (!sr.busy && !sr.err && !sr.res.length && q.length >= 2 ? `<div class="sr-empty">${t('srNone', esc(q))}</div>` : '') +
    (!sr.busy && !sr.err && !sr.res.length && q.length < 2 ? `<div class="sr-empty">${t('srMore')}</div>` : '');
}

/* ---------- (п. 7) мікрофон у рядку пошуку ----------
   Сказане — через розбір (ukspeech.sayToQuery): «Львів Довженка шість» → «Львів Довженка 6», далі пошук без паузи.
   Слухач у програмі один (platform.js) — якщо слухає чат, спершу зупиняємо його. Немає розпізнавання — кнопки немає. */
function micStop() { if (!sr.mic.on) return; sr.mic.user = true; P.stopListen(); }
async function startMic() {
  if (!sr.open) return;
  if (sr.mic.on) { micStop(); return; }
  if (!micAvail()) return;
  if (chat.listening || chat.live) { chat.live = false; P.stopListen(); await sleep(200); }
  try { P.stopSpeak(); } catch (_) {}
  sr.mic = { on: true, err: '', partial: '', user: false }; headSync(); render();
  const inp = $('srIn');
  let text = '', err = '';
  try { text = await P.listen(p => { sr.mic.partial = p; const i = $('srIn'); if (i && sr.mic.on && !sr.mic.user) i.value = p; }); }
  catch (e) { err = String(e && e.message || e || 'stt'); }
  if (!sr.open) return;
  const user = sr.mic.user;
  sr.mic.on = false; sr.mic.partial = ''; sr.mic.user = false;
  if (user && !text) { if (inp && inp.value !== sr.q) inp.value = sr.q; headSync(); render(); return; }    // водій сам зупинив чи почав набирати
  if (err) {
    const code = /denied|not-allowed|permission|service-not-allowed/i.test(err) ? 'denied' : /network/i.test(err) ? 'network' : err;
    sr.mic.err = code; if (code !== 'denied' && code !== 'network') micBroken = true;
    log('warn', 'мікрофон у пошуку: ' + err);
    if (inp) inp.value = sr.q; headSync(); render(); return;
  }
  const q = sayToQuery(text);
  if (!q) { sr.mic.err = 'nohear'; if (inp) inp.value = sr.q; headSync(); render(); return; }
  if (inp) inp.value = q;
  sr.q = q; sr.ctx = null; sr.mic.err = ''; sr.typedAt = 0; clearTimeout(timer); headSync();
  log('info', `пошук голосом: «${text}» → «${q}»`);
  run(true);
}

// «Назад» з пошуку: вибирали місце для іншого екрана — назад на нього; шукали адресу дому чи роботи — назад у звичайний пошук
function backOut() {
  if (sr.pick) { const pk = sr.pick; closeSearch(); if (pk.back) pk.back(); }
  else if (sr.setFor) { closeSearch(); openSearch(); }
  else closeSearch();
}
// (п. 9) масштаб картки — за видом знахідки: будинок 17,5 (номери видно з 17), вулиця 16, населений пункт — як місто
const zoomOf = r => r.lmk ? 16 : r.house || (!r.street && !r.local && !r.place && /\d/.test(r.label || '')) ? 17.5 : r.street ? 16 : r.local ? (CITY_Z[r.kind] || 13) : r.place ? ({ city: 11.6, town: 13.2, village: 14.4, hamlet: 15, suburb: 14 }[r.place] || 14) : 17;
function choose(r) {
  const p = { lat: r.lat, lon: r.lon, label: r.label, sub: r.sub || '' };
  if (sr.pick) { const pk = sr.pick; closeSearch(false); pk.done(p, !!r.me, r.me ? null : zoomOf(r)); return; }      // місце вибирав інший екран
  if (sr.setFor) {                                            // шукали адресу дому чи роботи — зберігаємо й лишаємось у пошуку
    const k = sr.setFor; S[k] = p; toast(t(k === 'home' ? 'srHomeSaved' : 'srWorkSaved', p.label), 'green', 4000);
    closeSearch(false); openSearch(); return;
  }
  places.remember(p); ctxM.histAdd(sr.q.trim(), { ...p, city: r.city || '' });
  closeSearch(false); showCard({ ...p, z: zoomOf(r) });
}
function onSearchClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.sr === 'back') { backOut(); return; }
  if (d.sr === 'clr') { const i = $('srIn'); i.value = ''; sr.q = ''; sr.ctx = null; headSync(); i.focus(); schedule(); return; }
  if (d.sr === 'mic') { startMic(); return; }
  // (1.1.62) позначка «Поруч»: перемкнули — той самий запит одразу шукається по-новому
  if (d.sr === 'near') { sr.near = !sr.near; P.vibrate(15); headSync(); clearTimeout(timer); sr.typedAt = 0; run(true); return; }
  if (d.sr === 'kb') { sr.voice = false; micStop(); headSync(); try { $('srIn').focus(); } catch (_) {} return; }
  if (d.sr === 'micperm') { P.openAppSettings(); return; }
  if (d.sr === 'miclang') { if (P.micLangDownload()) toast(t('srMicLangOk'), 'green', 4000); return; }
  if (d.srk) { const v = hw(d.srk); if (v) choose(v); else { closeSearch(); openSearch(d.srk); } return; }
  if (d.srme) { if (pos.lat != null) choose({ lat: pos.lat, lon: pos.lon, label: t('srMyPlace'), sub: [pos.lat.toFixed(5), pos.lon.toFixed(5)].join(', '), me: true }); return; }
  if (d.srg != null) { const s = (sr.sug || [])[+d.srg]; if (s) { closeSearch(false); routeTo({ lat: s.lat, lon: s.lon, label: s.label, sub: s.sub || '' }); } return; }
  if (d.srgx != null) { const s = (sr.sug || [])[+d.srgx]; if (s) { ctxM.sugNo(s); toast(t('srSugHidden', s.label), '', 3000); render(); } return; }
  if (d.srm != null) { const r = sr.res[+d.srm]; if (r) { cityMode(r, true); render(); } return; }
  // (1.1.64, власник: під містом потрібні обидві — «показати на карті» і «вказати вулицю») «Вказати вулицю» одним дотиком робить те, що
  // раніше двома («Показати на карті» → «Шукати вулицю тут»): це місто — на карті (sr.city: вулиці далі шукаються саме в ньому,
  // а не в однойменному), у полі — «Київ, », лишилось дописати вулицю. «Поруч» при цьому знімаємо: місто назване
  if (d.srv != null) { const r = sr.res[+d.srv]; if (!r) return; if (sr.near) sr.near = false; cityMode(r, true); const i = $('srIn'); i.value = r.label + ', '; sr.q = i.value; headSync(); i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (_) {} clearTimeout(timer); sr.typedAt = 0; run(true); return; }
  if (d.srs != null) { const r = sr.res[+d.srs]; if (!r) return; const i = $('srIn'); i.value = r.label + ', '; sr.q = i.value; headSync(); i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (_) {} schedule(); return; }
  if (d.srh != null) { const r = sr.res[+d.srh]; if (!r) return; const i = $('srIn'); sr.ctx = { city: r.city || '', lat: r.lat, lon: r.lon }; i.value = r.label + ' '; sr.q = i.value; headSync(); i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch (_) {} schedule(); return; }
  if (d.sri != null) { const r = sr.res[+d.sri]; if (r) choose(r); }
}

/* ---------- знайдене місце на карті: картка ----------
   (1.1.40) Кнопки: «Їхати сюди» (у рейсі «Заїхати по дорозі») і «Поділитись» (адреса, координати, посилання Google Maps).
   «Дім» і «Робота» — під сердечком («Зберегти як…»), і перед заміною збереженого питаємо: раніше одне випадкове касання мовчки
   стирало дім. */
function cardHtml(p) {
  const d = pos.lat != null ? fmtDist(hav(pos, p)) : '';
  const isH = k => { const v = hw(k); return v && Math.abs(v.lat - p.lat) < 1e-5 && Math.abs(v.lon - p.lon) < 1e-5; };
  const fav = favs.has(p), saved = fav || isH('home') || isH('work');
  const main = g.active ? `<button class="btn pri" data-src="via">${ICON.route}<span>${t('srVia')}</span></button>` : `<button class="btn pri" data-src="go">${ICON.go}<span>${t('srGo')}</span></button>`;
  let menu = '';
  if (sr.ask) {
    const k = sr.ask, v = hw(k);
    menu = `<div class="src-m src-ask"><b>${esc(t('srReplace', t(k === 'home' ? 'srHome' : 'srWork')))}</b><small>${esc(t('srReplaceTxt', v ? v.label : '—', p.label))}</small>
      <div class="src-mb"><button class="btn sm" data-src="no">${t('srCancel')}</button><button class="btn sm pri" data-src="yes">${t('srReplaceYes')}</button></div></div>`;
  } else if (sr.menu) {
    const row = (k, ico, title, sub, on) => `<button class="src-mi${on ? ' on' : ''}" data-src="${k}" aria-pressed="${on}"><span class="src-mi-i">${ico}</span><span class="sr-tx"><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>`;
    const sv = k => { const v = hw(k); return isH(k) ? t('srNow', v.label) : v ? t('srNow', v.label) : t('srNotSet'); };
    menu = `<div class="src-m"><div class="src-mh">${t('srSave')}</div>${row('fav', ICON.heart, t('favHeart'), t(fav ? 'favDelAria' : 'favAddAria'), fav)}${row('home', ICON.home, t('srHome'), sv('home'), isH('home'))}${row('work', ICON.work, t('srWork'), sv('work'), isH('work'))}</div>`;
  }
  return `<div class="src-t"><span class="src-pin">${ICON.pin}</span><div class="src-tx"><b>${esc(p.label)}</b><small>${esc([p.sub, d ? t('srFromMe', d) : ''].filter(Boolean).join(' · '))}</small></div>
    <button class="src-fav${saved ? ' on' : ''}${sr.menu ? ' open' : ''}" data-src="save" aria-expanded="${!!sr.menu}" aria-label="${t('srSave')}">${ICON.heart}</button><button class="src-x" data-src="x" aria-label="${t('close')}">${ICON.x}</button></div>
    ${menu}<div class="src-b">${main}<button class="btn sm" data-src="share" aria-label="${t('srShare')}">${SHARE}<span>${t('srShare')}</span></button></div>`;
}
function cardPlace() {
  const box = $('srCard'), p = sr.card; if (!p || box.hidden) return;
  const top = $('top').getBoundingClientRect().bottom, bot = box.getBoundingClientRect().top, H = window.innerHeight;
  mapM.flyTo(p, p.z || 15, Math.max(0, H / 2 - (top + bot) / 2)); mapM.view.lastTouch = Date.now() + 3600e3;
}
export function showCard(p) {
  sr.card = p; sr.menu = ''; sr.ask = '';
  const box = $('srCard'); box.innerHTML = cardHtml(p); box.hidden = false; document.body.classList.add('src-on');
  // точка — посередині вільної частини карти (над карткою); карта стоїть на місці, поки картка відкрита
  mapM.showPick(p); cardPlace();
  zbSync(); if ($('srSug') && !$('srSug').hidden) relayout();
}
export function closeCard(follow = true) {
  if (!sr.card) return;
  sr.card = null; sr.menu = ''; sr.ask = ''; const box = $('srCard'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('src-on');
  mapM.showPick(null);
  if (follow) mapM.setFollow(true);
  zbSync(); if ($('srSug') && !$('srSug').hidden) relayout();
}
function saveAs(k, p) { S[k] = { lat: p.lat, lon: p.lon, label: p.label, sub: p.sub || '' }; toast(t(k === 'home' ? 'srHomeSaved' : 'srWorkSaved', p.label), 'green', 4000); }
async function share(p) {
  const ll = p.lat.toFixed(5) + ', ' + p.lon.toFixed(5), url = 'https://www.google.com/maps/search/?api=1&query=' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6);
  const text = [p.label, p.sub, ll, url].filter(Boolean).join('\n');
  try { if (navigator.share) { await navigator.share({ title: p.label, text }); return 'share'; } } catch (e) { if (e && e.name === 'AbortError') return 'abort'; }
  try { await navigator.clipboard.writeText(text); toast(t('srShared'), 'green', 3500, undefined, { reply: true }); return 'copy'; }
  catch (_) { toast(text.replace(/\n/g, ' · '), '', 12000); return 'toast'; }
}
function onCardClick(e) {
  const b = e.target.closest('button'); if (!b || !sr.card) return;
  const p = sr.card, k = b.dataset.src, redraw = () => { $('srCard').innerHTML = cardHtml(p); zbSync(); };
  if (k === 'x') { closeCard(); return; }
  if (k === 'go') { closeCard(false); routeTo(p); return; }
  if (k === 'via') { closeCard(); setVia(p); toast(t('stopViaOk', p.label), 'green', 5000); return; }
  if (k === 'share') { share(p); return; }
  if (k === 'save') { sr.menu = sr.menu ? '' : 'save'; sr.ask = ''; redraw(); return; }
  if (k === 'fav') { const on = favs.toggle(p); toast(on ? t('favAdded', p.label) : t('favRemoved'), on ? 'green' : '', on ? 3000 : 4000, on ? undefined : () => { favs.add(p); redraw(); }); redraw(); return; }
  if (k === 'home' || k === 'work') {
    const v = hw(k);
    if (v && (Math.abs(v.lat - p.lat) > 1e-5 || Math.abs(v.lon - p.lon) > 1e-5)) { sr.ask = k; redraw(); return; }     // інше місце вже збережене — спершу питаємо
    saveAs(k, p); redraw(); return;
  }
  if (k === 'yes' && sr.ask) { saveAs(sr.ask, p); sr.ask = ''; redraw(); return; }
  if (k === 'no') { sr.ask = ''; redraw(); }
}

let wasActive = null;
function syncTrip() {
  const a = !!g.active; if (a === wasActive) return; wasActive = a;
  document.body.classList.toggle('trip-on', a);
  if (sr.card && !$('srCard').hidden) $('srCard').innerHTML = cardHtml(sr.card);      // рейс почався чи скінчився — інша головна кнопка
  requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));             // у рейсі праворуч з'являється лупа — перерахувати місце кнопок
  sugRender();
}

/* ---------- (п. 8) «Мабуть, сюди» на карті: дві-три кнопки під плашкою «Вказати адресу» ----------
   Касання — одразу маршрут (повторний рейс — два касання замість чотирьох); ✕ — «не пропонувати». Без рейсу, від трьох поїздок. */
let sugAt = 0;
function sugRender(force = false) {
  const el = $('srSug'); if (!el) return;
  if (!force && Date.now() - sugAt < 1500) return; sugAt = Date.now();
  const list = g.active || sr.open || S.sugHide ? [] : ctxM.suggest(new Date(), ctxM.anchor(), 3);
  const html = list.map((s, i) => `<span class="sg"><button class="sg-go" data-sg="${i}" aria-label="${esc(t('srSugAria', s.label))}">${ICON.route}<span>${esc(s.label)}</span></button><button class="sg-x" data-sgx="${i}" aria-label="${t('srSugNo')}">${ICON.x}</button></span>`).join('');
  el._list = list;
  if (el.innerHTML === html && el.hidden === !list.length) return;
  el.hidden = !list.length; el.innerHTML = html;
  relayout();
}
// висота верхньої плашки змінилась (кнопки «Мабуть, сюди» з'явились чи сховались) — перерахувати, де стоять кнопки й сповіщення
function relayout() { requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); }

/* ---------- (1.1.32) повзунок масштабу: поки шукаєте на карті (місто вгадано) і поки відкрита картка знайденого місця ----------
   Праворуч, на тій самій осі, що й кнопки та повзунок нахилу; посередині вільної частини карти. Згори «+», знизу «−», між ними дорожка
   з круглою ручкою — як у повзунка нахилу. Тягнути ручку чи торкнутись дорожки — масштаб одразу там. */
const ZB = { min: 5, max: 18 };
let zbDrag = false;
function zbShown() { return (sr.open && !!sr.city) || (!!sr.card && !$('srCard').hidden); }
export function zbSync() {
  const el = $('zoomBar'); if (!el) return;
  const on = zbShown(); if (!on) { el.hidden = true; return; }
  const H = window.innerHeight, kb = document.body.classList.contains('kb');
  let top, bot;
  if (sr.open) { const body = $('srBody'), head = $('search').querySelector('.sr-head'); top = Math.max(head ? head.getBoundingClientRect().bottom : 0, body && body.offsetHeight ? body.getBoundingClientRect().bottom : 0); }
  else { const rl = $('rail'), rr = rl && rl.offsetParent ? rl.getBoundingClientRect() : null; top = Math.max($('top').getBoundingClientRect().bottom, rr && rr.height && rr.left > window.innerWidth / 2 ? rr.bottom : 0); }
  bot = sr.card && !$('srCard').hidden ? $('srCard').getBoundingClientRect().top : kb ? H : $('bottom').getBoundingClientRect().top;
  const pad = 14, avail = bot - top - 2 * pad, h = Math.min(300, avail);
  if (h < 130) { el.hidden = true; return; }           // вільної карти замало (малий екран, відкрита клавіатура) — без повзунка
  el.hidden = false; el.style.top = Math.round(top + pad + (avail - h) / 2) + 'px'; el.style.height = Math.round(h) + 'px';
  zbDraw();
}
function zbDraw() {
  const el = $('zoomBar'); if (!el || el.hidden || !mapM.map) return;
  const z = mapM.map.getZoom(), k = Math.max(0, Math.min(1, (z - ZB.min) / (ZB.max - ZB.min)));
  el.style.setProperty('--zv', k.toFixed(3));
  const tr = el.querySelector('.zb-track'); tr.setAttribute('aria-valuenow', z.toFixed(1)); tr.setAttribute('aria-valuemin', ZB.min); tr.setAttribute('aria-valuemax', ZB.max);
  el.classList.toggle('min', z <= ZB.min + 0.05); el.classList.toggle('max', z >= ZB.max - 0.05);
}
function zbInit() {
  const el = $('zoomBar'); if (!el) return;
  const tr = el.querySelector('.zb-track'), TH = 30;
  el.querySelector('.zb-in').setAttribute('aria-label', t('qZoomIn')); el.querySelector('.zb-out').setAttribute('aria-label', t('qZoomOut')); tr.setAttribute('aria-label', t('zbAria'));
  const zAt = y => { const r = tr.getBoundingClientRect(), k = 1 - (y - r.top - TH / 2) / Math.max(1, r.height - TH); return ZB.min + Math.max(0, Math.min(1, k)) * (ZB.max - ZB.min); };
  const setZ = (z, ms = 0) => { if (!mapM.map) return; mapM.view.lastTouch = Date.now() + 3600e3; mapM.map.easeTo({ zoom: Math.max(ZB.min, Math.min(ZB.max, z)), duration: ms }); };
  tr.addEventListener('pointerdown', e => { zbDrag = true; el.classList.add('drag'); try { tr.setPointerCapture(e.pointerId); } catch (_) {} setZ(zAt(e.clientY)); e.preventDefault(); });
  tr.addEventListener('pointermove', e => { if (zbDrag) setZ(zAt(e.clientY)); });
  const end = () => { if (!zbDrag) return; zbDrag = false; el.classList.remove('drag'); };
  tr.addEventListener('pointerup', end); tr.addEventListener('pointercancel', end); tr.addEventListener('lostpointercapture', end);
  tr.addEventListener('keydown', e => { const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0; if (d) { e.preventDefault(); setZ(Math.round(mapM.map.getZoom()) + d, 200); } });
  el.addEventListener('click', e => { const b = e.target.closest('[data-zb]'); if (!b || !mapM.map) return; setZ(Math.round(mapM.map.getZoom() + (b.dataset.zb === 'in' ? 1 : -1)), 250); });
  const hook = () => { if (mapM.map && mapM.map.on) { mapM.map.on('zoom', zbDraw); return true; } return false; };
  if (!hook()) { const tm = setInterval(() => { if (hook()) clearInterval(tm); }, 500); }
  window.addEventListener('resize', () => requestAnimationFrame(zbSync));
}

export function initSearch() {
  zbInit(); ctxM.init();
  // (1.1.32) шукаємо на карті й затримали на ній палець — пошук ховаємо, лишається меню точки (поставити, прокласти маршрут)
  bus.on('mapPick', () => { if (sr.open && sr.city) closeSearch(false); });
  // (1.1.40) мікрофон на плашці «Вказати адресу»: одне касання — пошук і одразу слухає
  $('srBar').addEventListener('click', e => openSearch(null, null, { listen: !!e.target.closest('.sb-mic') }));
  bus.on('pickPlace', o => openSearch(null, o));                 // (1.1.36) інший екран просить вибрати місце
  // у рейсі лупа відкриває пошук із мікрофоном, клавіатура — за кнопкою
  $('bSearch').addEventListener('click', e => { e.stopPropagation(); openSearch(null, null, { listen: true }); });
  $('search').addEventListener('click', onSearchClick);
  $('srCard').addEventListener('click', onCardClick);
  // «Мабуть, сюди» під плашкою пошуку
  const sug = document.createElement('div'); sug.id = 'srSug'; sug.className = 'sr-sug'; sug.hidden = true; $('srBar').insertAdjacentElement('afterend', sug);
  sug.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const s = (sug._list || [])[+(b.dataset.sg ?? b.dataset.sgx)]; if (!s) return;
    if (b.dataset.sgx != null) { ctxM.sugNo(s); toast(t('srSugHidden', s.label), '', 3000); sugRender(true); return; }
    routeTo({ lat: s.lat, lon: s.lon, label: s.label, sub: s.sub || '' }); });
  bus.on('trips', () => sugRender(true)); bus.on('sug', () => sugRender(true)); bus.on('settings', k => { if (k === 'sugHide' || k === 'home' || k === 'work') sugRender(true); });
  setInterval(() => sugRender(true), 120000); setTimeout(() => sugRender(true), 1200);
  bus.on('trip', syncTrip); bus.on('arrived', syncTrip); syncTrip();
  setInterval(syncTrip, 2000);
  bus.on('panel', name => { if (name) { closeSearch(); closeCard(false); } });
  // системна «Назад»: спершу пошук, потім картка знайденого місця
  const prev = window.__reisBack;
  window.__reisBack = () => {
    if (sr.open) { backOut(); return true; }
    if (sr.card) { if (sr.menu || sr.ask) { sr.menu = ''; sr.ask = ''; $('srCard').innerHTML = cardHtml(sr.card); return true; } closeCard(); return true; }
    return prev ? prev() : false;
  };
  // для перевірок і розбору (window.__app.search)
  if (window.__app) window.__app.search = { sr, ctx: ctxM, offaddr, parseQuery, sayToQuery, openSearch, closeSearch, sugRender };
}
