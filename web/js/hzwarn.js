// Низький проїзд попереду: три ступені на екрані — за 5 км, за 1 км і за 100 м — і ОДНА фраза голосом.
//
// (п. 56, 29.11 — просьба водія) було: три ступені, кожна із сигналом і фразою, на 100 м — сирена й вібрація, поки не проїхали;
// усе це — навіть із вимкненим звуком.
// (1.1.61, 03.12 — слово власника після рейсу: «не працює вимкнення звуку, звук однаково лишається… коли, наприклад, мости є, —
// лише одне попередження, воно голосове, решта — просто інформаційне») тепер так:
//  • голосом — один раз на місце: на ступені «1 км», фраза з відстанню, висотою проїзду й фури (якщо місце вперше побачили вже
//    ближче — рейс почався поруч, позначку переставили — тоді ж, на тій ступені, що є). Цю одну фразу кажемо примусово — і з
//    вимкненим звуком: низький проїзд — єдине, про що програма не змовчить;
//  • решта — лише на екрані: 5 км — мала картка, 1 км — картка, 100 м — велика червона плашка, поки місце не проїхали або водій не
//    натиснув «Бачу» («впритул» — жовта). Сигналів і сирени немає; вібрація — по разу на «1 км» і «100 м», і лише коли її
//    увімкнено в налаштуваннях;
//  • висота фури — з налаштувань (S.truck.height); місця — з довідника проблемних місць (roads.js: maxheight з OpenStreetMap, лише
//    ділянки вздовж рейсу, не навхрест). «Не проїде» — запас менше 0,1 м (червоне), «впритул» — запас 0,1–0,3 м (жовте): ті самі
//    межі, що й на карті та в картках варіантів (roads.js, levelOf) — одне правило всюди;
//  • гучність самого телефона на час фрази піднімає лише оболонка (ReisNative.alertVolume, оболонка №11); стара — гучність як є;
//  • лише для фури («як Google» і «суворо»); у «Легковій» — нічого; без GPS — за розрахованим місцем на рейсі (pos.rd те саме).
import { bus, log, S, fmtDist } from './core.js';
import { pos } from './nav.js';
import { g, say, distWords } from './guide.js';
import { hazardsAlong } from './roads.js';
import * as P from './platform.js';
import { $, esc } from './ui_base.js';
import { t } from './i18n.js';

export const HZ_STEPS = [5000, 1000, 100];                 // ступені: 5 км, 1 км, 100 м
// SAY_STAGE — ступінь, на якій кажемо голосом (2 — «1 км»): достатньо близько, щоб фраза була з точними числами, і достатньо далеко,
// щоб устигнути зупинитись чи звернути. Перенести на «5 км» чи «100 м» — змінити це число.
export const HZ = { CARD1_MS: 12000, CARD2_MS: 40000, SAY_STAGE: 2, VOL_MS: 9000, PASS_M: 15, OFF_MS: 30000, LEAD_S: 2, LEAD_MAX: 60 };
export const hzw = { cur: null, log: [] };                 // cur — що зараз на екрані; log — що й коли спрацювало (журнал і перевірки)
let fired = new Map(), said = new Set(), restoreT = 0, offT = 0, lastTrip = null;      // said — про які місця вже сказано голосом

/** Рейс для фури: «суворо» (costing truck) або «як Google» (auto + free); «Легкова» — ні. */
export const truckTrip = () => S.vehicle !== 'auto' && !!g.trip && !(g.trip.costing === 'auto' && !g.trip.free);
const keyOf = x => x.kind + ':' + x.value + ':' + (+x.lat).toFixed(4) + ':' + (+x.lon).toFixed(4);
const truckH = () => +((S.truck || {}).height) || 4;
const plural = (n, one, few, many) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many; };
const ru = () => S.lang === 'ru';
/** «3,8 метра», «4 метри» — для голосу. */
export function metresWords(v) {
  const r = Math.round(v * 10) / 10;
  if (r % 1) return String(r).replace('.', ',') + ' метра';
  return r + ' ' + plural(r, 'метр', ru() ? 'метра' : 'метри', ru() ? 'метров' : 'метрів');
}
/** «20 сантиметрів» — запас над фурою. */
export function cmWords(v) { const n = Math.max(0, Math.round(v * 100)); return n + ' ' + plural(n, 'сантиметр', ru() ? 'сантиметра' : 'сантиметри', ru() ? 'сантиметров' : 'сантиметрів'); }
const num = v => String(Math.round(v * 100) / 100).replace('.', ',');
const h1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',');

function phrase(x, stage, ahead) {
  // відстань для голосу — сама ступінь («за один кілометр», «за сто метрів»), якщо до місця приблизно стільки; інакше — скільки є
  // (без GPS позначку могли переставити одразу ближче)
  const step = HZ_STEPS[stage - 1], tight = x.level !== 'red', gap = x.value - truckH(), d = distWords(ahead >= step * 0.7 ? step : Math.max(ahead, 50));
  if (stage === 1) return t(tight ? 'hzSay1Tight' : 'hzSay1Red');
  if (stage === 2) return tight ? t('hzSay2Tight', d, metresWords(x.value), cmWords(gap)) : t('hzSay2Red', d, metresWords(x.value), metresWords(truckH()));
  return tight ? t('hzSay3Tight', d, cmWords(gap)) : t('hzSay3Red', d);
}
function boost(stage) {
  // гучність телефона: оболонка №11 піднімає її на час фрази й потім повертає (без неї — нічого не робимо)
  if (P.alertVolume(stage)) { clearTimeout(restoreT); restoreT = setTimeout(() => P.alertVolume(0), HZ.VOL_MS); }
}
function fire(x, stage, ahead, key) {
  const tight = x.level !== 'red';
  // голосом — один раз на місце (див. угорі): примусово — і з вимкненим звуком програми; решта ступенів — лише на екрані
  const voice = stage >= HZ.SAY_STAGE && !said.has(key), text = voice ? phrase(x, stage, ahead) : '';
  if (voice) { said.add(key); boost(stage); say(text, { force: true, urgent: true }); }
  if (stage >= 2) P.vibrate(stage === 3 ? 900 : 400);                                    // по разу, і лише коли вібрацію ввімкнено
  hzw.log.push({ stage, level: x.level, value: x.value, ahead: Math.round(ahead), voiceOn: !!S.voice, said: voice, mode: pos.mode, text, t: Date.now() }); if (hzw.log.length > 30) hzw.log.shift();
  log(stage === 3 && !tight ? 'warn' : 'info', `висота ${x.value} м (фура ${truckH()} м${tight ? ', впритул' : ''}): ступінь ${stage} — до місця ${Math.round(ahead)} м, ${pos.mode === 'gps' ? 'GPS' : 'без GPS'}, ${voice ? 'сказано голосом' : 'лише на екрані'}, звук програми ${S.voice ? 'увімкнено' : 'вимкнено'}`);
  // на екрані: старша ступінь витісняє молодшу; на 100 м — плашка до проїзду або «Бачу»
  const cur = hzw.cur;
  if (!cur || stage >= cur.stage || cur.key === key) {
    hzw.cur = { key, stage, level: x.level, x, ahead, until: stage === 3 ? Infinity : Date.now() + (stage === 1 ? HZ.CARD1_MS : HZ.CARD2_MS) };
    render();
  }
  // програму згорнуто — на 100 м ще й сповіщення (його звук — справа налаштувань Android, не кнопки «Звук»)
  if (stage === 3 && document.hidden && S.notify !== false) P.notify(t(tight ? 'hzTitleTight' : 'hzTitleRed'), t('hzCard', h1(x.value)) + ' · ' + t('hzYour', h1(truckH())));
  bus.emit('hzStage', { stage, level: x.level, value: x.value, ahead: Math.round(ahead), said: voice });
}
/** Прибрати попередження з екрана: проїхали, «Бачу», рейс змінився. Ступені, що вже були, не повторюються. */
export function clear(why = '') {
  offT = 0;
  const c = hzw.cur; hzw.cur = null; render();
  if (c && why) log('info', 'висота: попередження знято — ' + why);
}
export function ack() { if (hzw.cur) { hzw.log.push({ ack: true, stage: hzw.cur.stage, t: Date.now() }); clear(t('hzSee')); } }

function onPos() {
  if (g.trip !== lastTrip) { lastTrip = g.trip; fired = new Map(); said = new Set(); if (hzw.cur) clear('інший рейс'); }
  if (!g.active || !g.route || pos.rd == null) { if (hzw.cur && !g.active) clear('рейс зупинено'); return; }
  if (!truckTrip()) { if (hzw.cur) clear('легкова'); return; }
  const list = hazardsAlong(g.route).filter(x => x.kind === 'h'), now = Date.now(), cur = hzw.cur;
  if (cur) {
    const x = list.find(y => keyOf(y) === cur.key);
    if (!x) clear('місця немає на новому шляху');
    else if (pos.rd > x.d1 + HZ.PASS_M) clear('проїхали');
    else if (cur.until < now) clear('');
    else if (!pos.onRoute && pos.mode === 'gps') { if (!offT) offT = now; else if (now - offT > HZ.OFF_MS) clear('з\'їхали з рейсу'); }
    else { offT = 0; cur.ahead = x.d0 - pos.rd; render(); }
  }
  if (!pos.onRoute) return;
  const lead = Math.min(HZ.LEAD_MAX, Math.max(0, (pos.spd || 0) * HZ.LEAD_S));            // на швидкості — трохи раніше: фраза й сигнал тривають
  for (const x of list) {
    const ahead = x.d0 - pos.rd;
    if (pos.rd > x.d1 + HZ.PASS_M || ahead > HZ_STEPS[0] + lead) continue;
    const k = keyOf(x), was = fired.get(k) || 0;
    const want = ahead <= HZ_STEPS[2] + lead ? 3 : ahead <= HZ_STEPS[1] + lead ? 2 : 1;
    if (want > was) { fired.set(k, want); fire(x, want, ahead, k); }                       // далі одразу ближча ступінь — молодші вже не кажемо
  }
}

/* ---------- на екрані ---------- */
const SIGN = v => `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" fill="#fff" stroke="#d7262b" stroke-width="6"/><path d="M32 9l-5 7h10zM32 55l-5-7h10z" fill="#111"/><text x="32" y="38.5" text-anchor="middle" font-size="${v.length > 3 ? 15 : 17}" font-weight="800" font-family="Arial,sans-serif" fill="#111">${esc(v)}</text></svg>`;
function render() {
  let box = $('hzAlert');
  const c = hzw.cur;
  document.body.classList.toggle('hz3', !!c && c.stage === 3);
  if (!c) { if (box) { box.hidden = true; box.innerHTML = ''; } return; }
  if (!box) { box = document.createElement('section'); box.id = 'hzAlert'; box.setAttribute('role', 'alert'); box.setAttribute('aria-live', 'assertive'); document.body.appendChild(box); box.addEventListener('click', e => { if (e.target.closest('[data-hz="ok"]') || (hzw.cur && hzw.cur.stage < 3)) ack(); }); }
  const x = c.x, tight = c.level !== 'red', gap = x.value - truckH(), d = fmtDist(Math.max(0, c.ahead));
  const sub = tight ? t('hzYourGap', h1(truckH()), Math.max(0, Math.round(gap * 100))) : t('hzYourNo', h1(truckH()));
  const k = [c.stage, c.level, d, sub].join('|'); if (box.dataset.k === k && !box.hidden) return; box.dataset.k = k;
  box.className = 's' + c.stage + (tight ? ' tight' : ' red');
  box.innerHTML = c.stage === 3
    ? `<div class="hza-top"><span class="hza-sign">${SIGN(num(x.value))}</span><div class="hza-tx"><b>${t(tight ? 'hzTitleTight' : 'hzTitleRed')}</b><span>${esc(t('hzCardPlain', h1(x.value)))}</span><small>${esc(sub)}</small></div></div>
      <div class="hza-bot"><b class="hza-d">${esc(d)}</b><button class="btn hza-ok" data-hz="ok">${t('hzSee')}</button></div>`
    : `<span class="hza-sign">${SIGN(num(x.value))}</span><div class="hza-tx"><b>${esc(t(tight ? 'hzCardTight' : 'hzCard', h1(x.value)))}</b><small>${esc(sub)}</small></div><b class="hza-d">${esc(d)}</b>`;
  box.hidden = false;
}

export function init() {
  bus.on('pos', onPos);
  bus.on('trip', () => { if (!g.active) { fired = new Map(); said = new Set(); if (hzw.cur) clear('рейс зупинено'); } });
}
