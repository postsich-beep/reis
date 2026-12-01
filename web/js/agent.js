// «Штурман» у програмі (1.1.54): обв'язка довкола розрахунку (shturman.js) — годує його датчиками, вишками й словом людини,
// улаштовує тренування «наосліп», веде атестат і віддає висновок протоколу «Де я?» (locate.js) та екрану «Перевірка місця».
//
// Як живе:
//  • GPS справний — Штурман не шукає (правда відома), а ТРЕНУЄТЬСЯ: «забуває» місце, шукає лише за гіроскопом і звіряє з GPS;
//  • GPS немає — веде свої версії «де ми»: від останнього відомого місця (тоді версія одна й вузька) або по всьому коридору
//    досяжності («не знаю, де ви»). Кожна секунда гіроскопа, кожна точка вишок, кожне «я тут» людини — відсіває версії.
//    Тренування тривають і тут: правда для них — точні точки вишок і Wi-Fi (тренувальному пошуку їх не показуємо);
//  • висновок — ag.view(): версії (місце, вага), «знайшов» чи ні, довіра (з атестата). Протокол бере це як ще один ключ.
// Штурман нічого не ставить на карту сам: позначку переставляє протокол (locate.js), і лише в стані «не знаю, де ви».
import { bus, S, log } from './core.js';
import { pos, planSpeed, navRoute, reachCorridor, vmaxNow } from './nav.js';
import { makeGeo, setTempo, Belief, SH } from './shturman.js';

const KEY = 'reis.shturman';
export const AG = {
  moveVar: 0.02, stillS: 6,                            // «їдемо» — вібрація понад 0,02 (на стоянці із заглушеним двигуном — до 0,006); «стоїмо» — 6 с спокою
  minRoute: 15000,                                     // тренування — на рейсах від 15 км
  winLo: 8000, winHi: 40000,                           // вікно тренування: 8–40 км позаду й стільки ж попереду правди (щоразу інше)
  drillMax: 2400, cool: 60000,                         // тренування — до 40 хв руху; між тренуваннями — хвилина
  truthAcc: 150, truthAge: 20000,                      // правда з вишок: точність до 150 м, не старша 20 с
  okErr: 700, okK: 4,                                  // «знайшов правильно» — у межах max(700 м, 4 × власна похибка)
  keep: 30,                                            // в атестаті — останні 30 тренувань
  logS: 30,                                            // у журнал розробника — раз на 30 с
  actTrust: 0.7, needOk: 15,                           // ДІЯТИ (ставити позначку в стані «не знаю», заперечувати позначці) — лише атестований:
                                                       // 15 «знайшов» із останніх 20 тренувань без жодної помилки; до того він радник
};
const blank = () => ({ v: 1, n: 0, ok: 0, bad: 0, none: 0, last: [], km: [], err: [], bias: 0, biasN: 0, tempo: 0.95, tempoS: 0.22, tempoN: 0, seed: 20261201 });
function load() { try { const x = JSON.parse(localStorage.getItem(KEY) || 'null'); if (x && x.v === 1) return { ...blank(), ...x }; } catch (_) {} return blank(); }
function save() { try { localStorage.setItem(KEY, JSON.stringify(ag.L)); } catch (_) {} }

export const ag = { ready: false, L: blank(), idx: null, geo: null, B: null, sum: null, gps: false, moving: false, still: 0, drill: null, coolT: 0, truth: null,
  logT: 0, wasFound: false, ms: 0, foundAt: null, lastFix: null, hintAt: 0, sideN: 0, outN: 0, prevFix: null };
const on = () => S.shturman !== false;
const rnd = () => { const L = ag.L; L.seed = (L.seed * 1103515245 + 12345) % 2147483648; return L.seed / 2147483648; };

/**
 * Довіра до слова Штурмана (вага ключа в протоколі «Де я?»): її дає атестат, не аванс.
 * Радник (поки атестата немає) — 0,4: показує версії, його згода з позначкою додає ваги іншому джерелу, сам нічого не робить.
 * Атестований (15 тренувань «знайшов» із останніх 20 і жодної помилки) — 0,7 і право діяти: ставити позначку в стані «не знаю,
 * де ви» й заперечувати позначці. Помилився в одному з останніх п'яти — 0,3, знову радник.
 * (Перша версія навмисно сувора: на журналі 01.12 пошук «наосліп» не помилявся, але у веденні після чотирихвилинної зупинки
 * з увімкненим двигуном Штурман 10 хв упевнено вів за 8 км попереду.)
 */
export function trust(L = ag.L) {
  const last = L.last.slice(-20), ok = last.filter(x => x === 'ok').length, bad = last.filter(x => x === 'bad').length;
  if (L.last.slice(-5).includes('bad')) return 0.3;
  if (ok >= AG.needOk && bad === 0) return 0.7;
  return 0.4;
}
/** Скільки ще успішних тренувань до права діяти (0 — уже атестований; null — недавня помилка: спершу вона має «вийти» з останніх п'яти). */
export function toGo(L = ag.L) { const last = L.last.slice(-20); if (L.last.slice(-5).includes('bad')) return null; if (last.includes('bad')) return AG.needOk; return Math.max(0, AG.needOk - last.filter(x => x === 'ok').length); }

function ensure() {
  const idx = navRoute();
  if (idx === ag.idx) return !!ag.geo;
  ag.idx = idx; ag.geo = null; ag.B = null; ag.sum = null; ag.drill = null; ag.truth = null; ag.wasFound = false; ag.foundAt = null;
  if (!idx || !(idx.total > 500)) return false;
  ag.geo = makeGeo(idx, planSpeed, vmaxNow(), ag.L);
  ag.B = new Belief(ag.geo, ag.L);
  place();
  return true;
}
/** Звідки починати: місце відоме — одна вузька версія; ні — рівно по коридору досяжності (чи по всьому рейсу). */
function place() {
  const B = ag.B; if (!B) return;
  // (після перезапуску програми позначка ще «приблизна», але збережений розрахунок от-от відновиться — подія drPlace нижче)
  if (pos.rd != null && pos.onRoute && !pos.unconf && pos.mode !== 'none') B.seed(pos.rd, pos.mode === 'gps' ? Math.max(pos.acc || 0, 30) : Math.max(pos.acc || 0, 300));
  else spread();
}
function spread() {
  const B = ag.B; if (!B) return;
  const cor = reachCorridor(); if (cor && cor.hi - cor.lo > 1000) B.uniform(cor.lo, cor.hi); else B.uniform(0, ag.geo.total);
  ag.wasFound = false; ag.foundAt = null;
}

/* ---------- тренування «наосліп» ---------- */
function startDrill(t, now) {
  const g = ag.geo, a = AG.winLo + (AG.winHi - AG.winLo) * rnd(), b = AG.winLo + (AG.winHi - AG.winLo) * rnd(), lo = Math.max(0, t.d - a), hi = Math.min(g.total, t.d + b);
  if (hi - lo < 6000) return;
  const B = new Belief(g, ag.L); B.uniform(lo, hi);
  ag.drill = { B, t0: now, d0: t.d, lo, hi, mov: 0, pend: null, src: t.gps ? 'gps' : 'net' };
}
function endDrill(res, info = {}) {
  const D = ag.drill; if (!D) return; ag.drill = null; ag.coolT = Date.now() + AG.cool;
  if (!res) return;                                                     // перервано (рейс змінили, з'їхали) — не рахуємо
  const L = ag.L; L.n++; L[res]++; L.last.push(res); while (L.last.length > AG.keep) L.last.shift();
  if (res !== 'none') { L.km.push(Math.round(info.km * 10) / 10); L.err.push(Math.round(Math.abs(info.err))); while (L.km.length > AG.keep) { L.km.shift(); L.err.shift(); } }
  save();
  log(res === 'bad' ? 'warn' : 'info', `Штурман, тренування: ${res === 'ok' ? 'знайшов' : res === 'bad' ? 'ПОМИЛИВСЯ' : 'не знайшов'}` + (res !== 'none' ? ` за ${info.km.toFixed(1)} км, помилка ${Math.round(info.err)} м` : '') + ` (вікно ${Math.round((D.hi - D.lo) / 1000)} км, правда — ${D.src === 'gps' ? 'GPS' : 'вишки'}); довіра ${trust()}`);
  bus.emit('agDrill', { res, km: info.km == null ? null : Math.round(info.km * 10) / 10, err: info.err == null ? null : Math.round(info.err), win: Math.round((D.hi - D.lo) / 1000), src: D.src, trust: trust(), n: L.n, ok: L.ok, bad: L.bad });
}
function truthIn(t, now) {
  ag.truth = t;
  if (!ag.geo || ag.geo.total < AG.minRoute) return;
  const D = ag.drill;
  if (!D) { if (now >= ag.coolT && ag.moving) startDrill(t, now); return; }
  if (D.pend) {
    // звіряємо «знайшов» із правдою (правда трохи давніша за оцінку — додаємо шлях за ці секунди)
    const s = D.B.summary(), err = s.d - (t.d + (s.v || 0) * Math.max(0, (now - t.t) / 1000));
    endDrill(Math.abs(err) <= Math.max(AG.okErr, AG.okK * D.pend.sig) ? 'ok' : 'bad', { err, km: D.pend.km });
  }
}
function drillStep(dy, dt, hand, now) {
  const D = ag.drill; if (!D) return;
  if (ag.moving) { D.B.grow(ag.geo.vmax * dt); D.mov += dt; }
  D.B.step(dy, dt, ag.moving, !hand && dy != null);
  const s = D.B.summary();
  if (!D.pend && s.found) D.pend = { sig: s.sig, km: Math.max(0, (ag.truth ? ag.truth.d : D.d0) - D.d0) / 1000, t: now };
  else if (D.pend && now - D.pend.t > 180000) endDrill(null);          // знайшов, а звірити нема з чим — не рахуємо
  else if (!D.pend && D.mov > AG.drillMax) endDrill('none');
}

/* ---------- події ---------- */
function onYaw(e) {
  if (!on()) return;
  const now = Date.now(), t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : now;
  if (!ensure()) return;
  // «їдемо»: за шиною чи вібрацією (nav.js), але стоянку із заглушеним двигуном за вібрацію не вважаємо
  if (e.v != null) { if (e.v > AG.moveVar) ag.still = 0; else ag.still++; }
  ag.moving = !!e.moving && ag.still < AG.stillS;
  const L = ag.L; let dy = e.dy;
  if (dy != null) {
    if (!ag.moving && ag.still >= AG.stillS && Math.abs(dy) < 0.5) { L.bias += (dy / e.dt - L.bias) * 0.02; L.biasN++; }       // стоїмо — вчимо нуль гіроскопа
    dy -= L.bias * e.dt;
  }
  const gps = pos.mode === 'gps' && pos.onRoute && pos.rd != null;
  if (gps) {
    // GPS є: шукати нема чого — тренуємось і вчимо, як ця фура їде відносно плану
    ag.gps = true; ag.sum = null;
    if (pos.spd > 8 && ag.moving) { const r = pos.spd / Math.max(3, planSpeed(pos.rd)); if (r > 0.4 && r < 1.6) { L.tempo += (r - L.tempo) * 0.002; L.tempoS += (Math.abs(r - L.tempo) * 1.25 - L.tempoS) * 0.002; L.tempoN++; } }
    truthIn({ d: pos.rd, t: now, gps: true }, now);
  } else {
    if (ag.gps) { ag.gps = false; place(); }                            // GPS щойно зник — від його останнього місця
    const B = ag.B;
    if (ag.moving && B.cHi < ag.geo.n - 1) B.grow(1.25 * ag.geo.vmax * e.dt);
    B.step(dy, e.dt, ag.moving, !e.hand && dy != null);
    ag.sum = B.summary();
    if (ag.sum.found && !ag.wasFound) { ag.foundAt = { t: now, d: ag.sum.d, sig: ag.sum.sig }; bus.emit('agFound', { d: ag.sum.d, sig: ag.sum.sig, mass: Math.round(ag.sum.top * 100), proof: ag.sum.proof, trust: trust() }); }
    ag.wasFound = ag.sum.found;
  }
  drillStep(dy, e.dt, e.hand, now);
  const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); ag.ms = Math.max(ag.ms * 0.9, t1 - t0);
  if (now - ag.logT >= AG.logS * 1000) { ag.logT = now; const v = view(); bus.emit('agState', { st: v.st, n: v.n, top: v.peaks.slice(0, 3).map(p => [Math.round(p.d), Math.round(p.mass * 100), p.sig]), proof: v.proof, odd: v.odd ? 1 : 0, drill: ag.drill ? 1 : 0, ms: Math.round(ag.ms) }); }
}
function onNet(f) {
  if (!on() || !ensure() || !f) return;
  const now = Date.now(), l = ag.idx.locate(f, null);
  const onR = !!l && l.off <= Math.max(400, 3 * f.acc);
  // та сама точка вдруге (координати ті самі) — телефон усе ще «чує» те саме місце: фура стоїть або точка застаріла. Версіям
  // «стоїмо тут» вона допомагає, але новим доказом не є, і правдою для тренування — теж
  const same = !!ag.prevFix && ag.prevFix.lat === f.lat && ag.prevFix.lon === f.lon; ag.prevFix = { lat: f.lat, lon: f.lon };
  if (!ag.gps) {
    const r = ag.B.fix(f.lat, f.lon, f.acc, { k: SH.netK, proof: !same }); ag.lastFix = { t: now, on: r.on, off: r.off }; ag.sum = ag.B.summary();
    // дві точні точки поспіль на рейсі, але ПОЗА коридором Штурмана — він десь не там: шукаємо заново по всьому, куди можна було доїхати
    if (!r.on && onR && f.acc <= 300 && !same) { if (++ag.outN >= 2) { ag.outN = 0; log('warn', 'Штурман: вишки двічі показали місце поза моїми версіями — шукаю заново'); spread(); ag.B.fix(f.lat, f.lon, f.acc, { k: SH.netK }); ag.sum = ag.B.summary(); } } else if (r.on) ag.outN = 0;
  }
  // для тренування точна нова точка на рейсі — правда (самому тренуванню її не показуємо); точки осторонь — тренування перервати
  if (f.acc <= AG.truthAcc && onR && !ag.gps && !same) { ag.sideN = 0; truthIn({ d: l.d, t: now, gps: false }, now); }
  else if (l && f.acc <= 200 && l.off >= Math.max(500, 4 * f.acc)) { if (++ag.sideN >= 3) endDrill(null); }
}
export function agInit() {
  if (ag.ready) return; ag.ready = true; ag.L = load();
  bus.on('yawStep', e => { try { onYaw(e); } catch (x) { log('err', 'Штурман: ' + x); } });
  bus.on('netFix', f => { try { onNet(f); } catch (x) { log('err', 'Штурман (вишки): ' + x); } });
  // людина поставила позначку — це підказка, не наказ: Штурман зважує її разом із рештою
  bus.on('drPlace', d => {
    if (!on() || !d || !ag.B || ag.gps || !ensure()) return;
    if (d.reason === 'manual') { const c = ag.B; if (d.d < c.cLo * ag.geo.cell - 500 || d.d > c.cHi * ag.geo.cell + 500) spread(); ag.B.hint(d.d, Math.max(1500, 3 * (d.sig || 0))); ag.hintAt = Date.now(); ag.sum = ag.B.summary(); }
    // програму перезапустили, розрахунок відновлено зі збереженого — це те саме місце, що було до перезапуску (не «шукаємо з нуля»)
    else if (d.reason === 'resume') { ag.B.seed(d.d, Math.max(300, d.sig || 0)); ag.sum = ag.B.summary(); }
  });
  // «не знаю, де ви» зі старту чи після перезапуску — версії рівно по коридору
  bus.on('posUnconf', () => { if (on() && ensure() && !ag.gps) spread(); });
  bus.on('navRestart', () => { ag.idx = null; ag.geo = null; ag.B = null; ag.sum = null; ag.drill = null; ag.gps = false; ag.still = 0; });
  bus.on('navRoute', () => { if (ag.drill) endDrill(null); });
}
/** Підказка «приблизно тут» з екрана (місто, точка на карті): звужує пошук, але не наказує. */
export function agHint(d, sig = 3000) { if (!on() || !ensure() || ag.gps || !ag.B) return false; ag.B.hint(d, sig); ag.hintAt = Date.now(); ag.sum = ag.B.summary(); return true; }
/** Скинути атестат і вивчене (кнопка на екрані «Перевірка місця»). */
export function agReset() { ag.L = blank(); save(); if (ag.geo) setTempo(ag.geo, ag.L); }

/** Висновок Штурмана для протоколу й екрана. */
export function view() {
  const L = ag.L, d = { n: L.n, ok: L.ok, bad: L.bad, none: L.none, km: L.km.length ? L.km.slice().sort((a, b) => a - b)[L.km.length >> 1] : null, err: L.err.length ? L.err.slice().sort((a, b) => a - b)[L.err.length >> 1] : null };
  const tr = trust(), base = { on: on(), trust: tr, acts: tr >= AG.actTrust, toGo: toGo(), drills: d, drilling: !!ag.drill, peaks: [], n: 0, found: false, proof: 0, odd: false, ms: ag.ms };
  if (!on()) return { ...base, st: 'off' };
  if (!ag.geo) return { ...base, st: 'idle' };
  if (ag.gps) return { ...base, st: 'gps' };
  const s = ag.sum; if (!s) return { ...base, st: 'idle' };
  return { ...base, st: s.found ? 'found' : s.one ? 'near' : 'search', d: s.d, sig: s.sig, mass: s.top, v: s.v, peaks: s.peaks.filter(p => p.mass >= 0.03), n: s.n, found: s.found, proof: s.proof, odd: s.odd, total: ag.geo.total, foundAt: ag.foundAt, lastFix: ag.lastFix };
}
export const _test = { ag, spread, place, endDrill };
