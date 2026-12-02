// Екран «Перевірка місця» (1.1.53) — протокол «Де я?» (locate.js) очима водія й оператора.
// Згори — стан («місце підтверджене» / «перевіряю» / «не знаю, де ви») і чим програма володіє: GPS, вишки, повороти, слово водія,
// відлік від точної точки — кожен рядок із позначкою ✓ / ✗ / —. Нижче — питання «Де ви зараз?»: здогадка програми, міста вздовж рейсу
// (лише ті, до яких фура могла доїхати), «Показати на карті», «Позначка стоїть правильно», «Не знаю».
// Відповідь людини — один ключ із двох, не істина: позначка стає туди, а кнопка ліворуч блимає, доки не з'явиться другий ключ.
import { bus, fmtDist, sleep } from './core.js';
import { pos, placeAtD, locEvidence, navRoute } from './nav.js';
import { loc, keysNow, declare, answer } from './locate.js';
import { view as agView, agHint, agReset } from './agent.js';
import { S } from './core.js';
import { routeCps } from './nav.js';
import { g, rerouteFromNet, say } from './guide.js';
import { $, ICON, toast, definePanel, openPanel, closePanel, refresh, currentPanel, esc } from './ui_base.js';
import { KINDS as LMK_KINDS } from './lmk.js';
import * as P from './platform.js';
import { TYPES } from './stopsdb.js';
import { buildLandmarks, landmarkList, matchLandmark } from './landmarks.js';
import { chat } from './chat.js';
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
// (1.1.55) «Орієнтир»: список того, що водій бачить за вікном (landmarks.js), і «сказати, що бачите»
const lm = { open: false, more: 0, rows: [], heard: null, mic: false, err: '' };
const LM_TY = { f: 'lmTyFuel', e: 'lmTyFood', m: 'lmTyMotel', s: 'lmTySvc', p: 'lmTyPark', c: 'lmTyCam', vp: 'lmTyVp', town: 'lmTyTown', turn: '',
  shop: 'lmTyShop', pharm: 'lmTyPharm', post: 'lmTyPost', church: 'lmTyChurch', car: 'lmTyCar', stop: 'lmTyStop', rail: 'lmTyRail', tall: 'lmTyTall',
  gov: 'lmTyGov', school: 'lmTySchool', med: 'lmTyMed', lodge: 'lmTyLodge', memo: 'lmTyMemo', cem: 'lmTyCem', road: 'lmTyRoad', place: 'lmTyPlace', other: '' };
const LM_COLOR = { vp: '#7c3aed', town: '#f2f3f5', turn: '#c8202c', ...Object.fromEntries(Object.values(LMK_KINDS).map(k => [k.ty, k.color])) };      // населений пункт — білий, як знак; з'їзд — червоний, як номер траси
function lmCtx(ev, extra = {}) { return { rd: ev.mode === 'dr' || ev.mode === 'gps' ? ev.rd : null, unconf: !!ev.unconf, cor: ev.cor || null, net: ev.net || null, ...extra }; }      // landmarkList сам зважить «не вірити позначці»
function lmAll() { const idx = navRoute(); return idx ? buildLandmarks(idx, (g.route && g.route.mans) || []) : []; }
const lmTitle = x => x.ty === 'f' ? (x.name === 'АЗС' ? x.name : t('lmFuel', x.name)) : x.ty === 'turn' ? t('lmTurn', x.name) : x.ty === 'c' ? t('lmCam') : x.name || t(x.ty === 'p' ? 'lmPark' : 'lmSvc');
function lmSub(x) {
  const rel = x.rel == null ? t('lmKm', fmtDist(x.d)) : Math.abs(x.rel) < 150 ? t('lmHere') : t(x.rel > 0 ? 'lmAhead' : 'lmBehind', fmtDist(Math.abs(x.rel)));
  return [LM_TY[x.ty] ? t(LM_TY[x.ty]) : '', rel, x.side ? t(x.side === 'r' ? 'lmR' : x.side === 'l' ? 'lmL' : 'lmB') : ''].filter(Boolean).join(' · ');
}
function lmRow(x) {
  const key = 'lm:' + x.k, color = (TYPES[x.ty] && TYPES[x.ty].color) || LM_COLOR[x.ty] || '#5a6470';
  return `<button class="item wh-row wh-lm${sure === key ? ' wh-sure' : x.inCor ? '' : ' wh-far'}" data-w="${key}"><i class="wh-dot" style="background:${color}"></i><div class="grow"><div class="t">${esc(lmTitle(x))}</div><div class="muted">${esc(sure === key ? t('whSure') : lmSub(x) + (x.inCor ? '' : ' · ' + t('whFar')))}</div></div></button>`;
}
/** Екран «Що ви проїжджаєте?»: сказати голосом, список за порядком шляху, «Ще орієнтири», карта, назад. */
function lmHtml(ev) {
  const all = lmAll(), h = lm.heard;
  const L = h && h.cands.length ? { rows: h.cands, more: false } : landmarkList(all, lmCtx(ev, { more: lm.more }));
  lm.rows = L.rows;
  const say1 = P.canListen() ? `<button class="item wh-row wh-say${lm.mic ? ' on' : ''}" data-w="lmSay"><i class="wh-mic">${ICON.mic}</i><div class="grow"><div class="t">${t(lm.mic ? 'lmListening' : 'lmSay')}</div><div class="muted">${t('lmSaySub')}</div></div></button>` : '';
  const heard = lm.err ? `<div class="muted wh-note wh-lm-heard">${t(lm.err)}</div>` : h ? `<div class="muted wh-note wh-lm-heard">${esc(t('lmHeard', h.heard))}${h.cands.length ? '' : ' ' + t('lmNoMatch')}</div>` : '';
  const rows = L.rows.length ? L.rows.map(lmRow).join('') : `<div class="muted wh-note">${t('lmEmpty')}</div>`;
  return `<div class="wh-q">${t('lmTitle')}</div><div class="muted wh-note">${t('lmNote')}</div><div class="list wh-list">${say1}</div>${heard}<div class="list wh-list">${rows}` +
    (L.more ? `<button class="item wh-row" data-w="lmMore"><div class="grow"><div class="t">${t('lmMore')}</div></div></button>` : '') +
    `<button class="item wh-row" data-w="map"><div class="grow"><div class="t">${t('whMap')}</div><div class="muted">${t('whMapSub')}</div></div></button>` +
    `<button class="item wh-row" data-w="lmBack"><div class="grow"><div class="t">${t('lmBack')}</div></div></button></div>`;
}
function lmPlace(x, key, by) {
  const inCor = x.inCor !== false;
  // далі, ніж можна було доїхати, — перепитуємо один раз (як із містами)
  if (!inCor && sure !== key) { sure = key; refresh('where'); return false; }
  bus.emit('locAnswer', { kind: 'landmark', ty: x.ty, by, d: Math.round(x.d), sig: x.sig, inCor, st: loc.st });
  if (!placeAtD(x.d, x.sig)) { toast(t('snapFail'), 'yellow', 6000, undefined, { reply: true }); return false; }
  done(t('lmPlaced', lmTitle(x)));
  return true;
}
async function lmListen() {
  if (lm.mic) { P.stopListen(); return; }
  try { P.stopSpeak(); } catch (_) {}
  // слухач у програмі один (platform.js): якщо слухає чат — спершу зупиняємо його (як у пошуку)
  if (chat.listening || chat.live) { chat.live = false; P.stopListen(); await sleep(200); }
  lm.mic = true; lm.err = ''; lm.heard = null; refresh('where');
  let text = '', err = '';
  try { text = await P.listen(); } catch (e) { err = String(e && e.message || e || 'stt'); }
  lm.mic = false;
  if (currentPanel() !== 'where' || !lm.open) return;
  if (err) { lm.err = /denied|not-allowed|permission/i.test(err) ? 'lmMicDenied' : 'lmMicErr'; refresh('where'); return; }
  if (!String(text).trim()) { lm.err = 'lmNoHear'; refresh('where'); return; }
  const ev = locEvidence(), m = matchLandmark(text, landmarkList(lmAll(), lmCtx(ev, { full: true })).rows);
  bus.emit('locHeard', { n: m.cands.length, pick: !!m.pick, words: m.words.length });
  // збіг один і в межах досяжності — ставимо одразу й кажемо вголос, що зрозуміли; інакше — список на вибір
  if (m.pick && m.pick.inCor) { lm.heard = null; say(t('lmSayPlaced', lmTitle(m.pick))); lmPlace(m.pick, 'lm:' + m.pick.k, 'voice'); return; }
  lm.heard = m; refresh('where');
}

function towns(ev) {
  const all = ((g.trip && g.trip.towns) || []).filter(x => x.d > 500 && x.name).sort((a, b) => a.d - b.d);
  const cor = ev.cor, inC = x => !cor || (x.d >= cor.lo - 3000 && x.d <= cor.hi + 3000);
  let list = showAll ? all : all.filter(inC);
  // довгий коридор — не весь список: до восьми найближчих до позначки (чи до початку коридору), по порядку шляху
  if (!showAll && list.length > 8) { const ref = ev.rd != null && !ev.unconf ? ev.rd : cor ? cor.d : 0; list = list.slice().sort((a, b) => Math.abs(a.d - ref) - Math.abs(b.d - ref)).slice(0, 8).sort((a, b) => a.d - b.d); }
  return { list, more: all.length > list.length, inC };
}
// чотири найімовірніші орієнтири (за вагою близькості до позначки чи іншої опори), за порядком шляху
const nearest = (rows, n) => rows.slice().sort((a, b) => b.wt - a.wt).slice(0, n).sort((a, b) => a.d - b.d);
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
    // (1.1.55, розбір інтерфейсу) «вага слова 0,4» — мова розробника: показуємо лише в режимі «Допомога в розробці»
    (a.on ? `<div class="muted wh-note">${esc(dip)} ${S.devHelp ? t('agTrust', String(a.trust).replace('.', ',')) + ' ' : ''}${esc(a.acts ? t('agRoleAct') : a.toGo == null ? t('agRoleBad') : t('agRoleAdv', a.toGo))}</div>` : '');
}
function html() {
  const ev = locEvidence(), keys = keysNow(ev, loc.st === 'ok'), st = ev.mode === 'gps' ? 'ok' : loc.st;
  if (lm.open) return lmHtml(ev);
  // (1.1.55, власник: «верхня плашка „Місце підтверджене" не потрібна») спокійний стан видно й так: кнопка «Де я?» не блимає
  const head = st === 'ok' ? '' : `<div class="wh-state wh-${st}"><b>${t(st === 'check' ? 'whStCheck' : 'whStLost')}</b>` +
    (WHY[loc.why] ? `<div>${esc(t(WHY[loc.why]))}</div>` : '') + '</div>';
  // (1.1.55, власник) рядок людини — «Орієнтир», і він діє: дотик відкриває список того, що поруч на рейсі
  const rows = keys.filter(k => k.src !== 'seek' || k.ok).map(k => { const [m, txt] = keyRow(k, ev), act = k.src === 'human';
    return `<${act ? 'button data-w="lm"' : 'div'} class="item wh-key${act ? ' wh-act' : ''} wh-k-${m}"><i>${MARK[m]}</i><div class="grow"><div class="t">${t('whSrc_' + k.src)}</div><div class="muted">${esc(txt)}</div></div>${act ? '<span class="wh-go">›</span>' : ''}</${act ? 'button' : 'div'}>`; }).join('');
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
    // (1.1.55) те, що за вікном: до чотирьох орієнтирів біля позначки (чи біля місця від вишок) і вхід у повний список із голосом
    { const L = landmarkList(lmAll(), lmCtx(ev)); lm.rows = L.rows.length > 4 ? nearest(L.rows, 4) : L.rows;
      lm.rows.forEach(x => out.push(lmRow(x)));
      out.push(row('lm', t('lmOpen'), t(P.canListen() ? 'lmOpenSubSay' : 'lmOpenSub'))); }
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
      if (w === 'lm') { lm.open = true; lm.more = 0; lm.heard = null; lm.err = ''; sure = null; refresh('where'); body.scrollTop = 0; return; }
      if (w === 'lmBack') { lm.open = false; lm.heard = null; lm.err = ''; sure = null; refresh('where'); return; }
      if (w === 'lmMore') { lm.more += 60; lm.heard = null; refresh('where'); return; }
      if (w === 'lmSay') { lmListen(); return; }
      if (w.startsWith('lm:')) { const x = lm.rows.find(r => r.k === w.slice(3)); if (x) lmPlace(x, w, 'tap'); return; }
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
  close() { asking = false; showAll = false; sure = null; if (lm.mic) { try { P.stopListen(); } catch (_) {} } lm.open = false; lm.more = 0; lm.heard = null; lm.err = ''; lm.mic = false; }
});
function done(msg, ms = 6000) { closePanel(); toast(msg, 'green', ms, undefined, { reply: true }); }
// стан змінився, поки екран відкритий, — перемалювати
bus.on('locState', () => refresh('where'));
/** Відкрити екран; ask — одразу з питанням «Де ви зараз?» (людина сама сказала, що позначка не там). */
export function openWhere(ask = false) { if (currentPanel() === 'where') { if (ask) { asking = true; refresh('where'); } return; } openPanel('where', { ask }); }
export const whereIcon = () => ICON.where;
// (1.1.59) орієнтири з офлайн-бази вздовж рейсу пораховані (чи довантажились) — список «Орієнтир» оновлюється сам
bus.on('lmk', () => { if (currentPanel() === 'where') refresh('where'); });
