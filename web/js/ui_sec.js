// (1.1.42) Екрани пакета безпеки: код групи позначок, «Пройдений шлях» (мої проїзди, згода «Безпечний шлях»),
// перенесення даних у файл і назад, журнал порушень захисту сторінки (CSP).
import { bus, log, S, maskKey } from './core.js';
import * as P from './platform.js';
import { $, toast, definePanel, openPanel, closePanel, currentPanel, refresh, esc, toggleRow } from './ui_base.js';
import { t } from './i18n.js';
import { CODE_MIN, codeOk, normCode, newCode, subtleOk } from './sec.js';
import * as safe from './safe.js';
import * as bk from './backup.js';
import { g } from './guide.js';

/* ---------- код групи (Налаштування → Сповіщення) ---------- */
const repKeyHint = () => !subtleOk() ? t('repKeyNoCrypto') : codeOk(S.repKey) ? t('repKeyOn', maskKey(normCode(S.repKey))) : t('repKeyNone');
export function repKeyHtml() {
  return `<div class="form" style="margin-top:8px"><label class="full">${t('setRepKey')}<input id="s_repKey" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(S.repKey)}" placeholder="${esc(t('setRepKeyPh'))}"></label></div>
  <div class="muted" id="repKeyHint" style="margin:6px 2px 0">${esc(repKeyHint())}</div>
  <div class="btns"><button class="btn sm" data-act="repKeyShow">${t('repKeyShow')}</button><button class="btn sm" data-act="repKeyNew">${t('repKeyNew')}</button></div>`;
}
/** Поле коду змінили. false — значення не прийнято (закоротке). */
export function repKeySet(inp) {
  const v = String(inp.value || '').trim();
  if (v && !codeOk(v)) { toast(t('repKeyShort', CODE_MIN), 'yellow', 6000); inp.value = S.repKey; return false; }
  S.repKey = v; const h = $('repKeyHint'); if (h) h.textContent = repKeyHint();
  return true;
}
export function repKeyAct(a, b) {
  const inp = $('s_repKey'); if (!inp) return;
  if (a === 'repKeyShow') { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; b.textContent = t(show ? 'repKeyHide' : 'repKeyShow'); }
  else if (a === 'repKeyNew') { const c = newCode(); inp.value = c; inp.type = 'text'; repKeySet(inp); toast(t('repKeyMade'), 'green', 8000); }
}

/* ---------- Налаштування → Пройдений шлях ---------- */
const sendDesc = () => !safe.consented() ? t('setd_safeSend_off') : codeOk(S.repKey) ? t('setd_safeSend_on') : t('setd_safeSend_nokey');
export const trailHtml = () => `<div class="sec">${t('secTrail')}</div>
  <div class="list">${toggleRow('safePrep', t('set_safePrep'), t('setd_safePrep'), S.safePrep !== false)}${toggleRow('safeSend', t('set_safeSend'), sendDesc(), safe.consented())}</div>
  <div class="btns"><button class="btn" data-act="spMy">${t('spMy')}</button><button class="btn" data-act="spDel">${t('spDel')}</button></div>`;
/** Перемикачі «Пройденого шляху». true — оброблено тут (рядок перемальовано). */
export function trailToggle(k, row) {
  if (k === 'safeSend') {
    if (safe.consented()) { safe.revoke(); toast(t('spRevoked'), '', 6000); }
    else { openPanel('safeAsk'); return true; }                                 // увімкнути можна лише на екрані згоди
  } else if (k === 'safePrep') S.safePrep = S.safePrep === false;
  else return false;
  if (row) { const on = k === 'safeSend' ? safe.consented() : S.safePrep !== false, sw = row.querySelector('.sw'); sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on); const sm = row.querySelector('small'); if (k === 'safeSend' && sm) sm.textContent = sendDesc(); }
  return true;
}
export async function trailAct(a) {
  if (a === 'spMy') { openPanel('myPasses'); return true; }
  if (a === 'spDel') { const n = await safe.wipe(); toast(t(n ? 'spDelDoneSent' : 'spDelDone'), 'green', 6000, undefined, { reply: true }); refresh('myPasses'); return true; }
  return false;
}

/* ---------- екран згоди «Безпечний шлях» ---------- */
definePanel('safeAsk', {
  title: () => t('spAskTitle'), back: 'setMore',          // (п. 18) вхід сюди — у «Налаштування → Додатково»
  render(body) {
    body.innerHTML = `<div class="card sp-ask"><p>${t('spAsk1')}</p><p>${t('spAsk2')}</p><p>${t('spAsk3')}</p><p>${t('spAsk4')}</p><p class="sp-warn"><b>${t('spAsk5')}</b></p></div>
      <div class="btns sp-ask-b"><button class="btn pri" data-sp="yes">${t('spYes')}</button><button class="btn" data-sp="no">${t('spNo')}</button></div>`;
    body.onclick = e => {
      const b = e.target.closest('[data-sp]'); if (!b) return;
      if (b.dataset.sp === 'yes') { safe.consent(); toast(t(codeOk(S.repKey) ? 'spYesDone' : 'spYesNoKey'), 'green', 8000); }
      else safe.decline();
      closePanel();
    };
  },
  close() { if (!S.safeAsked) safe.decline(); }                                   // закрили галочкою чи «Назад» — це «Не зараз», не згода
});

/* ---------- «Мої проїзди» ---------- */
const MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
const monthName = m => { const [y, mm] = String(m).split('-'); return (MONTHS[+mm - 1] || mm) + ' ' + y; };
const dayTime = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
function tripState(tr) {
  if (tr.skip) return t('spSt_skip');
  if (tr.sent) return t('spSt_sent', dayTime(tr.sent));
  if (!safe.consented()) return t('spSt_off');
  return t('spSt_due', dayTime(tr.due));
}
function passesHtml() {
  const L = safe.sp.trips.slice().sort((a, b) => b.at - a.at);
  const grpKeys = Object.keys(safe.sp.grp), grpN = grpKeys.reduce((a, k) => a + Object.keys(safe.sp.grp[k]).length, 0);
  let h = `<div class="muted" style="margin:0 2px 10px">${t('spMyIntro')}</div>
    <div class="list">${toggleRow('safeSend', t('set_safeSend'), sendDesc(), safe.consented())}</div>`;
  if (grpN) h += `<div class="muted" style="margin:8px 2px">${esc(t('spGroupN', grpN, grpKeys.length))}</div>`;
  if (!L.length) return h + `<div class="card" style="margin-top:10px">${t('spMyEmpty')}</div>`;
  h += `<div class="list sp-list" style="margin-top:10px">` + L.map(tr => `<div class="item sp-trip" data-spid="${esc(tr.id)}"><div class="grow">
      <div class="t">${esc(t('spTrip', monthName(tr.m), tr.n.seg, tr.n.hz, tr.n.turn))}</div><div class="muted">${esc(tripState(tr) + ' · ' + tr.cls.replace('h', '≤').replace('|m', ' м · ≤') + ' т')}</div>
      <details class="sp-raw"><summary>${t('spShow')}</summary><pre class="sp-pre" data-sppre="${esc(tr.id)}">…</pre></details>
      ${tr.sent ? '' : `<div class="btns"><button class="btn sm" data-spskip="${esc(tr.id)}">${t(tr.skip ? 'spUnskip' : 'spSkip')}</button></div>`}</div></div>`).join('') + '</div>';
  h += `<div class="btns"><button class="btn wide" data-act="spDel">${t('spDel')}</button></div>`;
  return h;
}
// «Що саме піде»: те саме, що надіслала б програма (до шифрування), з мітками проїзду
async function fillRaw(body) {
  for (const pre of body.querySelectorAll('[data-sppre]')) {
    const tr = safe.sp.trips.find(x => x.id === pre.dataset.sppre); if (!tr) continue;
    const pl = await safe.payload(tr);
    pre.textContent = '{"k":"sp","l":[\n' + pl.map(x => ' ' + JSON.stringify(x)).join(',\n') + '\n]}';       // по рядку на проїзд
  }
}
definePanel('myPasses', {
  title: () => t('spMy'), back: 'setMore',          // (п. 18) вхід сюди — у «Налаштування → Додатково»
  render(body) {
    body.innerHTML = passesHtml(); fillRaw(body);
    body.onclick = async e => {
      const row = e.target.closest('[data-tg]'); if (row) { trailToggle(row.dataset.tg, row); return; }
      const sk = e.target.closest('[data-spskip]'); if (sk) { const tr = safe.sp.trips.find(x => x.id === sk.dataset.spskip); safe.skipTrip(sk.dataset.spskip, !(tr && tr.skip)); refresh('myPasses'); return; }
      const b = e.target.closest('[data-act]'); if (b) trailAct(b.dataset.act);
    };
  },
  update(body) { body.innerHTML = passesHtml(); fillRaw(body); }
});

/* ---------- перенесення даних ---------- */
export const dataHtml = () => `<div class="sec">${t('secData')}</div><div class="muted" style="margin:0 2px 8px">${t('bkHint')}</div>
  ${bk.oldAndroid() ? `<div class="muted bk-old" style="margin:0 2px 8px;color:var(--red)">${t('bkOld')}</div>` : ''}
  <div class="btns"><button class="btn" data-act="bkSave">${t('bkSave')}</button><button class="btn" data-act="bkLoad">${t('bkLoad')}</button></div>`;
let lastSave = null;
export async function dataAct(a) {
  if (a === 'bkSave') {
    const r = await bk.saveToFile({ withJourneys: bkJr });
    lastSave = r;
    if (!r) toast(t('bkSaveErr'), 'yellow', 6000, undefined, { reply: true });                                 // (п. 16) відповідь на дотик і після await
    else if (!P.isNative) toast(t('bkSaved', r.name), 'green', 6000, undefined, { reply: true });             // у застосунку — коли оболонка скаже, куди саме лягло
    refresh('backup');
    return true;
  }
  if (a === 'bkLoad') { openPanel('backup'); return true; }
  return false;
}
const fileOk = () => !P.isNative || (+(P.appInfo() || {}).nativeRev || 0) >= 11 || (P.appInfo() || {}).files === true;
let bkJr = true, parsed = null;
function backupHtml() {
  const s = parsed && parsed.ok ? parsed.sum : null;
  const sum = s ? [s.home && t('bkSumHome'), s.work && t('bkSumWork'), s.favs && t('bkSumFavs', s.favs), s.recent && t('bkSumRecent', s.recent), s.trips && t('bkSumTrips', s.trips), s.journeys && t('bkSumJr', s.journeys)].filter(Boolean).join(' · ') || '—' : '';
  return `<div class="card"><div>${t('bkWhat')}</div><div class="muted" style="margin-top:6px">${t('bkNot')}</div></div>
    ${bk.oldAndroid() ? `<div class="card bk-old" style="margin-top:8px;color:var(--red)">${t('bkOld')}</div>` : ''}
    <div class="sec">${t('bkSave')}</div>
    <div class="list">${toggleRow('bkJr', t('bkJr'), t('bkJrD'), bkJr)}</div>
    <div class="btns"><button class="btn pri" data-act="bkSave">${t('bkSave')}</button><button class="btn" data-act="bkCopy">${t('bkCopy')}</button></div>
    <div class="sec">${t('bkLoad')}</div>
    ${fileOk() ? `<div class="btns"><label class="btn bk-file">${t('bkFile')}<input id="bkFile" type="file" accept=".json,application/json,text/plain" hidden></label></div>` : `<div class="muted" style="margin:0 2px 8px">${t('bkNoFile')}</div>`}
    <div class="form"><label class="full">${t('bkPaste')}<textarea id="bkText" class="inp bk-text" rows="4" autocomplete="off" spellcheck="false"></textarea></label></div>
    <div class="btns"><button class="btn" data-act="bkCheck">${t('bkCheck')}</button></div>
    <div id="bkRes">${parsed ? parsed.ok ? `<div class="card bk-sum">${esc(t('bkSum', s.made.slice(0, 10).split('-').reverse().join('.'), sum))}<div class="btns"><button class="btn pri wide" data-act="bkApply">${t('bkApply')}</button></div></div>` : `<div class="muted" style="color:var(--red)">${t('bkErr_' + parsed.err)}</div>` : ''}</div>`;
}
function check(text) {
  parsed = bk.parse(text);
  const body = $('panelBody'), ta = $('bkText'), keep = ta ? ta.value : ''; if (!$('bkRes')) return;
  const st = body.scrollTop; body.innerHTML = backupHtml(); body.scrollTop = st;
  const ta2 = $('bkText'); if (ta2) ta2.value = keep;
  const r = $('bkRes'); if (r && r.scrollIntoView) r.scrollIntoView({ block: 'nearest' });
}
definePanel('backup', {
  title: () => t('secData'), back: 'setMore',          // (п. 18) вхід сюди — у «Налаштування → Додатково»
  render(body) {
    parsed = null; body.innerHTML = backupHtml();
    body.onclick = async e => {
      const row = e.target.closest('[data-tg]');
      if (row && row.dataset.tg === 'bkJr') { bkJr = !bkJr; const sw = row.querySelector('.sw'); sw.classList.toggle('on', bkJr); sw.setAttribute('aria-checked', bkJr); return; }
      const b = e.target.closest('[data-act]'); if (!b) return;
      const a = b.dataset.act;
      if (a === 'bkCheck') check(($('bkText') || {}).value || '');
      else if (a === 'bkApply' && parsed && parsed.ok) { await bk.apply(parsed.data); toast(t('bkDone'), 'green', 4000, undefined, { reply: true }); setTimeout(() => { if (!P.reloadUi()) location.reload(); }, 1200); }
      else if (a === 'bkCopy') {
        const o = await bk.make({ withJourneys: bkJr }), txt = JSON.stringify(o);
        try { await navigator.clipboard.writeText(txt); toast(t('bkCopied'), 'green', 8000, undefined, { reply: true }); } catch (_) { const ta = $('bkText'); if (ta) { ta.value = txt; ta.select(); } }
      } else dataAct(a);
    };
    body.onchange = e => {
      if (e.target.id !== 'bkFile' || !e.target.files || !e.target.files[0]) return;
      const f = e.target.files[0];
      if (f.size > bk.BK.MAX) { parsed = { ok: false, err: 'big' }; check(''); return; }
      f.text().then(txt => { const ta = $('bkText'); if (ta) ta.value = txt.length < 200000 ? txt : ''; check(txt); });
    };
  }
});
export const backupState = () => ({ lastSave, parsed });

/* ---------- запуск ---------- */
export function initSecUi() {
  // CSP: що заборонила політика — у журнал (на телефоні видно в «Діагностиці»)
  const c = window.__reisCsp;
  if (c) {
    if (c.on) log('info', 'захист сторінки (CSP) увімкнено');
    const say = v => log('warn', `CSP заблокував: ${v.d} ${v.u}`);
    for (const v of c.v || []) say(v);
    c.onv = say;
  }
  // Екран згоди — один раз і лише коли спокійно: рейс закінчено, жодної панелі, поїздку на карті не дивляться, запитання
  // «Зберегти пройдений шлях?» вже відповіли. Інакше чекаємо, поки водій закриє те, що відкрив.
  let askWant = false;
  const hid = id => { const e = $(id); return !e || e.hidden; };
  const calm = () => !currentPanel() && !document.body.classList.contains('jv-on') && hid('jrAsk') && hid('labApp') && hid('search') && hid('routePick') && !(g.active && !g.arrived);
  const tryAsk = () => { if (!askWant) return; if (S.safeAsked || safe.consented()) { askWant = false; return; } if (calm()) { askWant = false; openPanel('safeAsk'); } };
  bus.on('safeAsk', () => { askWant = true; setTimeout(tryAsk, 1500); });
  bus.on('panel', n => { if (!n) setTimeout(tryAsk, 1500); });
  bus.on('journeyView', v => { if (!v) setTimeout(tryAsk, 1500); });
  setInterval(tryAsk, 20000);
  bus.on('safe', () => { refresh('myPasses'); refresh('trip'); });
  bus.on('native:saved', d => {
    if (!d || !/^reis-dani/.test(d.name || '')) return;
    if (d.error) return;                                                            // помилку вже показує ui_lab
    toast(t(bk.oldAndroid() ? 'bkSavedOld' : 'bkSaved', d.path || d.name), 'green', 10000, undefined, { reply: true });
  });
}
