// Протокол «Де я?» (1.1.53, замовлення власника 01.12): що робити, коли місце втрачено або програму ввімкнули вже без GPS.
//
// Усі провали з журналів 01.12 — одна помилка: програма була ВПЕВНЕНА там, де не мала права (стара точка «±1,5 км»; один схожий вигин —
// «±53 м» за 200 км від правди; «чекаю ±15 м» на давно пройденому повороті; точка підміни на нашому ж рейсі). Тому —
//
// ПРАВИЛО ДВОХ КЛЮЧІВ: місце підтверджене, лише коли його підтверджує справжній GPS або сходяться два незалежні джерела:
//   GPS (1,0) · вишки/Wi-Fi поруч із позначкою (0,7 при точності до 500 м, 0,5 до 2 км; друга згодна точка — ще +0,3) ·
//   поворот, якого позначка чекала й гіроскоп відчув (0,5; два поспіль — 1,0) · пошук за поворотами (0,5; три поспіль — 1,0) ·
//   людина «я тут» (0,5) · відлік від щойно точного місця (до 2 км і 3 хв — 1,0; до 15 км — 0,5; далі — 0).
// Сума згодних ≥ 1 — підтверджено. Джерело, що СУПЕРЕЧИТЬ позначці (вишки за 45 км, «був?» двічі без відповіді), — це сумнів.
// Заява людини («позначка не там», у режимі розробника — «Маршрут втрачено») — теж лише заява: програма перевіряє її рештою джерел.
//
// Три стани (pos.loc): 'ok' — підтверджено; 'check' — позначка є, але є сумнів (перевіряю); 'lost' — не знаю, де ви: позначка йде
// за планом із ±8 км, повороти нічого не «підтверджують» (nav.js setLost), іде автоматичний пошук (GPS, вишки, повороти), а за
// 20 с без результату — питання людині «Де ви зараз?» (не частіше, ніж раз на 3 хв). Кнопка ліворуч блимає, доки стан не 'ok'.
import { bus, log } from './core.js';
import { pos, locEvidence, setLost, seekPlace, routeCps, legSec } from './nav.js';
import { view as agView } from './agent.js';             // (1.1.54) «Штурман»: ще одне джерело — версії «де ми» за всіма датчиками одразу

export const LOC = { askAfter: 20000, askEvery: 180000, grow: 3000, growHold: 20000, contNear: 2000, contNearS: 180, contFar: 15000, contFarS: 1200,
  turnFresh: 15000, humanFresh: 10000, askWin: 600000, badHold: 180000, pendHold: 5000, noneAfter: 45000, netFresh: 45, agNear: 800, agFar: 3000 };
export const loc = { st: 'ok', why: '', since: 0, score: 0, keys: [], hyp: null, cands: 0, askT: 0, asks: [], turn: null, human: null, seek: null,
  felt: [], bigT: 0, pendT: 0, badT: 0, noneT: 0, claim: null, replaced: false, anchorAge: null, anchorT: 0, agentPut: false };

const brief = keys => keys.map(k => ({ s: k.src, w: k.w, ok: k.ok ? 1 : 0, bad: k.bad ? 1 : 0 }));
// «пошук за поворотами» і «Штурман» — про одне й те саме (обидва шукають місце за гіроскопом): із двох рахуємо сильніший, не обидва
const sum = keys => { let s = 0, g = 0; for (const k of keys) if (k.ok) { if (k.src === 'seek' || k.src === 'agent') g = Math.max(g, k.w); else s += k.w; } return Math.round((s + g) * 10) / 10; };

/** Що кажуть джерела просто зараз. withCont — рахувати «відлік від точного місця» (лише поки сумніву не було). */
export function keysNow(ev = locEvidence(), withCont = loc.st === 'ok') {
  // позначка «невідомо де» (unconf) нічого не варта: підтверджувати нічого — усі ключі, крім GPS, нульові (місце дадуть вишки, повороти, людина)
  // позначка осторонь рейсу (вишки показали з'їзд, новий рейс іще не прокладено) — звіряти її з рейсом нема як
  const out = [], dr = ev.mode === 'dr' && !ev.unconf && ev.onRoute !== false, fresh = (x, lim) => !!x && dr && ev.drDist >= x.dr && ev.drDist - x.dr < lim;
  if (ev.mode === 'gps') out.push({ src: 'gps', w: 1, ok: true, acc: ev.gpsAcc });
  else out.push({ src: 'gps', w: 0, ok: false, bad: !!ev.pending, pend: ev.pending ? ev.pending.d : null, spoof: ev.spoofAge != null && ev.spoofAge < 600, age: ev.gpsAge });
  if (ev.net && ev.net.acc <= 2000 && ev.rd != null && dr) {
    // ключем є лише свіжа точка (до 45 с: за цей час фура проїде до кілометра — у межах допуску); старіша — уже не про «зараз»
    const dd = Math.abs(ev.net.d - ev.rd), near = dd <= Math.max(1500, 3 * ev.net.acc) && ev.net.age <= LOC.netFresh, far = dd > Math.max(5000, 5 * ev.net.acc) + 30 * ev.net.age;
    out.push({ src: 'net', w: near ? Math.min(1, (ev.net.acc <= 500 ? 0.7 : 0.5) + (ev.net.twin ? 0.3 : 0)) : 0, ok: near, bad: far && !ev.unconf, acc: Math.round(ev.net.acc), dd: Math.round(dd), age: ev.net.age, twin: ev.net.twin });
  } else {
    // (журнал 01.12) точні мережеві точки ОСТОРОНЬ рейсу, дві й більше поспіль, — фура, схоже, з'їхала: це сумнів («перевіряю»);
    // три — nav.js ставить позначку туди й рейс прокладається звідти
    const side = ev.side && ev.side.n >= 2 && ev.side.age <= LOC.netFresh ? ev.side : null;
    out.push({ src: 'net', w: 0, ok: false, bad: !!side, side, acc: ev.net ? Math.round(ev.net.acc) : null, age: ev.net ? ev.net.age : null });
  }
  const asks = loc.asks.filter(t => ev.now - t < LOC.askWin).length;
  if (fresh(loc.turn, LOC.turnFresh)) out.push({ src: 'turn', w: loc.turn.n >= 2 ? 1 : 0.5, ok: true, n: loc.turn.n, dist: Math.round(ev.drDist - loc.turn.dr) });
  else out.push({ src: 'turn', w: 0, ok: false, bad: asks >= 2, asks });
  if (fresh(loc.seek, LOC.turnFresh)) out.push({ src: 'seek', w: loc.seek.n >= 3 ? 1 : 0.5, ok: true, n: loc.seek.n });
  // «Штурман» (1.1.54): знайшов місце, і воно збігається з позначкою, — ключ із вагою його ДОВІРИ (з атестата тренувань: 0,4–0,8,
  // сам-один місце не підтверджує); знайшов далеко від позначки — сумнів («перевіряю», людині показуємо його версію)
  { const a = agView();
    if (a.on && a.found && ev.rd != null && dr) { const dd = Math.abs(a.d - ev.rd), near = dd <= Math.max(LOC.agNear, 3 * a.sig), far = dd > Math.max(LOC.agFar, 6 * a.sig);
      out.push({ src: 'agent', w: near ? a.trust : 0, ok: near, bad: far && a.acts, far, d: a.d, sig: a.sig, dd: Math.round(dd), trust: a.trust }); }
    else if (a.on && a.st !== 'gps' && a.st !== 'idle') out.push({ src: 'agent', w: 0, ok: false, n: a.n, st: a.st, d: a.found ? a.d : null, sig: a.found ? a.sig : null, trust: a.trust }); }
  if (fresh(loc.human, LOC.humanFresh)) out.push({ src: 'human', w: 0.5, ok: true, dist: Math.round(ev.drDist - loc.human.dr), ago: Math.round((ev.now - loc.human.t) / 1000) });
  else out.push({ src: 'human', w: 0, ok: false });
  // відлік від точного місця: GPS був у цій поїздці, і позначку відтоді ніхто не переставляв; або старт від недавньої збереженої точки
  let cw = 0, cAge = null, cDist = null;
  if (withCont && dr && !ev.unconf && !loc.replaced) {
    if (ev.gpsAge != null && loc.anchorAge == null) { cAge = ev.gpsAge; cDist = ev.drDist; }
    else if (loc.anchorAge != null) { cAge = loc.anchorAge + Math.round((ev.now - loc.anchorT) / 1000); cDist = ev.drDist + (ev.v || 15) * loc.anchorAge; }
    if (cAge != null) cw = cAge <= LOC.contNearS && cDist <= LOC.contNear ? 1 : cAge <= LOC.contFarS && cDist <= LOC.contFar ? 0.5 : 0;
  }
  out.push({ src: 'cont', w: cw, ok: cw > 0, age: cAge, dist: cDist == null ? null : Math.round(cDist), corAge: ev.cor ? ev.cor.age : null });
  return out;
}

function setState(st, why) {
  const prev = loc.st; if (prev === st && loc.why === why) return;
  loc.st = st; loc.why = why; loc.since = Date.now(); loc.badT = 0; loc.bigT = 0; loc.pendT = 0;
  pos.loc = st;
  log(st === 'ok' ? 'info' : 'warn', `місце: ${prev} → ${st} (${why}), ключі ${loc.score}`);
  bus.emit('locState', { st, prev, why, score: loc.score, keys: brief(loc.keys) });
}
function toOk(why) { loc.asks = []; loc.hyp = null; loc.agentPut = false; setState('ok', why); }
function toCheck(why) { if (loc.st === 'ok') { loc.turn = null; loc.seek = null; } setState('check', why); }
function toLost(why) {
  loc.turn = null; loc.seek = null; loc.human = null; loc.askT = 0; loc.hyp = null; loc.cands = 0; loc.agentPut = false;
  const ev = locEvidence(); if (ev.mode === 'dr' && !ev.unconf) setLost(why);
  loc.keys = keysNow(locEvidence(), false); loc.score = sum(loc.keys);
  setState('lost', why);
}
const whyOk = keys => { const k = keys.filter(x => x.ok).sort((a, b) => b.w - a.w); return k.map(x => x.src).slice(0, 2).join('+') || 'keys'; };

/** Раз на секунду: чи не загубилися; чи вже підтвердилось; чи час спитати людину. */
export function locTick(now = Date.now()) {
  const ev = locEvidence();
  if (!ev.route) { if (loc.st !== 'ok') toOk('noroute'); return; }
  if (ev.mode === 'gps') { loc.keys = keysNow(ev, true); loc.score = sum(loc.keys); if (loc.st !== 'ok') toOk('gps'); loc.asks = []; loc.replaced = false; loc.anchorAge = null; loc.noneT = 0; return; }
  // рейс є, а місця немає зовсім (ні GPS, ні вишок, ні збереженої точки біля рейсу) вже 45 с — це теж «не знаю, де ви»
  if (ev.mode !== 'dr' && ev.rd == null) { if (!loc.noneT) loc.noneT = now; else if (loc.st === 'ok' && now - loc.noneT > LOC.noneAfter) toLost('nowhere'); } else loc.noneT = 0;
  if (ev.mode !== 'dr' && loc.st !== 'lost') return;                      // ще шукаємо GPS на старті — це не «загубились»
  const keys = keysNow(ev, loc.st === 'ok'), score = sum(keys), bad = keys.filter(k => k.bad);
  loc.keys = keys; loc.score = score;
  if (loc.st === 'ok') {
    if (ev.unconf) return toLost('start');
    // похибка понад 3 км. Якщо це позначка «чекає» на повороті, а фура їде (затор перед поворотом? чи поворот уже позаду?) — це сумнів:
    // позначка лишається чекати (у заторі вона права), кнопка блимає, людину питаємо. Інакше — справді «не знаю, де ви».
    if (ev.acc > LOC.grow) { if (!loc.bigT) loc.bigT = now; else if (now - loc.bigT > LOC.growHold) return ev.wait > 2500 ? toCheck('wait') : toLost('grow'); } else loc.bigT = 0;
    // GPS показує інше місце й чекає «Прийняти GPS»: сумнів — якщо решта джерел (без «відліку») самі не дають двох ключів
    if (ev.pending && sum(keys.filter(k => k.src !== 'cont')) < 1) { if (!loc.pendT) loc.pendT = now; else if (now - loc.pendT > LOC.pendHold) return toCheck('gps'); } else loc.pendT = 0;
    const b = bad.find(k => k.src !== 'gps'); if (b) return toCheck(b.src === 'net' ? (b.side ? 'off' : 'net') : b.src === 'agent' ? 'agent' : 'turns');
    return;
  }
  // два ключі зійшлись, і ніщо, крім GPS «в іншому місці» (це, найпевніше, підміна), їм не суперечить — підтверджено
  if (score >= 1 && !bad.some(k => k.src !== 'gps')) return toOk(whyOk(keys));
  if (loc.st === 'check') {
    // людина підказала приблизно («біля такого-то міста», ±1,5 км), а Штурман знайшов точне місце в межах цієї підказки —
    // уточнюємо позначку: слово людини + Штурман — це вже два ключі
    if (loc.hint && ev.reason === 'manual' && !ev.unconf) { const a = agView();
      if (a.on && a.found && a.acts && Math.abs(a.d - ev.rd) > Math.max(LOC.agNear, 3 * a.sig) && Math.abs(a.d - loc.hint.d) <= 3 * loc.hint.sig) { loc.hint = null; loc.agentPut = true; seekPlace(a.d, Math.max(a.sig, 150), 'agent'); return; } }
    // GPS в іншому місці — питання «Прийняти GPS»; одна далека точка вишок — ще не «загубились» (дві згодні переставлять позначку самі).
    // «був?» без відповіді й без жодного збігу поворотів 3 хв (або втретє за 10 хв) — загубились.
    const b = bad.find(k => k.src === 'turn');
    if (b) { if (!loc.badT) loc.badT = now; else if (now - loc.badT > LOC.badHold || b.asks >= 3) return toLost('turns'); } else loc.badT = 0;
    if (ev.acc > LOC.grow && !(ev.wait > 2500)) { if (!loc.bigT) loc.bigT = now; else if (now - loc.bigT > LOC.growHold) return toLost('grow'); } else loc.bigT = 0;
    if (loc.why === 'wait' && !(ev.wait > 500) && !bad.length && now - loc.since > 10000) return toOk('wait-gone');   // поворот пройдено чи позначку переставили
    // сумнів був лише через GPS чи одну точку вишок, і він минув (GPS більше не показує інше місце; точка вишок не повторилась)
    // «з'їхали» (off): минуло, коли позначка знову на рейсі (новому, прокладеному звідси, або фура сама повернулась на старий)
    if (!bad.length && !ev.pending && (loc.why === 'gps' || loc.why === 'net' || loc.why === 'agent' && !loc.agentPut || loc.why === 'off' && ev.onRoute) && now - loc.since > 10000) return toOk(loc.why + '-gone');
    return;
  }
  // lost: автоматичний пошук іде сам (GPS — nav.js; вишки — netReloc; повороти — feltTurn; «Штурман» — усе разом)
  // (ставить позначку лише Штурман із заробленою довірою; новачок — радник: його версії — на екрані «Перевірка місця»)
  { const a = agView(); if (a.on && a.found && a.acts) { loc.seek = null; loc.agentPut = true; seekPlace(a.d, Math.max(a.sig, 150), 'agent'); return; } }
  // людину питаємо не одразу й не часто
  // …і лише на ходу: фура стоїть (ранок на стоянці, GPS ще «холодний») — питати нема про що, кнопка й так блимає
  if (ev.moving && now - loc.since >= LOC.askAfter && (!loc.askT || now - loc.askT >= LOC.askEvery)) { loc.askT = now; bus.emit('locAsk', { why: loc.why, n: loc.cands, hyp: loc.hyp }); }
}

/** Заява людини: «позначка не там» (водій) / «Маршрут втрачено» (оператор у режимі розробника). Не наказ — перевіряємо всіма джерелами. */
export function declare(by = 'driver') {
  const ev = locEvidence(), keys = keysNow(ev, true), score = sum(keys), bad = keys.filter(k => k.bad);
  const res = !ev.route ? 'noroute' : !bad.length && score >= 1 ? 'confirmed' : ev.mode === 'dr' && !ev.unconf && !bad.length && score >= 0.5 ? 'check' : 'lost';
  loc.claim = { by, t: ev.now, res }; loc.keys = keys; loc.score = score;
  bus.emit('drAct', { k: 'claim', by });
  bus.emit('locClaim', { by, res, score, keys: brief(keys), mode: ev.mode });
  if (res === 'check') { if (loc.st !== 'lost') toCheck('claim'); }
  else if (res === 'lost' && loc.st !== 'lost') toLost('claim');
  return { res, keys, score };
}
/** Відповідь людини на «Де ви зараз?»: 'ok' — позначка стоїть правильно; 'unknown' — не знаю. (Місце — через nav.placeAtD / «Я тут».) */
export function answer(kind) {
  const ev = locEvidence();
  bus.emit('locAnswer', { kind, st: loc.st, rd: ev.rd == null ? null : Math.round(ev.rd) });
  if (kind === 'ok') {
    if (ev.mode !== 'dr' || ev.unconf) return;
    loc.human = { t: ev.now, dr: ev.drDist };
    if (loc.st === 'check' && loc.why === 'claim') toOk('human');            // сумнів був лише зі слів людини — вона ж його й зняла
  } else if (kind === 'unknown') {
    loc.askT = ev.now;
    if (loc.st === 'check' && sum(keysNow(ev, false)) < 0.5) toLost('unknown');
  }
}

/* ---------- пошук місця за поворотами ----------
   Один поворот нічого не доводить (у журналі 01.12 маневр «−67°, потім +57°» «упізнав» вигин за 200 км від правди). Два відчуті
   повороти поспіль, що лягають на два повороти рейсу поспіль (бік, кут, і відстань між ними сходиться з часом у русі: 0,55–1,8 від
   планового), та ще й єдиним чином у коридорі досяжності, — гіпотеза. Три — підтвердження. */
const SEEK = { minGap: 20, minDist: 400, rLo: 0.55, rHi: 1.8 };
const fits = (f, c) => Math.sign(c.ang) === Math.sign(f.dy) && Math.abs(Math.abs(c.ang) - Math.abs(f.dy)) < Math.max(25, 0.45 * Math.abs(f.dy));
export function seekTurns(F, cps, cor, movNow, vmax, leg = legSec) {
  const C = cps.map((c, i) => ({ d: c.d, ang: c.ang, i })).filter(c => c.d >= cor.lo - 500 && c.d <= cor.hi + 500);
  const G = F.filter(f => C.some(c => fits(f, c)));                     // відчуті повороти, які взагалі мають пару на рейсі
  if (!G.length) return { n: 0, len: 0, hyp: null };
  const last = G[G.length - 1];
  let chains = C.filter(c => fits(last, c)).map(c => ({ cs: [c], v: null }));
  for (let k = G.length - 2; k >= 0 && k >= G.length - 3; k--) {
    const f = G[k], fn = G[k + 1], dmv = fn.mv - f.mv, ext = [];
    // два повороти за кілька секунд — це один маневр (шикана блокпоста, кільце, об'їзд перешкоди), а не два повороти рейсу: не ланка
    if (dmv < SEEK.minGap) break;
    for (const ch of chains) {
      const cj = ch.cs[0];
      for (const ci of C) {
        if (ci.i >= cj.i || ci.i < cj.i - 2 || !fits(f, ci)) continue;   // сусідній поворот рейсу або через один (один могли не відчути)
        const r = dmv / Math.max(1, leg(ci.d, cj.d)), v = (cj.d - ci.d) / dmv;
        if (cj.d - ci.d >= SEEK.minDist && r >= SEEK.rLo && r <= SEEK.rHi && v <= 1.15 * vmax) ext.push({ cs: [ci, ...ch.cs], v: ch.v == null ? v : ch.v });
      }
    }
    if (!ext.length) break;                                              // давніший поворот не ліг ніде — лишаємо коротші ланцюжки
    chains = ext;
  }
  const len = chains.length ? chains[0].cs.length : 0;
  if (chains.length !== 1) return { n: chains.length, len, hyp: null };
  const ch = chains[0], cj = ch.cs[ch.cs.length - 1], v = ch.v != null ? ch.v : Math.min(vmax, 18);
  const d = Math.min(cor.hi, cj.d + Math.max(0, v * (movNow - last.mv)));
  return { n: 1, len, hyp: { d: Math.round(d), sig: Math.round(300 + 0.25 * (d - cj.d)), n: len, at: Math.round(cj.d), ang: cj.ang } };
}
function trySeek() {
  const ev = locEvidence(); if (!ev.route || ev.mode === 'gps') return;
  const cps = routeCps(); if (!cps || !cps.length) return;
  const F = loc.felt.filter(f => f.t >= loc.since - 120000);
  const r = seekTurns(F, cps, ev.cor || { lo: 0, hi: ev.total }, ev.movSec, ev.vmax);
  loc.cands = r.n; loc.hyp = r.hyp;
  bus.emit('locHyp', { n: r.n, len: r.len, hyp: r.hyp, felt: F.length });
  if (r.hyp && r.hyp.n >= 2) { loc.seek = { t: ev.now, dr: ev.drDist, n: r.hyp.n }; seekPlace(r.hyp.d, r.hyp.sig, 'seek'); }
}

let started = false, timer = null;
export function locInit(opts = {}) {
  if (started) return; started = true; pos.loc = 'ok';
  bus.on('posUnconf', d => { if (loc.st !== 'lost') toLost(d && d.src === 'none' ? 'nowhere' : 'start'); });
  bus.on('gpsBack', () => { locTick(); });
  // стенд: повторення журналу «перезапустило» програму — стан протоколу з нуля, як після завантаження сторінки
  bus.on('navRestart', () => { Object.assign(loc, { st: 'ok', why: '', since: 0, score: 0, keys: [], hyp: null, cands: 0, askT: 0, asks: [], turn: null, human: null, seek: null, felt: [], bigT: 0, pendT: 0, badT: 0, noneT: 0, claim: null, replaced: false, anchorAge: null, anchorT: 0, agentPut: false }); pos.loc = 'ok'; });
  bus.on('gpsLost', () => { loc.turn = null; loc.human = null; loc.seek = null; });        // новий відрізок без GPS — відлік шляху з нуля
  bus.on('drStart', d => { loc.replaced = false; if (d && d.src === 'last' && d.age != null) { loc.anchorAge = d.age; loc.anchorT = Date.now(); } else loc.anchorAge = null; });
  bus.on('drPlace', d => {
    const now = Date.now(), r = d && d.reason;
    if (r === 'manual') { loc.human = { t: now, dr: pos.drDist }; loc.replaced = true; loc.hint = d && d.sig >= 1000 ? { d: d.d, sig: d.sig, t: now } : null; if (loc.st === 'lost') toCheck('human'); }
    else if (r === 'net') { loc.replaced = true; if (loc.st !== 'check') toCheck('net'); }
    else if (r === 'seek' || r === 'agent') { loc.replaced = true; if (loc.st === 'lost') toCheck(r); }
    if (r !== 'agent') loc.agentPut = false;
    if (r === 'manual' || r === 'net' || r === 'seek' || r === 'agent') { if (loc.turn) loc.turn = null; }  // поворот має збігтися вже ПІСЛЯ нового місця
  });
  // вишки тричі поспіль показали місце осторонь рейсу — позначка вже там (nav.js): місце є, але не на рейсі — «перевіряю»
  bus.on('netOff', () => { if (!(loc.st === 'check' && loc.why === 'off')) toCheck('off'); });
  bus.on('cpPass', e => {
    if (!e) return;
    if (e.by === 'gyro' || e.by === 'pair') { if (!(Math.abs(e.jump || 0) > 400)) loc.turn = { t: Date.now(), dr: pos.drDist, n: (loc.turn ? loc.turn.n : 0) + 1 }; }
    else if (e.by === 'button') loc.human = { t: Date.now(), dr: pos.drDist };
  });
  bus.on('cpAsk', () => { loc.asks.push(Date.now()); while (loc.asks.length > 6) loc.asks.shift(); });
  // водій сам показав поворот на карті чи натиснув «Поворот» — це його слово (ключ «людина»); ±100 місця не підтверджує
  // (1.1.56) «Назад до повороту» — теж слово водія про місце (як дотик до повороту на карті): ключ «людина»
  bus.on('drAct', a => { if (a && (a.k === 'cp' || a.k === 'turn' || a.k === 'back') && pos.mode === 'dr' && !pos.unconf) loc.human = { t: Date.now(), dr: pos.drDist }; });
  bus.on('feltTurn', f => { if (!f) return; const now = Date.now(); loc.felt.push({ t: now, dy: f.dy, mv: f.mv }); while (loc.felt.length > 6) loc.felt.shift(); if (loc.st === 'lost') trySeek(); });
  if (!opts.noTimer && typeof setInterval === 'function') timer = setInterval(() => { try { locTick(); } catch (e) { log('err', 'locate ' + e); } }, 1000);
}
export const _test = { toLost, toCheck, toOk, trySeek };
