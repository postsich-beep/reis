// (1.1.33) Вікно «Модуль OBD»: угорі — назва, стан зв'язку й перемикач «увімк./вимк.» (зелений), посередині — показання машини
// за групами (без показань — сірі «—»), унизу — «Назад». Відкривається значком «OBD» у заголовку швидких налаштувань.
// (1.1.35) Пристрій зчитування не підключено — перемикач неактивний і написано «Підключіть пристрій зчитування».
// (54) Свій модуль «Рейс»: «Знайти модуль» (пошук лише за кнопкою), список знайдених, «Забути»; рядок «шина · В · датчик · прошивка»;
// шина жива без знайомих показань / мовчить / лише помилки — кожне своїм текстом, а не «увімкніть запалювання».
import { bus, S } from './core.js';
import { $, ICON, esc } from './ui_base.js';
import { t } from './i18n.js';
import * as obd from './obd.js';

export const OBD_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5h17l-2.2 9H5.7z"/><path d="M7.6 10.6h.8M11.6 10.6h.8M15.6 10.6h.8M9.6 13.4h.8M13.6 13.4h.8"/></svg>';
let open = false;

// стан для значка у швидких налаштуваннях: { on — зелений (пристрій підключено й модуль увімкнено), txt — підпис для читача екрана }
export function tileState() {
  if (obd.isOn()) return { on: true, txt: t('obdTileOk') };
  return { on: false, txt: t(obd.st.conn ? 'obdTileOff' : 'obdTileNo') };
}

// (54) що сказала оболонка про помилку: відомі коди — зрозумілим текстом, решта — як є (раніше st.msg ніде не показувався)
function msgText(m) { if (!m) return ''; const k = 'obdErr_' + m; const s = t(k); return s && s !== k ? s : esc(m); }
function statusHtml() {
  const ok = obd.linkOk(), on = obd.isOn(), conn = obd.st.conn, dev = esc(obd.st.dev || t('obdDev')), ls = obd.st.linkState, mdemo = conn && obd.modDemo();
  const connecting = !conn && ls === 'search' && obd.supported(), err = !conn && ls === 'err';
  // пристрою немає — «підключіть пристрій зчитування»; є, але вимкнено — «увімкніть перемикач»; увімкнено без показань — що каже шина
  const head = obd.st.demo ? t('obdDemoHead') : mdemo && ok ? t('obdModDemoHead') : connecting ? t('obdConnecting', dev) : err ? t('obdErr') : !conn ? t('obdNoDev') : !on ? t('obdOffHead', dev) : t('obdOk', dev);
  const bs = conn && on && !ok ? obd.busState() : null;
  const busWhy = { alive: 'obdBusAlive', silent: 'obdBusSilent', errors: 'obdBusErrors', try: 'obdBusTry' }[bs] || 'obdNoData';
  const why = obd.st.demo ? t('obdDemoText') : mdemo && ok ? t('obdModDemoText') : connecting ? t('obdSearchHint') : err ? msgText(obd.st.msg) || t('obdNoDevText')
    : !conn ? t('obdNoDevText') + (obd.supported() ? '' : ' ' + t('obdNoSup')) : !on ? t('obdOffText') : ok ? '' : t(busWhy);
  const extra = conn && obd.st.msg ? msgText(obd.st.msg) : '';                   // напр., «зв'язок перервався — підключаюсь знову»
  const cls = ok && !mdemo ? 'ok' : obd.st.demo || mdemo ? 'demo' : on || connecting ? 'wait' : 'no';
  return `<div class="obd-st ${cls}"><i class="obd-dot"></i><div><b>${head}</b>${why ? `<small>${why}</small>` : ''}${extra ? `<small class="obd-msg">${extra}</small>` : ''}</div></div>`;
}
// (54) рядок «шина 250 кбіт/с · 27,8 В · датчик руху · прошивка 0.1.0» — те, що модуль каже сам про себе
function lineHtml() { const l = obd.statusLine(); return `<div class="obd-line" id="obdLine"${l ? '' : ' hidden'}>${esc(l)}${obd.modSim() ? `<b>${t('obdSimRole')}</b>` : ''}</div>`; }
// (54) пристрій: «Знайти модуль» → список знайдених → підключити; запам'ятований модуль — «Забути». Лише з Bluetooth-оболонкою.
function devHtml() {
  if (!obd.supported()) return '';
  const r = obd.remembered(), st = obd.st;
  if (r) {
    const demoBtn = st.conn && st.info ? (obd.modDemo() ? `<button class="obd-act" data-obd="mdemo0">${t('obdModDemoOff')}</button>` : !obd.linkOk() ? `<button class="obd-act" data-obd="mdemo">${t('obdModDemoBtn')}</button>` : '') : '';
    return `<div class="obd-dev"><div class="obd-devn"><small>${t('obdMine')}</small><b>${esc(r.name)}</b></div><button class="obd-forget" data-obd="forget">${t('obdForget')}</button></div>${demoBtn}`;
  }
  const rows = st.found.map(m => `<button class="obd-found" data-obd="pick" data-id="${esc(m.id)}"><b>${esc(m.name)}</b>${m.rssi != null ? `<small>${String(m.rssi).replace('-', '−')} ${t('obdU_dbm')}</small>` : ''}</button>`).join('');
  if (st.scan === 'scan') return `<div class="obd-scan"><i class="obd-spin"></i><div><b>${t('obdSearching')}</b><small>${t('obdSearchHint')}</small></div></div>`
    + (rows ? `<div class="obd-list"><small>${t('obdFoundPick')}</small>${rows}</div>` : '') + `<button class="obd-act" data-obd="stop">${t('obdFindStop')}</button>`;
  if (st.scan === 'done' && rows) return `<div class="obd-list"><small>${t('obdFoundPick')}</small>${rows}</div><button class="obd-act" data-obd="find">${t('obdFindAgain')}</button>`;
  if (st.scan === 'done') return `<div class="obd-none">${t('obdFoundNone')}</div><button class="obd-find" data-obd="find">${t('obdFindAgain')}</button>`;
  return `<button class="obd-find" data-obd="find">${ICON.search || ''}<span>${t('obdFind')}</span></button>`;
}
function rowsHtml() {
  const now = Date.now(), live = obd.linkOk() || obd.st.demo;
  return obd.GROUPS.map(g => `<div class="obd-g"><div class="obd-gh">${t('obdG_' + g)}</div>` + obd.PARAMS.filter(p => p.g === g).map(p => {
    const v = live ? obd.fresh(p.k, now) : null;
    return `<div class="obd-r${v == null ? ' na' : ''}" data-k="${p.k}"><span>${t('obdP_' + p.k)}</span><b>${obd.fmt(p, v)}</b></div>`;
  }).join('') + `</div>`).join('');
}
function html() {
  const on = obd.isOn(), conn = obd.st.conn;
  return `<div class="obd-head"><span class="obd-ic">${OBD_ICON}</span><h2>${t('obdTitle')}</h2>
      <button class="obd-sw${on ? ' on' : ''}${conn ? '' : ' dis'}" data-obd="sw" role="switch" aria-checked="${on}" aria-disabled="${!conn}" aria-label="${t(conn ? 'obdSwitch' : 'obdSwitchNo')}"><span>${t(on ? 'obdSwOn' : 'obdSwOff')}</span><i></i></button></div>
    <div class="obd-body" id="obdBody">${statusHtml()}${lineHtml()}${devHtml()}
      ${!obd.linkOk() && !obd.st.demo && !(obd.st.conn && obd.st.info) ? `<button class="obd-demo" data-obd="demo">${t('obdDemoBtn')}</button>` : obd.st.demo ? `<button class="obd-demo" data-obd="demo0">${t('obdDemoOff')}</button>` : ''}
      <div class="obd-rows" id="obdRows">${rowsHtml()}</div>
      <div class="obd-legal"><b>${t('obdLegalTitle')}</b>${t('obdLegal')}</div></div>
    <div class="obd-foot"><button class="btn obd-back" data-obd="back">${ICON.arrowL}<span>${t('obdBack')}</span></button></div>`;
}
function draw(full = true) {
  const box = $('obdBox'); if (!box || !open) return;
  if (full) { const st = ($('obdBody') || {}).scrollTop || 0; box.innerHTML = html(); const b = $('obdBody'); if (b) b.scrollTop = st; return; }
  // часте оновлення показань — лише значення, без перемальовування всього вікна
  const now = Date.now(), live = obd.linkOk() || obd.st.demo;
  { const l = $('obdLine'), s = obd.statusLine(); if (l && l.firstChild && l.firstChild.nodeType === 3 && l.firstChild.textContent !== s) l.firstChild.textContent = s; }
  for (const r of box.querySelectorAll('.obd-r')) { const p = obd.PARAMS.find(x => x.k === r.dataset.k), v = live ? obd.fresh(p.k, now) : null, s = obd.fmt(p, v), b = r.querySelector('b'); if (b.textContent !== s) b.textContent = s; r.classList.toggle('na', v == null); }
}
let lastKey = '';
const stateKey = () => [obd.st.conn, obd.isOn(), obd.st.link, obd.linkOk(), obd.st.demo, obd.st.dev, obd.st.linkState, obd.st.msg, obd.st.scan,
  obd.st.found.map(m => m.id + m.rssi).join(), (obd.remembered() || {}).id, obd.busState(), obd.modDemo(), !!obd.st.info, !!obd.statusLine()].join('|');
export function openObd() {
  const box = $('obdBox'); if (!box) return;
  open = true; box.hidden = false; document.body.classList.add('obd-on'); lastKey = stateKey(); draw(true);
}
export function closeObd() {
  if (!open) return; open = false;
  if (obd.st.demo) obd.demo(false);                 // приклад — лише поки вікно відкрите
  const box = $('obdBox'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('obd-on');
  bus.emit('obdClosed');
}
export const obdOpen = () => open;
function onClick(e) {
  const b = e.target.closest('[data-obd]'); if (!b) return;
  const k = b.dataset.obd;
  if (k === 'back') { closeObd(); return; }
  if (k === 'sw') {
    // без пристрою перемикач не діє: підказуємо, що зробити (рядок стану блимає)
    if (!obd.setOn(!obd.isOn())) { const s = $('obdBox').querySelector('.obd-st'); if (s) { s.classList.remove('nudge'); void s.offsetWidth; s.classList.add('nudge'); } }
    return;
  }
  if (k === 'demo') { obd.demo(true); return; }
  if (k === 'demo0') { obd.demo(false); return; }
  if (k === 'find') { obd.scan(); return; }
  if (k === 'stop') { obd.scanStop(); return; }
  if (k === 'pick') { obd.connect(b.dataset.id); return; }
  if (k === 'forget') { obd.forget(); return; }
  if (k === 'mdemo') { obd.modCmd('0501'); return; }
  if (k === 'mdemo0') { obd.modCmd('0500'); return; }
}
export function initObdUi() {
  obd.init();
  $('obdBox').addEventListener('click', onClick);
  bus.on('obd', () => { if (!open) return; const k = stateKey(); if (k !== lastKey) { lastKey = k; draw(true); } else draw(false); });
  // системна «Назад» — закриває вікно
  const prev = window.__reisBack;
  window.__reisBack = () => { if (open) { closeObd(); return true; } return prev ? prev() : false; };
}
