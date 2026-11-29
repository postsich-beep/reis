// (п. 17) Перший запуск: один екран «навіщо місце й сповіщення» — і лише після «Дозволити» системні запити (вимога Google Play:
// пояснення перед запитом місця). Відмовили чи «Не зараз» — постійна плашка «Немає доступу до місця · Дозволити» внизу замість
// «Шукаю GPS…» і поради підійти до вікна (раніше після відмови програма хвилину «шукала» й радила вийти надвір).
import { bus, log, S } from './core.js';
import * as P from './platform.js';
import { $, ICON, toast, esc } from './ui_base.js';
import { t } from './i18n.js';

let state = null;            // null — доступ є або ще не знаємо; 'later' — водій сказав «Не зараз»; 'denied' — телефон відмовив
let askT = 0;                // коли водій востаннє торкнувся «Дозволити» (відмова одразу після дотику = телефон більше не питає сам)
/** Чи немає доступу до місця: 'later' | 'denied' | null. */
export const noLoc = () => state;
function setState(v) { if (state === v) return; state = v; sync(); bus.emit('noLoc', v); }

/* ---------- плашка внизу ---------- */
const OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 10.6-5"/><path d="M17.7 8.2c.5 3.9-5.7 12.8-5.7 12.8"/><path d="M3.5 3.5l17 17"/></svg>';
function bar() {
  let el = $('noLoc'); if (el) return el;
  const box = $('bottom'); if (!box) return null;
  el = document.createElement('button'); el.id = 'noLoc'; el.type = 'button'; el.hidden = true;
  el.onclick = e => { e.stopPropagation(); ask(); };
  box.insertBefore(el, $('tripbar') || box.firstChild);
  return el;
}
function sync() {
  const el = bar(); if (!el) return;
  const show = !!state;
  if (show) { const txt = t('noLocBar'); if (el.dataset.t !== txt) { el.dataset.t = txt; el.innerHTML = OFF_SVG + `<span>${esc(txt)}</span>`; } }
  if (el.hidden === show) el.hidden = !show;
}

/** «Дозволити» на плашці: ще не питали — питаємо; телефон більше не питає сам — відкриваємо налаштування «Рейсу». */
function ask() {
  if (!S.onboarded) S.onboarded = true;
  if (S.locLater) S.locLater = false;
  if (!P.isNative && state === 'denied') { toast(t('noLocWeb'), 'yellow', 12000); return; }   // браузер удруге сам не спитає
  askT = Date.now(); P.startLocation();
}

/* ---------- екран першого запуску ---------- */
const BELL = ICON.feed, PIN = ICON.pin;
function onbHtml() {
  return `<div class="onb-in">
    <div class="onb-ico" aria-hidden="true"></div>
    <h2 id="onbT">${esc(t('obTitle'))}</h2>
    <div class="onb-item"><span class="onb-ic">${PIN}</span><div><b>${esc(t('obLocT'))}</b><p>${esc(t('obLocD'))}</p></div></div>
    <div class="onb-item"><span class="onb-ic">${BELL}</span><div><b>${esc(t('obNotT'))}</b><p>${esc(t('obNotD'))}</p></div></div>
    <p class="onb-ask">${esc(t('obAsk'))}</p>
    ${P.isNative ? `<p class="onb-x">${esc(t('obXiaomi'))}</p>` : ''}
    <div class="onb-btns"><button class="btn pri" id="onbGo" type="button">${esc(t('obGo'))}</button><button class="btn" id="onbLater" type="button">${esc(t('obLater'))}</button></div>
  </div>`;
}
function showOnboarding() {
  if ($('onb')) return;
  const el = document.createElement('section');
  el.id = 'onb'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'onbT');
  el.innerHTML = onbHtml();
  document.body.appendChild(el);
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'onbGo') { S.onboarded = true; el.remove(); askT = Date.now(); P.startLocation(); log('info', 'перший запуск: «Дозволити»'); }
    else if (b.id === 'onbLater') { S.locLater = true; S.onboarded = true; el.remove(); setState('later'); log('info', 'перший запуск: «Не зараз» — місце не питали'); }
  });
}
export const onboardingOpen = () => !!$('onb');

export function initOnboard() {
  bar();
  // відповідь телефону на запит місця (оболонка: подія perm)
  bus.on('native:perm', d => {
    if (!d || d.loc == null) return;
    if (d.loc) { setState(null); return; }
    setState('denied');
    if (Date.now() - askT < 1500) { P.openAppSettings(); toast(t('noLocHow'), 'yellow', 12000, undefined, { reply: true }); }   // вікна не було — телефон більше не питає
  });
  bus.on('gpsError', code => { if (code === 1) setState('denied'); });          // браузер: доступ заборонено
  bus.on('gps', () => { if (state) setState(null); });                            // прийшло місце — доступ є
  if (!S.onboarded) showOnboarding();
  else if (S.locLater) setState('later');                                          // «Не зараз» минулого разу — не питаємо самі, лише плашка
}
