// Екран «Перевірка місця» (1.1.53) — протокол «Де я?» (locate.js) очима водія й оператора.
// Згори — стан («місце підтверджене» / «перевіряю» / «не знаю, де ви») і чим програма володіє: GPS, вишки, повороти, слово водія,
// відлік від точної точки — кожен рядок із позначкою ✓ / ✗ / —. Нижче — питання «Де ви зараз?»: здогадка програми, міста вздовж рейсу
// (лише ті, до яких фура могла доїхати), «Показати на карті», «Позначка стоїть правильно», «Не знаю».
// Відповідь людини — один ключ із двох, не істина: позначка стає туди, а кнопка ліворуч блимає, доки не з'явиться другий ключ.
import { bus, fmtDist } from './core.js';
import { pos, placeAtD, locEvidence } from './nav.js';
import { loc, keysNow, declare, answer } from './locate.js';
import { view as agView, agHint, agReset } from './agent.js';
import { S } from './core.js';
import { routeCps } from './nav.js';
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
  if (k.src === 'agent') {
    if (k.ok) return [k.w >= 0.7 ? 'ok' : 'half', t('whAgOk', km(k.dd))];
    if (k.bad || k.far) return [k.bad ? 'bad' : 'no', t('whAgBad', km(k.dd))];
    if (k.d != null) return ['no', t('whAgFar', km(k.dd || 0))];
    return ['no', t(k.st === 'near' ? 'whAgNear' : 'whAgSearch', k.n || 0)];
  }
  if (k.src === 'human') return k.ok ? ['ok', t('whHumanOk', mins(k.ago), km(k.dist))] : ['no', t('whHumanNone')];
  if (k.src === 'cont') {
    if (k.ok) return [k.w >= 1 ? 'ok' : 'half', t('whContOk', mins(k.age), km(k.dist))];
    const a = k.age != null ? k.age : k.corAge;
    return ['no', a == null ? t('whContNone') : t('whContOld', mins(a))];
  }
  return ['no', ''];
}
const MARK = { ok: '✓', half: '✓', bad: '✗', no: '—' };
const WHY = { start: 'whyStart', nowhere: 'whyNowhere', grow: 'whyGrow', wait: 'whyWait', turns: 'whyTurns', net: 'whyNet', gps: 'whyGps', claim: 'whyClaim', human: 'whyHuman', seek: 'whySeek', unknown: 'whyUnknown', off: 'whyOff', agent: 'whyAgent' };
let showAll = false, sure = null, asking = false;

function towns(ev) {
  const all = ((g.trip && g.trip.towns) || []).filter(x => x.d > 500 && x.name).sort((a, b) => a.d - b.d);
  const cor = ev.cor, inC = x => !cor || (x.d >= cor.lo - 3000 && x.d <= cor.hi + 3000);
  let list = showAll ? all : all.filter(inC);
  // довгий коридор — не весь список: до восьми найближчих до позначки (чи до початку коридору), по порядку шляху
  if (!showAll && list.length > 8) { const ref = ev.rd != null && !ev.unconf ? ev.rd : cor ? cor.d : 0; list = list.slice().sort((a, b) => Math.abs(a.d - ref) - Math.abs(b.d - ref)).slice(0, 8).sort((a, b) => a.d - b.d); }
  return { list, more: all.length > list.length, inC };
}
// «біля <міста>» — найближче місто рейсу в межах 4 км; інакше — кілометр від початку
function whereName(d) {
  let best = null; for (const x of ((g.trip && g.trip.towns) || [])) if (x.name && Math.abs(x.d - d) < 4000 && (!best || Math.abs(x.d - d) < Math.abs(best.d - d))) best = x;
  return best ? t('whNear', best.name) : t('whKm', fmtDist(d));
}
// що розрізнить версії: найближчий контрольний поворот попереду кожної
function nextTurn(d) {
  const c = routeCps().find(x => x.d > d + 100); if (!c) return '';
  return t(c.ang > 0 ? 'whAgNextR' : 'whAgNextL', fmtDist(c.d - d));
}
/** Картка «Штурман»: що він зараз думає (версії «де ми» з вагами), його атестат і вимикач. */
function agCard(ev) {
  const a = agView(), d = a.drills;
  let body = '';
  if (!a.on) body = `<div class="muted">${t('agOff')}</div>`;
  else if (a.st === 'gps') body = `<div class="muted">${t(a.drilling ? 'agGpsDrill' : 'agGps')}</div>`;
  else if (a.st === 'idle') body = `<div class="muted">${t('agIdle')}</div>`;
  else {
    const head = a.st === 'found' ? t('agFound', fmtDist(a.d), a.sig) : a.st === 'near' ? t('agNearly', fmtDist(a.d), a.sig) : t('agSearch', a.n || a.peaks.length);
    const rows = a.peaks.slice(0, 4).map(p => { const far = ev.rd == null || ev.unconf || Math.abs(p.d - ev.rd) > Math.max(800, 3 * p.sig);
      return `<button class="item wh-row wh-ag${far ? '' : ' wh-ag-here'}" data-w="ag:${Math.round(p.d)}:${Math.max(200, Math.round(p.sig))}"><div class="grow"><div class="t">${esc(whereName(p.d))} · ${Math.round(p.mass * 100)} %</div><div class="muted">${esc(fmtDist(p.d) + ' ' + t('fromStart') + ' · ±' + p.sig + ' м' + (nextTurn(p.d) ? ' · ' + nextTurn(p.d) : '') + (far ? '' : ' · ' + t('agHere')))}</div></div></button>`; }).join('');
    body = `<div class="wh-ag-head${a.st === 'found' ? ' ok' : ''}">${esc(head)}</div>` + (a.odd ? `<div class="muted wh-ag-odd">${t('agOdd')}</div>` : '') + (a.st !== 'found' || a.peaks.length > 1 ? rows : rows) + (a.st === 'search' && a.peaks.length > 1 ? `<div class="muted wh-note">${t('agTapNote')}</div>` : '');
  }
  const dip = d.n ? t('agDiploma', d.n, d.ok, d.bad, d.none) + (d.km != null ? ' ' + t('agDiplomaKm', String(d.km).replace('.', ',')) : '') : t('agDiploma0');
  return `<div class="wh-q wh-q2 wh-ag-title"><span>${t('agTitle')}</span><button class="btn sm" data-w="agToggle">${t(a.on ? 'agTurnOff' : 'agTurnOn')}</button></div>` + body +
    (a.on ? `<div class="muted wh-note">${esc(dip)} ${t('agTrust', String(a.trust).replace('.', ','))} ${esc(a.acts ? t('agRoleAct') : a.toGo == null ? t('agRoleBad') : t('agRoleAdv', a.toGo))}</div>` : '');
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
  const agent = agCard(ev);
  return st !== 'ok' || asking ? head + q + agent + `<div class="wh-q wh-q2">${t('whKeysTitle')}</div>` + keysBox : head + keysBox + q + (ev.mode === 'gps' && !S.devHelp ? '' : agent);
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
      if (w === 'agToggle') { S.shturman = S.shturman === false; refresh('where'); return; }
      if (w.startsWith('ag:')) {                                          // версія Штурмана: людина з нею згодна — позначка туди (слово людини + Штурман)
        const [, d, sig] = w.split(':').map(Number);
        bus.emit('locAnswer', { kind: 'agent', d, st: loc.st });
        if (placeAtD(d, sig || 400)) done(t('whPlaced')); else toast(t('snapFail'), 'yellow', 6000, undefined, { reply: true });
        return;
      }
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
