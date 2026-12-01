// Екран «Перевірка місця» (1.1.53) — протокол «Де я?» (locate.js) очима водія й оператора.
// Згори — стан («місце підтверджене» / «перевіряю» / «не знаю, де ви») і чим програма володіє: GPS, вишки, повороти, слово водія,
// відлік від точної точки — кожен рядок із позначкою ✓ / ✗ / —. Нижче — питання «Де ви зараз?»: здогадка програми, міста вздовж рейсу
// (лише ті, до яких фура могла доїхати), «Показати на карті», «Позначка стоїть правильно», «Не знаю».
// Відповідь людини — один ключ із двох, не істина: позначка стає туди, а кнопка ліворуч блимає, доки не з'явиться другий ключ.
import { bus, fmtDist } from './core.js';
import { pos, placeAtD, locEvidence } from './nav.js';
import { loc, keysNow, declare, answer } from './locate.js';
import { g, rerouteFromNet } from './guide.js';
import { $, ICON, toast, definePanel, openPanel, closePanel, refresh, currentPanel, esc } from './ui_base.js';
import { t } from './i18n.js';

const mins = s => s == null ? '' : s < 90 ? t('whSec', Math.max(1, Math.round(s))) : s < 5400 ? t('whMin', Math.round(s / 60)) : t('whHour', Math.round(s / 360) / 10);
// рядок джерела: [позначка, текст]
function keyRow(k, ev) {
  const km = m => fmtDist(Math.max(0, m));
  if (k.src === 'gps') {
    if (k.ok) return ['ok', t('whGpsOk', Math.round(k.acc || 0))];
    if (k.pend != null) return ['bad', t('whGpsPend', km(k.pend))];
    if (k.spoof) return ['bad', t('whGpsSpoof')];
    return ['no', k.age == null ? t('whGpsNone') : t('whGpsAgo', mins(k.age))];
  }
  if (k.src === 'net') {
    if (k.side) return ['bad', t('whNetSide', k.side.acc, km(k.side.off))];
    if (k.ok) return ['ok', t(k.twin ? 'whNetOk2' : 'whNetOk', k.acc, km(k.dd))];
    if (k.bad) return ['bad', t('whNetBad', k.acc, km(k.dd))];
    if (k.dd != null) return ['no', t('whNetFar', k.acc, km(k.dd))];
    return ['no', t('whNetNone')];
  }
  if (k.src === 'turn') {
    if (k.ok) return ['ok', t(k.n >= 2 ? 'whTurnOk2' : 'whTurnOk', km(k.dist))];
    if (k.bad) return ['bad', t('whTurnBad')];
    return ['no', t('whTurnNone')];
  }
  if (k.src === 'seek') return ['ok', t('whSeekOk', k.n)];
  if (k.src === 'human') return k.ok ? ['ok', t('whHumanOk', mins(k.ago), km(k.dist))] : ['no', t('whHumanNone')];
  if (k.src === 'cont') {
    if (k.ok) return [k.w >= 1 ? 'ok' : 'half', t('whContOk', mins(k.age), km(k.dist))];
    const a = k.age != null ? k.age : k.corAge;
    return ['no', a == null ? t('whContNone') : t('whContOld', mins(a))];
  }
  return ['no', ''];
}
const MARK = { ok: '✓', half: '✓', bad: '✗', no: '—' };
const WHY = { start: 'whyStart', nowhere: 'whyNowhere', grow: 'whyGrow', wait: 'whyWait', turns: 'whyTurns', net: 'whyNet', gps: 'whyGps', claim: 'whyClaim', human: 'whyHuman', seek: 'whySeek', unknown: 'whyUnknown', off: 'whyOff' };
let showAll = false, sure = null, asking = false;

function towns(ev) {
  const all = ((g.trip && g.trip.towns) || []).filter(x => x.d > 500 && x.name).sort((a, b) => a.d - b.d);
  const cor = ev.cor, inC = x => !cor || (x.d >= cor.lo - 3000 && x.d <= cor.hi + 3000);
  let list = showAll ? all : all.filter(inC);
  // довгий коридор — не весь список: до восьми найближчих до позначки (чи до початку коридору), по порядку шляху
  if (!showAll && list.length > 8) { const ref = ev.rd != null && !ev.unconf ? ev.rd : cor ? cor.d : 0; list = list.slice().sort((a, b) => Math.abs(a.d - ref) - Math.abs(b.d - ref)).slice(0, 8).sort((a, b) => a.d - b.d); }
  return { list, more: all.length > list.length, inC };
}
function html() {
  const ev = locEvidence(), keys = keysNow(ev, loc.st === 'ok'), st = ev.mode === 'gps' ? 'ok' : loc.st;
  const head = `<div class="wh-state wh-${st}"><b>${t(st === 'ok' ? 'whStOk' : st === 'check' ? 'whStCheck' : 'whStLost')}</b>` +
    (st !== 'ok' && WHY[loc.why] ? `<div>${esc(t(WHY[loc.why]))}</div>` : '') + '</div>';
  const rows = keys.filter(k => k.src !== 'seek' || k.ok).map(k => { const [m, txt] = keyRow(k, ev); return `<div class="item wh-key wh-k-${m}"><i>${MARK[m]}</i><div class="grow"><div class="t">${t('whSrc_' + k.src)}</div><div class="muted">${esc(txt)}</div></div></div>`; }).join('');
  const hasMarker = ev.mode === 'dr' && ev.rd != null;
  let q = '';
  if (ev.mode === 'gps' && !asking) q = `<div class="btns"><button class="btn wide" data-w="declare">${t('whDeclare')}</button></div>`;
  else if (st === 'ok' && !asking) q = `<div class="muted wh-note">${t('whOkNote')}</div><div class="btns"><button class="btn wide" data-w="declare">${t('whDeclare')}</button></div>`;
  else {
    const T = towns(ev), row = (w, name, sub, cls = '') => `<button class="item wh-row ${cls}" data-w="${w}"><div class="grow"><div class="t">${esc(name)}</div>${sub ? `<div class="muted">${esc(sub)}</div>` : ''}</div></button>`;
    const out = [];
    // вишки показали місце осторонь рейсу, позначка вже там: головна дія — рейс звідси (у режимі «сам» він уже прокладається)
    if (loc.why === 'off' && !ev.onRoute) out.push(row('reroute', t('whReroute'), t('whRerouteSub'), 'wh-hyp'));
    if (loc.hyp && ev.unconf) out.push(row('d:' + loc.hyp.d + ':600', t('whHyp', fmtDist(loc.hyp.d)), t(loc.hyp.n >= 2 ? 'whHypTurns' : 'whHypTurn'), 'wh-hyp'));
    if (ev.net && (ev.unconf || !hasMarker)) out.push(row('d:' + Math.round(ev.net.d) + ':' + Math.round(Math.max(600, ev.net.acc)), t('whHyp', fmtDist(ev.net.d)), t('whHypNet', Math.round(ev.net.acc)), 'wh-hyp'));
    if (hasMarker && !ev.unconf) out.push(row('ok', t('whMarkerOk'), t('whMarkerOkSub', fmtDist(ev.rd))));
    for (const x of T.list) {
      const far = !T.inC(x), key = 'd:' + Math.round(x.d) + ':1500';
      out.push(row(key, t('whNear', x.name), sure === key ? t('whSure') : fmtDist(x.d) + ' ' + t('fromStart') + (far ? ' · ' + t('whFar') : ''), sure === key ? 'wh-sure' : far ? 'wh-far' : ''));
    }
    if (T.more) out.push(row('all', t('whAllTowns'), ''));
    out.push(row('map', t('whMap'), t('whMapSub')));
    out.push(row('d:0:400', t('whereStart'), (g.trip && g.trip.a && g.trip.a.label) || ''));
    out.push(row('unknown', t('whUnknown'), t('whUnknownSub')));
    q = `<div class="wh-q">${t('whereTitle')}</div><div class="muted wh-note">${t(ev.cor ? 'whAskNote' : 'whAskNoteAll', ev.cor ? mins(ev.cor.age) : '')}</div><div class="list wh-list">${out.join('')}</div>`;
  }
  const keysBox = `<div class="list wh-keys">${rows}</div>`;
  // питання — одразу під станом (водієві треба відповісти, а не читати); що кажуть джерела — нижче
  return st !== 'ok' || asking ? head + q + `<div class="wh-q wh-q2">${t('whKeysTitle')}</div>` + keysBox : head + keysBox + q;
}
definePanel('where', {
  title: () => t('whTitle'),
  render(body, arg) {
    if (arg && arg.ask) asking = true;
    body.innerHTML = html();
    body.onclick = e => {
      const b = e.target.closest('[data-w]'); if (!b) return;
      const w = b.dataset.w;
      if (w === 'declare') { const r = declare('driver'); asking = true; if (r.res === 'confirmed') toast(t('locConfirmed'), 'green', 6000, undefined, { reply: true }); refresh('where'); return; }
      if (w === 'all') { showAll = true; refresh('where'); return; }
      if (w === 'reroute') { const ok = rerouteFromNet(true); done(t(ok ? 'whRerouteGo' : 'snapFail')); return; }
      if (w === 'ok') { answer('ok'); done(t('whThanksOk')); return; }
      if (w === 'unknown') { answer('unknown'); done(t('whThanksUnknown')); return; }
      if (w === 'map') { answer('map'); done(t('whMapHow'), 9000); return; }
      if (w.startsWith('d:')) {
        const [, d, sig] = w.split(':').map(Number), ev = locEvidence(), cor = ev.cor;
        // далі, ніж можна було доїхати від останньої точки GPS, — перепитуємо один раз (людина теж помиляється)
        if (cor && (d < cor.lo - 3000 || d > cor.hi + 3000) && sure !== w) { sure = w; refresh('where'); return; }
        bus.emit('locAnswer', { kind: 'place', d, inCor: !cor || (d >= cor.lo - 3000 && d <= cor.hi + 3000), st: loc.st });
        if (placeAtD(d, sig || 400)) done(t('whPlaced')); else toast(t('snapFail'), 'yellow', 6000, undefined, { reply: true });
      }
    };
  },
  close() { asking = false; showAll = false; sure = null; }
});
function done(msg, ms = 6000) { closePanel(); toast(msg, 'green', ms, undefined, { reply: true }); }
// стан змінився, поки екран відкритий, — перемалювати
bus.on('locState', () => refresh('where'));
/** Відкрити екран; ask — одразу з питанням «Де ви зараз?» (людина сама сказала, що позначка не там). */
export function openWhere(ask = false) { if (currentPanel() === 'where') { if (ask) { asking = true; refresh('where'); } return; } openPanel('where', { ask }); }
export const whereIcon = () => ICON.where;
