// «Штурман» (1.1.54, замовлення власника 01.12): агент усередині програми, що сам зіставляє все, що чують датчики, з формою рейсу
// й тримає одразу БАГАТО версій «де ми», а не одну. Працює без інтернету, на телефоні.
//
// Як думає. Рейс порізано на клітинки по 20 м; у кожній — кілька швидкостей. Для кожної пари «клітинка + швидкість» Штурман
// тримає ймовірність, що фура зараз саме там і їде саме так. Щосекунди:
//   1) гіроскоп сказав, на скільки градусів повернула фура за цю секунду. Рейс знає, на скільки мала б повернути фура в кожній
//      клітинці на кожній швидкості. Де не сходиться — версія слабшає; де сходиться — міцнішає. Так відсіває КОЖЕН вигин дороги,
//      не лише великі повороти; і так само зі швидкістю: у дузі відомого радіуса кутова швидкість каже, як швидко їдемо;
//   2) усі версії зсуваються вперед, кожна — своєю швидкістю; швидкість потроху міняється (розгін, гальмування перед поворотом);
//   3) прийшла точка вишок чи Wi-Fi — версії далеко від неї слабшають (точка буває хибною — тому «слабшають», а не «зникають»);
//   4) людина підказала «приблизно тут» — те саме, ще м'якше: частка ймовірності лишається на решті рейсу; якщо повороти й вишки
//      підказку не підтверджують — Штурман сам від неї відходить.
// Версія лишилась одна (понад 90 % ваги в межах ±300 м, решта — крихти, і так уже 15 с руху) — Штурман «знайшов».
// Це точний байєсів розрахунок на сітці (не випадкові «частинки»): однакові дані — однакова відповідь, хибної впевненості
// «від удачі» не буває.
//
// Самонавчання. Поки є чим перевірити (справжній GPS або точні точки вишок), Штурман улаштовує собі ТРЕНУВАННЯ: «забуває», де
// фура, шукає місце лише за гіроскопом і звіряє знайдене з правдою. Скільки разів знайшов, скільки помилився, за скільки
// кілометрів — це його атестат; від нього залежить вага його слова в протоколі «Де я?» (locate.js). Ще він учить поправки
// саме цього телефона й цієї фури: шум гіроскопа, як ця фура їде відносно плану. Довіру Штурман заробляє, а не отримує наперед.
//
// Цей файл — лише розрахунок (без екрана й без подій): те саме працює на стенді й у повторенні журналів. Обв'язка — agent.js.

const D2R = Math.PI / 180;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

export const SH = {
  cell: 20,                                            // м — клітинка рейсу
  // м/с — шари швидкості: 0 («стоїмо з увімкненим двигуном»: вібрація кабіни на холостих така сама, як у русі, — журнал 01.12,
  // зупинка на 4 хв о 12:08; видно це лише з вишок, що повторюють одне місце) і 5–97 км/год
  vs: [0, 1.5, 3, 6, 9, 12, 15, 18, 21, 24, 27], stand: 0.03,
  aLat: 1.8,                                           // м/с² — у дузі фура не їде швидше, ніж дозволяє поперечне прискорення
  walk: 0.08, redraw: 0.02, redrawGo: 0.5,             // швидкість: сусідній шар за секунду; повернення до «звичної»; після зупинки
  // гіроскоп звіряємо двома вікнами: на скільки повернула фура за останні T секунд руху (повороти, перехрестя) і за T2 (пологі
  // дуги траси — за 6 с їх не видно, а за 24 с набігає 5–15°). Вікна бачать одні й ті самі дані, тому кожне рахуємо з вагою wT
  T: 6, T2: 24, wT: 0.8,
  sig0: 2.0, sigK: 0.3, sig2: 3.0, sigK2: 0.25,        // шум вікна, °; частка від очікуваного кута (швидкість у вікні не стала)
  eps: 0.05, span: 120,                                // «буває що завгодно» — 5 % на ±60°
  round: 100, roundSharp: 20, sharp: 30,               // вузол рейсу — це дуга: його кут розкладаємо на пів сусідніх відрізків (до 100 м; різкий, від 30°, — до 20 м)
  leak: 4e-3, leakS: 20,                               // раз на 20 с руху крихта ймовірності — на весь коридор (щоб вибратись із хибної версії)
  trim: 1e-9,                                          // клітинки з вагою меншою за це на краях не рахуємо (швидкодія: після «знайшов» лишається кілька кілометрів)
  netK: 1.5, netMin: 150, netTail: 0.03,               // вишки: похибка = max(точність, 150 м) × 1,5; «точка хибна» — 3 %
  hintTail: 0.25,                                      // підказка людини: чверть ваги лишається на решті рейсу
  win: 300, sep: 2000,                                 // версія — вага в межах ±300 м; різні версії — не ближче 2 км
  found: 0.9, rest: 0.04, hold: 15, sigMax: 2000,      // знайшов: ≥ 90 % в одній версії (розкид до 2 км), друга ≤ 4 %, 15 с руху поспіль
  holdSearch: 90, proofSearch: 3,                      // …а коли шукали «з нуля» лише за гіроскопом — суворіше: 90 с і три докази (на журналі 01.12
                                                       // короткі «знайшов» за двома доказами бували хибними — схожих вигинів на сільських дорогах багато)
  proof: 2, blk: 15, blkBits: 2, blkCalm: 2, blkLong: 4,  // …і доказів не менше двох. Доказ — відрізок дороги, що «сказав» ≥ 2 біт за 15 с; новий —
                                                       // після 30 с рівної дороги; довга дуга (≥ 4 блоки поспіль) — два докази; згодна точка вишок — теж доказ
  oddHold: 90,                                         // після «повороту, якого на рейсі немає» 90 с руху нічого не стверджуємо
  jump: 2500, back: 3000, reanchor: 60,                              // стрибок версії понад 2,5 км — нова версія; після «знайшов» коридор — 3 км назад і вперед «скільки доїде»
  conc: 0.6, odd: 12, oddN: 6,                                    // поворот від 12° за вікно, якого не пояснює жодна версія, 6 с поспіль — «не на рейсі?»
};

/**
 * Курс рейсу як функція відстані, але з ОКРУГЛЕНИМИ вузлами. Лінія рейсу від сервера — ламана: на трасі вузли стоять рідко
 * (у журналі 01.12 — сім на кілометр), і весь вигин дороги «сидить» у вузлі одним зламом. Фура ж повертає плавно, уздовж дуги.
 * Тому кут кожного вузла розкладаємо рівномірно на половини сусідніх відрізків (не далі SH.round; різкий поворот — перехрестя —
 * не далі SH.roundSharp). Крок — 5 м; курс не загорнутий (кільце — справді 360°).
 */
export function roundedProfile(idx, step = 5) {
  const c = idx.c, cum = idx.cum, m = c.length, total = idx.total, n = Math.max(2, Math.ceil(total / step) + 1), R = new Float32Array(n);   // R — °/м
  const brg = (a, b) => { const kx = Math.cos(a[0] * D2R); return Math.atan2((b[1] - a[1]) * kx, b[0] - a[0]) / D2R; };
  let h0 = null, prevB = null;
  for (let j = 0; j + 1 < m; j++) {
    const len = cum[j + 1] - cum[j]; if (!(len > 0.5)) continue;
    const b = brg(c[j], c[j + 1]);
    if (prevB == null) { h0 = b; prevB = { b, len, d: cum[j] }; continue; }
    const a = ((b - prevB.b + 540) % 360) - 180, D = cum[j];
    if (Math.abs(a) > 0.01) {
      const lim = Math.abs(a) >= SH.sharp ? SH.roundSharp : SH.round, back = Math.max(step / 2, Math.min(prevB.len / 2, lim)), fwd = Math.max(step / 2, Math.min(len / 2, lim));
      const k0 = Math.max(0, Math.floor((D - back) / step)), k1 = Math.min(n - 1, Math.ceil((D + fwd) / step)), w = a / Math.max(1, k1 - k0);
      for (let k = k0; k < k1; k++) R[k] += w / step;
    }
    prevB = { b, len, d: D };
  }
  const H = new Float32Array(n); let acc = h0 || 0; for (let k = 0; k < n; k++) { H[k] = acc; acc += R[k] * step; }
  return { step, n, H, total, at(d) { const x = clamp(d / step, 0, n - 1), i = Math.floor(x), f = x - i; return i >= n - 1 ? H[n - 1] : H[i] + (H[i + 1] - H[i]) * f; } };
}

/** Усе, що Штурман знає про рейс: клітинки, курс, звична швидкість, стеля швидкості в дугах, очікуваний поворот за секунду. */
export function makeGeo(idx, planFn, vmax = 25, cal = null) {
  const c = SH.cell, total = idx.total, n = Math.max(2, Math.floor(total / c) + 1), K = SH.vs.length;
  const prof = roundedProfile(idx);
  const lat = new Float64Array(n), lon = new Float64Array(n), plan = new Float32Array(n), cap = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = Math.min(total, i * c), p = idx.at(d); lat[i] = p.lat; lon[i] = p.lon;
    plan[i] = clamp(planFn ? planFn(d) : 16.7, 3, vmax);
    const kap = Math.abs(prof.at(Math.min(total, d + 10)) - prof.at(Math.max(0, d - 10))) * D2R / 20;
    cap[i] = Math.min(vmax, kap > 1e-5 ? Math.sqrt(SH.aLat / kap) : vmax);
  }
  for (let i = n - 2; i >= 0; i--) cap[i] = Math.min(cap[i], Math.sqrt(cap[i + 1] * cap[i + 1] + 2 * 1.0 * c));   // гальмує заздалегідь
  for (let i = 1; i < n; i++) cap[i] = Math.min(cap[i], Math.sqrt(cap[i - 1] * cap[i - 1] + 2 * 0.6 * c));        // і розганяється не миттю
  const E = [], E2 = [], PI = [];
  for (let k = 0; k < K; k++) {
    const v = SH.vs[k], e = new Float32Array(n);
    for (let i = 0; i < n; i++) { const d = Math.min(total, i * c); e[i] = prof.at(d) - prof.at(Math.max(0, d - v * SH.T)); }
    E.push(e); PI.push(new Float32Array(n));
    const e2 = new Float32Array(n); for (let i = 0; i < n; i++) { const d = Math.min(total, i * c); e2[i] = prof.at(d) - prof.at(Math.max(0, d - v * SH.T2)); }
    E2.push(e2);
  }
  const geo = { n, K, cell: c, total, lat, lon, plan, cap, E, E2, PI, prof, vmax };
  setTempo(geo, cal);
  return geo;
}
/** «Звична» швидкість у клітинці: довкола планової (з вивченою поправкою цієї фури), повільні шари — про затор, швидші за стелю дуги — ні. */
export function setTempo(geo, cal) {
  const { n, K, plan, cap, PI } = geo, m = cal && cal.tempo ? cal.tempo : 0.95, s = cal && cal.tempoS ? cal.tempoS : 0.22;
  for (let i = 0; i < n; i++) {
    let sum = 0; const lim = 1.25 * cap[i] + 1.5;
    for (let k = 1; k < K; k++) { const v = SH.vs[k], z = (v - m * plan[i]) / (s * plan[i] + 2); const g = v > lim && k > 1 ? 0 : Math.exp(-0.5 * z * z) + 0.03; PI[k][i] = g; sum += g; }
    for (let k = 1; k < K; k++) PI[k][i] *= (1 - SH.stand) / sum;
    PI[0][i] = SH.stand;                                                // «стоїмо» — будь-де, зрідка
  }
}

/** Версії «де ми»: імовірність для кожної клітинки рейсу й кожної швидкості. */
export class Belief {
  constructor(geo, cal = null) {
    this.g = geo; this.cal = cal || {};
    this.b = []; this.t = []; for (let k = 0; k < geo.K; k++) { this.b.push(new Float32Array(geo.n)); this.t.push(new Float32Array(geo.n)); }
    this.m = new Float32Array(geo.n); this.ps = new Float64Array(geo.n + 1);
    this.lo = 0; this.hi = geo.n - 1; this.cLo = 0; this.cHi = geo.n - 1;
    this.sec = 0; this.mov = 0; this.held = 0; this.odd = 0; this.oddT = 0; this.still = true; this.sum = null; this.info = 0; this.proof = 0;
    this.uniform(0, geo.total);
  }
  cellOf(d) { return clamp(Math.round(d / this.g.cell), 0, this.g.n - 1); }
  /** «Не знаю, де ми»: рівно по всьому коридору [lo, hi] (метри вздовж рейсу). */
  uniform(lo = 0, hi = this.g.total) {
    const { K, PI } = this.g; this.cLo = this.lo = this.cellOf(lo); this.cHi = this.hi = Math.max(this.lo, this.cellOf(hi));
    for (let k = 0; k < K; k++) { const b = this.b[k]; b.fill(0); for (let i = this.lo; i <= this.hi; i++) b[i] = PI[k][i]; }
    this.norm(); this.held = 0; this.mov = 0; this.info = 0; this.odd = 0; this.oddT = 0; this.proof = 0; this.run = 0; this.gap = 0; this.blkT = 0; this.blkI = 0; this.yn = 0; this.sum = null; this.cHiM = hi; this.blind = true; this.fixes = 0; this.lastTop = null; this.anchored = false;
  }
  /** Місце відоме (GPS, збережене): дзвін довкола d. */
  seed(d, sig = 50) {
    const { K, PI, cell, n } = this.g, s = Math.max(sig, cell), c0 = this.cellOf(d - 4 * s), c1 = this.cellOf(d + 4 * s);
    this.cLo = this.cellOf(d - 4 * s - SH.back); this.cHiM = Math.min(this.g.total, d + 4 * s + SH.back); this.cHi = Math.max(c1, Math.min(n - 1, this.cellOf(this.cHiM))); this.lo = c0; this.hi = c1;
    for (let k = 0; k < K; k++) { const b = this.b[k]; b.fill(0); for (let i = c0; i <= c1; i++) { const z = (i * cell - d) / s; b[i] = PI[k][i] * Math.exp(-0.5 * z * z); } }
    this.norm(); this.held = SH.hold; this.info = 9; this.odd = 0; this.oddT = 0; this.proof = 9; this.sum = null; this.blind = false; this.fixes = 0; this.lastTop = d; this.anchored = true; this.anchorAt = this.mov;
  }
  norm() {
    const { K } = this.g; let s = 0;
    for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i <= this.hi; i++) s += b[i]; }
    if (!(s > 0) || !Number.isFinite(s)) { const lo = this.cLo * this.g.cell, hi = this.cHi * this.g.cell; this.lo = this.cLo; this.hi = this.cHi; for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i <= this.hi; i++) b[i] = this.g.PI[k][i]; } s = 0; for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i <= this.hi; i++) s += b[i]; } void lo; void hi; }
    const r = 1 / s; for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i <= this.hi; i++) b[i] *= r; }
    return s;
  }
  /** Коридор досяжності: поза ним фури бути не може (метри вздовж рейсу). */
  bound(lo, hi) {
    const { K } = this.g, a = this.cellOf(lo), z = this.cellOf(hi); this.cLo = a; this.cHi = Math.max(a, z);
    for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i < a && i <= this.hi; i++) b[i] = 0; for (let i = Math.max(z + 1, this.lo); i <= this.hi; i++) b[i] = 0; }
    this.lo = Math.max(this.lo, a); this.hi = Math.min(this.hi, this.cHi); if (this.hi < this.lo) { this.lo = a; this.hi = this.cHi; }
    this.norm(); this.sum = null;
  }
  /** Коридор росте: за dt секунд фура могла проїхати ще vmax × dt. */
  grow(m) { const { n, cell } = this.g; this.cHiM = Math.min(this.g.total, (this.cHiM != null ? this.cHiM : this.cHi * cell) + m); this.cHi = Math.min(n - 1, Math.round(this.cHiM / cell)); }
  /**
   * Одна секунда. dy — на скільки градусів повернула фура за цю секунду (гіроскоп, навколо вертикалі); moving — їдемо чи стоїмо;
   * useYaw = false — гіроскопу зараз вірити не можна (телефон у руках): версії лише їдуть уперед.
   */
  step(dy, dt = 1, moving = true, useYaw = true) {
    const g = this.g, { K, n, E, E2, PI, cell } = g, c = this.cal, T = SH.T, T2 = SH.T2;
    this.sec += dt;
    if (!moving) { this.still = true; return; }
    if (!this.yh) { this.yh = new Float64Array(T2 + 1); this.yn = 0; this.yacc = 0; }
    // вікно гіроскопа: сума поворотів за останні T секунд руху; секунда «в руках» чи без даних — вікно починаємо заново
    if (useYaw && dy != null && Number.isFinite(dy)) { this.yacc += dy; for (let i = Math.min(this.yn, T2); i > 0; i--) this.yh[i] = this.yh[i - 1]; this.yh[0] = this.yacc; if (this.yn <= T2) this.yn++; }
    else this.yn = 0;
    const info0 = this.info;
    const lo = this.lo, hi = this.hi;
    this.conc = !!this.sum && this.sum.top >= SH.conc;                    // до цієї секунди версія була, по суті, одна
    // 1) швидкість потроху міняється; після зупинки — заново від «звичної»
    const w = SH.walk, rd = this.still ? SH.redrawGo : SH.redraw; this.still = false;
    for (let i = lo; i <= hi; i++) {
      let tot = 0; for (let k = 0; k < K; k++) tot += this.b[k][i];
      if (tot === 0) { for (let k = 0; k < K; k++) this.t[k][i] = 0; continue; }
      let prev = 0, cur = this.b[0][i], carry = 0;
      for (let k = 0; k < K; k++) {
        const nxt = k + 1 < K ? this.b[k + 1][i] : 0;
        let x = (1 - 2 * w) * cur + w * (k > 0 ? prev : cur) + w * (k + 1 < K ? nxt : cur);
        x = (1 - rd) * x + rd * tot * PI[k][i];
        if (PI[k][i] === 0) { carry += x; x = 0; }                       // швидше, ніж дозволяє дуга, — гальмуємо до дозволеного
        this.t[k][i] = x; prev = cur; cur = nxt;
      }
      if (carry > 0) { let k = K - 1; while (k > 1 && PI[k][i] === 0) k--; this.t[k][i] += carry; }
    }
    // 2) усі версії — вперед, кожна своєю швидкістю. Край коридору — межа досяжності (туди фура доїхати не могла): що за нього — зникає;
    //    кінець рейсу — «приїхали»: там версії лишаються
    const end = n - 1, nhi = Math.min(this.cHi, hi + Math.ceil(SH.vs[K - 1] * dt / cell) + 1), atEnd = nhi >= end;
    for (let k = 0; k < K; k++) {
      const b = this.b[k], t = this.t[k], sh = SH.vs[k] * dt / cell, j0 = Math.floor(sh), f = sh - j0;
      for (let i = lo; i <= nhi; i++) b[i] = 0;
      for (let i = lo; i <= hi; i++) {
        const x = t[i]; if (x === 0) continue;
        if (i >= end) { b[end] += x; continue; }
        const j = i + j0;
        if (j >= nhi) { if (atEnd) b[end] += x; continue; }
        b[j] += x * (1 - f); b[j + 1] += x * f;
      }
    }
    this.hi = nhi;
    // 3) гіроскоп проти рейсу: за останні T (і T2) секунд фура повернула на z градусів; версія «клітинка + швидкість» чекала E
    const eps = SH.eps, U = 1 / SH.span;
    const look = (z, Ek, s0, sk, Tw) => {
      const ex = SH.wT / Tw, v0 = s0 * s0, L0 = Math.pow(eps * U + (1 - eps) * Math.exp(-0.5 * z * z / v0) / Math.sqrt(2 * Math.PI * v0), ex);
      let pred = 0;
      for (let k = 0; k < K; k++) {
        const b = this.b[k], e = Ek[k];
        for (let i = lo; i <= nhi; i++) {
          const bi = b[i]; if (bi === 0) continue;
          const ei = e[i]; let L;
          if (ei > -0.05 && ei < 0.05) L = L0;
          else { const r = z - ei, v = v0 + sk * sk * ei * ei; L = Math.pow(eps * U + (1 - eps) * Math.exp(-0.5 * r * r / v) / Math.sqrt(2 * Math.PI * v), ex); }
          const x = bi * L; b[i] = x; pred += x;
        }
      }
      const best = Math.pow((1 - eps) / Math.sqrt(2 * Math.PI * (v0 + sk * sk * z * z)) + eps * U, ex), floor = Math.pow(eps * U, ex);
      if (pred > 0) { const r = 1 / pred; for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = lo; i <= nhi; i++) b[i] *= r; } this.info += Math.min(6, Math.max(0, Math.log2(best / pred))); }
      return { pred, best, floor };
    };
    if (this.yn > T) {
      const z = this.yh[0] - this.yh[T], o = look(z, E, c.sig0 || SH.sig0, c.sigK || SH.sigK, T);
      // чи пояснює хоч якась версія те, що відчув гіроскоп? Помітний поворот, якого не чекала жодна, — фура, можливо, не на рейсі
      // (лише коли версія вже одна: поки шукаємо, більшість версій і не має чекати цього повороту — так вони й відсіюються)
      if (this.conc && Math.abs(z) >= SH.odd && o.pred < o.floor + 0.15 * (o.best - o.floor)) this.odd++; else if (Math.abs(z) < SH.odd * 0.5) this.odd = Math.max(0, this.odd - 0.25);
      if (this.odd >= SH.oddN) { this.oddT = this.mov; this.odd = 0; this.held = 0; }
    }
    if (this.yn > T2) look(this.yh[0] - this.yh[T2], E2, c.sig2 || SH.sig2, c.sigK2 || SH.sigK2, T2);
    // докази: блоки по 15 с, що «сказали» ≥ 2 біт; новий доказ — після перерви; довга дуга — два
    this.blkT = (this.blkT || 0) + dt; this.blkI = (this.blkI || 0) + (this.info - info0);
    if (this.blkT >= SH.blk) {
      if (this.blkI >= SH.blkBits) { this.run = (this.run || 0) + 1; this.gap = 0; if (this.run === 1 || this.run === SH.blkLong) this.proof++; }
      else { this.gap = (this.gap || 0) + 1; if (this.gap >= SH.blkCalm) this.run = 0; }
      this.blkT = 0; this.blkI = 0;
    }
    // 4) крихта — на весь коридор (зрідка: між крихтами рахуємо лише клітинки, де щось є)
    this.leakT = (this.leakT || 0) + dt;
    if (SH.leak > 0 && this.leakT >= SH.leakS) {
      this.leakT = 0; const span = (this.cHi - this.cLo + 1), lk = SH.leak / span;
      for (let k = 0; k < K; k++) { const b = this.b[k], pi = PI[k]; for (let i = this.lo; i <= this.hi; i++) b[i] *= 1 - SH.leak; for (let i = this.cLo; i <= this.cHi; i++) b[i] += lk * pi[i]; }
      this.lo = this.cLo; this.hi = this.cHi;
    }
    this.norm(); this.mov += dt; this.sum = null;
    let s0 = this.summary();
    // головна версія «перестрибнула» в інше місце — це вже інша версія: її докази рахуємо з нуля й суворо, як після пошуку «з нуля»
    if (s0.top >= 0.5) {
      if (this.lastTop != null && Math.abs(s0.d - this.lastTop) > SH.jump + 2 * SH.vs[K - 1] * dt) { this.proof = Math.min(this.proof, 1); this.run = 0; this.blind = true; this.fixes = 0; this.held = 0; this.sum = null; s0 = this.summary(); }
      this.lastTop = s0.d;
    }
    if (s0.one) { this.held += dt; this.sum = null; } else { if (this.held > 0) this.sum = null; this.held = 0; }
    // «знайшов» — далі фура звідси нікуди не дінеться: коридор — від цього місця вперед, скільки встигне доїхати (grow)
    const s1 = this.summary();
    // (і щохвилини підтягуємо коридор до версії: рахувати доводиться кілька кілометрів, а не весь рейс)
    if (s1.found && (!this.anchored || this.mov - this.anchorAt >= SH.reanchor)) { this.anchored = true; this.anchorAt = this.mov; this.bound(Math.max(0, s1.d - 3 * s1.sig - SH.back), Math.min(this.g.total, s1.d + 3 * s1.sig + SH.back)); this.cHiM = this.cHi * cell; }
    else if (!s1.found && this.anchored && s1.top < 0.5) this.anchored = false;
  }
  /** Точка вишок чи Wi-Fi (або GPS — тоді acc малий): версії далеко від неї слабшають. Повертає, чи лежить точка біля рейсу взагалі. */
  fix(lat, lon, acc, { k = SH.netK, min = SH.netMin, tail = SH.netTail, proof = true } = {}) {
    const g = this.g, { K } = g, sig = Math.max(acc, min) * k, kx = Math.cos(lat * D2R) * 111320, ky = 110540;
    let near = Infinity, mass = 0;
    const L = this.m;
    for (let i = this.lo; i <= this.hi; i++) {
      const dx = (g.lon[i] - lon) * kx, dy = (g.lat[i] - lat) * ky, d2 = dx * dx + dy * dy; if (d2 < near) near = d2;
      L[i] = tail + (1 - tail) * Math.exp(-0.5 * d2 / (sig * sig));
    }
    // точка далеко від УСІХ версій (осторонь рейсу чи хибна) — про місце вздовж рейсу вона нічого не каже
    if (Math.sqrt(near) > Math.max(400, 3 * acc)) { this.sum = null; return { on: false, off: Math.round(Math.sqrt(near)) }; }
    for (let k2 = 0; k2 < K; k2++) { const b = this.b[k2]; for (let i = this.lo; i <= this.hi; i++) { b[i] *= L[i]; mass += b[i]; } }
    this.norm(); this.sum = null; this.info += Math.min(8, Math.max(0, -Math.log2(Math.max(mass, 1e-9))));
    if (acc <= 500 && proof) { this.proof++; this.fixes++; }            // точна НОВА точка біля рейсу — доказ (дві — уже два)
    return { on: true, off: Math.round(Math.sqrt(near)), agree: mass };
  }
  /** Підказка людини «приблизно тут» (d — метри вздовж рейсу, sig — наскільки приблизно). Не наказ: tail лишається на решті рейсу. */
  hint(d, sig = 3000, tail = SH.hintTail) {
    const { K, cell } = this.g; let mass = 0;
    for (let k = 0; k < K; k++) { const b = this.b[k]; for (let i = this.lo; i <= this.hi; i++) { const z = (i * cell - d) / sig; b[i] *= tail + (1 - tail) * Math.exp(-0.5 * z * z); mass += b[i]; } }
    this.norm(); this.sum = null; this.held = 0; return mass;
  }
  /** Що Штурман думає просто зараз: версії (місце, вага, розкид), найкраща — з похибкою й швидкістю, чи «знайшов». */
  summary(maxN = 5) {
    if (this.sum) return this.sum;
    const g = this.g, { K, cell, n } = g, lo = this.lo, hi = this.hi, m = this.m, ps = this.ps;
    ps[lo] = 0;
    for (let i = lo; i <= hi; i++) { let x = 0; for (let k = 0; k < K; k++) x += this.b[k][i]; m[i] = x; ps[i + 1] = ps[i] + x; }
    // краї без ваги наступного кроку не рахуємо
    { let a = lo, z = hi; while (a < z && m[a] < SH.trim) a++; while (z > a && m[z] < SH.trim) z--; if (a > lo) { for (let k = 0; k < K; k++) this.b[k].fill(0, lo, a); this.lo = a; } if (z < hi) { for (let k = 0; k < K; k++) this.b[k].fill(0, z + 1, hi + 1); this.hi = z; } }
    const W = Math.round(SH.win / cell), S = Math.round(SH.sep / cell), mass = (a, z) => ps[Math.min(hi, z) + 1] - ps[Math.max(lo, a)];
    // версія — суцільна «пляма» ймовірності: від найгустішого місця в обидва боки, доки густина не впаде до десятої частки
    const peaks = [], used = [];
    for (let r = 0; r < maxN; r++) {
      let bi = -1, bm = 0;
      for (let i = lo; i <= hi; i++) {
        let skip = false; for (const u of used) if (i >= u[0] && i <= u[1]) { skip = true; i = u[1]; break; }
        if (skip) continue;
        const x = mass(i - W, i + W); if (x > bm) { bm = x; bi = i; }
      }
      if (bi < 0 || bm < 0.005) break;
      const thr = 0.1 * bm; let a = bi, z = bi;
      const free = i => !used.some(u => i >= u[0] && i <= u[1]);
      while (a > lo && free(a - 1) && mass(a - 1 - W, a - 1 + W) >= thr) a--;
      while (z < hi && free(z + 1) && mass(z + 1 - W, z + 1 + W) >= thr) z++;
      let s0 = 0, s1 = 0, s2 = 0;
      for (let i = a; i <= z; i++) { const x = m[i]; s0 += x; s1 += x * i; }
      const mu = s0 > 0 ? s1 / s0 : bi; for (let i = a; i <= z; i++) { const x = m[i], dd = (i - mu) * cell; s2 += x * dd * dd; }
      peaks.push({ d: Math.round(mu * cell), mass: s0, sig: Math.round(Math.sqrt(s0 > 0 ? s2 / s0 : 0) + cell / 2), a: a * cell, z: z * cell, end: z >= n - 1 && mu >= n - 1 - W });
      used.push([Math.max(lo, a - S), Math.min(hi, z + S)]);
    }
    peaks.sort((x, y) => y.mass - x.mass);
    const top = peaks[0] || { d: 0, mass: 0, sig: 9999, a: 0, z: 0 }, second = peaks[1] ? peaks[1].mass : 0;
    // швидкість найкращої версії
    let v = 0, vw = 0; { const a = this.cellOf(top.a), z = this.cellOf(top.z); for (let k = 0; k < K; k++) { let x = 0; const b = this.b[k]; for (let i = Math.max(lo, a); i <= Math.min(hi, z); i++) x += b[i]; v += x * SH.vs[k]; vw += x; } }
    const odd = !!this.oddT && this.mov - this.oddT < SH.oddHold;
    const one = top.mass >= SH.found && second <= SH.rest && top.sig <= SH.sigMax;
    // «знайшов»: версія одна й вузька, тримається; доказів вистачає (не один поворот — один схожий вигин на рейсі знайдеться завжди);
    // гіроскоп не чув нічого, чого на рейсі немає; і це не «приїхали» (на фініші версії лише збираються)
    const strict = this.blind && !this.fixes;                           // шукали з нуля, і жодна точка вишок не допомогла
    const found = one && this.held >= (strict ? SH.holdSearch : SH.hold) && this.proof >= (strict ? SH.proofSearch : SH.proof) && !odd && !top.end;
    this.sum = { d: top.d, sig: top.sig, top: top.mass, second, v: vw > 0 ? v / vw : 0, peaks, n: peaks.filter(p => p.mass >= 0.03).length, one, found, held: this.held, info: this.info, proof: this.proof, odd, lo: this.cLo * cell, hi: this.cHi * cell };
    return this.sum;
  }
}
