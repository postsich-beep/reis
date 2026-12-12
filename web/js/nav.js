// Двигун позиції: довіра до GPS, детектор підміни, розрахунок шляху без сигналу, ручна поправка ±100 м.
import { bus, log, S, hav, bearing, destPoint, inUkraine, clamp } from './core.js';
import { RouteTracker } from './drpf.js';
import { motionHint, startMotion } from './sensors.js';
import { gyroK, calBusy } from './calib.js';
import { AccelSpeed } from './accel.js';
import { busSpeed } from './obd.js';

export const pos = {
  mode: 'none',            // 'none' — ще немає позиції, 'approx' — приблизно (вишки, Wi-Fi), 'gps' — довіряємо GPS, 'dr' — рахуємо самі
  lat: null, lon: null, hdg: 0, spd: 0, acc: null,
  raw: null,               // остання прийнята точка GPS
  lostSince: 0, reason: '', drDist: 0, accRef: 0, accBase: 15,
  pending: null,           // GPS повернувся, але показує іншу точку: чекаємо рішення водія
  rd: null, onRoute: false, off: 0,   // положення вздовж маршруту
  sats: null, sim: false, approxSrc: '', approxAge: 0, unconf: null,
  spoofAt: 0               // коли востаннє відкинули підроблену точку (за межами України, неможлива швидкість, програма-підміна)
};

let route = null, routeInUA = true;
let lastFixT = 0, lastTick = Date.now(), vCruise = 0, net = null, compass = null, gpsProvT = 0, jamGoodT = 0;
let yawNow = null, yawRef = null, hdgRef = null;
let moving = true, stillT = 0, varStop = null, varMove = null, lastVar = null;
let badRun = 0, cand = [], hadUA = false, simOn = false, timer = null, carry = 0, approxT = 0;
let netHist = [], apSpd = null, apSpdT = 0, apSpdErr = null;   // швидкість за зсувом вишок/Wi-Fi, коли GPS немає або підмінено
let netSeen = new Map();                        // (1.1.68) координати мережевих точок → коли вперше бачили (див. netStale)
let vCruiseT = 0, motionT = 0;                  // коли востаннє бачили чесну швидкість GPS; коли її зберегли
const journal = [];                             // журнал GPS за останні 40 хв — для розбору, що саме віддає телефон
const J_MS = 40 * 60000;

const ema = (o, v, k = 0.1) => o == null ? v : o + (v - o) * k;
const MAX_SPD = 50;                          // 180 км/год — фура так не їде
// Обмежувач фури (налаштування «Обмежувач», км/год; 0 — вимкнено, як у легковика). Швидше фура не їде, тож:
//  • оцінка швидкості без GPS (розрахунок, вишки, збережена) ніколи не більша за обмежувач;
//  • GPS, що показує на 15 км/год більше за обмежувач, — не наша швидкість: так підміна «затягує» приймач
//    (точки плавні, а швидкість росте 94 → 130). Саме так на М-03 з'явилось «≈106 оцінка».
const vmaxKmh = () => { if (S.vehicle === 'auto') return 0; const v = +((S.truck || {}).vmax); return v > 0 ? v : 0; };   // легковик — без обмежувача
const VMAX = () => vmaxKmh() ? vmaxKmh() / 3.6 : MAX_SPD;          // м/с — стеля для будь-якої оцінки
const SUS_SPD = () => vmaxKmh() ? (vmaxKmh() + 15) / 3.6 : MAX_SPD; // м/с — вище цього GPS для фури неправдоподібний
let startT = Date.now();          // (1.1.52) let — повторення журналу на стенді «перезапускає» програму (benchRestart)
let lockT = 0, netInnov = [], manualSpd = null, manualSpdT = 0;
// (1.1.52) оцінка місця з похибкою понад 5 км — не ведемо, «місце не підтверджене»; вишки, що 2 рази поспіль кажуть «далеко» — переставляємо;
// позначка «чекає» на повороті, а фура їде — показана похибка росте (waitMv — з якого часу в русі чекаємо)
const UNCONF_SIG = 5000, UNCONF_ACC = 8000, UNCONF_AFTER = 90000;
let netRel = [], waitMv = null, manualAt = 0, nowhereT = 0;
let manPt = null;                               // (1.1.68) де водій сам сказав «я тут» (точка й час) — для повернення на GPS
bus.on('drAct', a => { if (a && a.k !== 'speed' && a.k !== 'claim') manualAt = Date.now(); });     // водій сам поправив позначку — вишкам 5 хв не переставляти
let turns = [], yawHist = [], lastTurnEv = 0, holdSince = 0, gyroSeen = 0, heldTurn = null, plan = [];
/* (1.1.72) ТРЕТІЙ КЛЮЧ ДЛЯ ПОВЕРНЕННЯ GPS — ДАТЧИКИ ТЕЛЕФОНА (журнал водія 10.12, місто). Позначка без GPS стояла на рейсі за
   5,8 км від фури (рейс почався з іншого місця), а точні точки GPS (±4–8 м, 14 супутників) 7 хв і більше чекали «Прийняти GPS»:
   далеко від розрахунку, на рейсі не лежали, вишки не підтверджували. А телефон сам знав, що GPS правдивий: фура стояла — GPS
   казав «0 км/год» і телефон не трусило; рушила — GPS дав швидкість і трусити почало; на повороті курс за GPS змінився на 41–46°,
   гіроскоп — на 41–45°. Підміна GPS (чужий передавач) датчиків телефона не підробить. Тепер такий збіг — ключ: GPS повертаємо,
   якщо за останні WIN_MS точні точки (до ACC м) збігаються з датчиками — або поворот (курс за GPS ≈ гіроскоп, від TURN°), або
   «стоїть / їде» (вібрація телефона, коли GPS їде, у RATIO раз більша, ніж коли стоїть), і жодного розбіжного повороту. У зоні, де
   за 30 хв бачили підміну, — лише два повороти. Позначка сама навпроти — не ключ (вона й помилилась). */
export const SENSE = { WIN_MS: 150000, ACC: 25, VMOV: 4, VSTILL: 0.5, NVAR: 8, RATIO: 2.5, TURN: 35, DT0: 12000, DT1: 25000, TOL: 12, TOLK: 0.3, BAD: 40, YLAG: 1500 };
let gtrack = [], vlog = [], ylog = [];
// вікно останніх WIN_MS; годинник телефона пішов назад (переведення часу) — починаємо з чистого
const winPush = (arr, x) => { if (arr.length && arr[arr.length - 1].t > x.t) arr.length = 0; arr.push(x); while (arr.length && x.t - arr[0].t > SENSE.WIN_MS) arr.shift(); };
function senseKeys(now) {
  const T = gtrack.filter(p => now - p.t <= SENSE.WIN_MS);
  const near = (arr, t, max) => { let b = null, bd = max; for (const x of arr) { const d = Math.abs(x.t - t); if (d < bd) { bd = d; b = x; } } return b; };
  // 1) стоїть / їде — вібрація телефона в ті самі секунди
  const still = [], mov = [];
  for (const p of T) { if (p.spd == null) continue; const v = near(vlog, p.t, 1500); if (!v) continue; if (p.spd < SENSE.VSTILL) still.push(v.v); else if (p.spd > SENSE.VMOV) mov.push(v.v); }
  const med = a => { const x = a.slice().sort((m, n) => m - n); return x[Math.floor(x.length / 2)]; };
  const motion = still.length >= SENSE.NVAR && mov.length >= SENSE.NVAR && med(mov) >= SENSE.RATIO * Math.max(med(still), 1e-4);
  // 2) повороти — зміна курсу за GPS (за ~3 с руху) проти зміни курсу за гіроскопом (із запізненням YLAG на середину відрізка)
  const yawAt = t => { let a = null, b = null; for (const y of ylog) { if (y.t <= t) a = y; else { b = y; break; } } if (!a || !b || b.t - a.t > 3000) return null; return a.yaw + (b.yaw - a.yaw) * (t - a.t) / Math.max(1, b.t - a.t); };
  const cs = [];
  for (let i = 3; i < T.length; i++) { const p = T[i], q = T[i - 3];
    if (p.spd == null || p.spd <= SENSE.VMOV || p.t - q.t > 6000 || hav(q, p) < 15) continue;
    const y = yawAt(p.t - SENSE.YLAG); if (y != null) cs.push({ t: p.t, c: bearing(q, p), y }); }
  let turnsOk = 0, bad = 0, nextT = 0;
  for (let i = 0; i < cs.length; i++) {
    if (cs[i].t < nextT) continue;
    const j = cs.findIndex((x, k) => k > i && x.t - cs[i].t >= SENSE.DT0 && x.t - cs[i].t <= SENSE.DT1); if (j < 0) continue;
    const dc = ((cs[j].c - cs[i].c + 540) % 360) - 180; if (Math.abs(dc) < SENSE.TURN) continue;
    const e = Math.abs((cs[j].y - cs[i].y) - dc);
    if (e <= Math.max(SENSE.TOL, SENSE.TOLK * Math.abs(dc))) { turnsOk++; nextT = cs[j].t + 5000; } else if (e > SENSE.BAD) { bad++; nextT = cs[j].t; }
  }
  return { motion, turns: turnsOk, bad, nStill: still.length, nMov: mov.length };
}
export const senseState = () => ({ ...senseKeys(Date.now()), g: gtrack.length, y: ylog.length, v: vlog.length });   // для «Лабораторії» й перевірок
// 1.1.8: без GPS по рейсу веде «хмара» можливих положень (drpf.js), звірена з гіроскопом на кожному повороті.
// Старий фільтр (kf) лишився запасним: без рейсу і для порівняння на стенді (S.drAlgo = 'kf').
let trk = null, trkFor = null, trkCal = null;
const usePf = () => S.drAlgo !== 'kf';
function tracker() {
  if (!route) return null;
  if (trkFor !== route) { trk = new RouteTracker(route, { planFn: planSpeed, vmax: VMAX(), ...(S.drOpts || {}) }); trkFor = route; }
  return trk;
}
export const drTracker = () => (trk && trk.on && pos.mode === 'dr') ? trk : null;
// (1.1.54) «Штурману» (agent.js): рейс, яким зараз веде ведення, і стеля швидкості фури
export const navRoute = () => route;
export const vmaxNow = () => VMAX();
// звідки контрольні точки рейсу (для карти й підказок): є навіть до втрати GPS
export function routeCps() { const t = tracker(); return t ? t.cps : []; }
/* ---------- фільтр «місце і швидкість уздовж маршруту» (без GPS) ----------
   Один стан на все: d — де ми на маршруті, v — швидкість, P — наскільки впевнені. Кожну секунду: d += v·dt.
   Вишки й Wi-Fi проєктуються на маршрут (помилка вбік на 1,5 км тоді не заважає) і м'яко тягнуть d і v.
   Швидкість, коли її ніхто не каже: плановa швидкість ділянки (з маршруту, не більша за обмежувач) — тож позначка
   не стоїть, якщо машина їде. Акселерометр каже «стоїмо» — v = 0. Водій назвав швидкість — вона головна.
   Так поводиться BlindDriver: метка не зупиняється, похибку виправляють ±100 і вишки. */
const kf = { on: false, d: 0, v: 0, Pdd: 0, Pdv: 0, Pvv: 0, src: '', out: [] };
let kfAcc = false;                              // (1.1.37) швидкість розрахунку зараз тримається акселерометра (щойно рушили з місця)
// Якість супутникового сигналу (AGC, C/N0) і еталон цього телефона, знятий, поки GPS справжній
export const gq = { agc: null, cn0: null, n: 0, t: 0, agcBase: null, cnBase: null, verdict: '' };

// Чи схожа точка на справжню. Підміна в Україні переносить телефон у Перу, Москву тощо — такі точки не беремо ніколи.
function fake(f, now) {
  if (!S.spoof || f.sim && !f.spoofSim) return '';
  if (f.mock) return 'mock';
  if (!inUkraine(f)) return 'bounds';
  if (f.spd != null && f.spd > MAX_SPD) return 'speed';
  // Розбіжність із вишками — слабкий доказ: у полі мережеве місце буває хибним на 5–10 км (так було на М-03).
  // Тож відкидаємо лише великий розрив (понад 25 км) і не чіпаємо точку, що лежить на нашому маршруті
  // або плавно продовжує останній справжній трек — підміна так не поводиться.
  if (f.prov !== 'network' && net && now - net.rt < 60000 && net.acc <= 2500) {
    const dn = hav(net, f);
    const onRoute = route && (() => { const l = route.locate(f, pos.rd); return l && l.off < 120; })();
    const smooth = pos.raw && pos.mode === 'gps' && now - pos.raw.rt < 120000 && hav(pos.raw, f) / Math.max((now - pos.raw.rt) / 1000, 1) < 45;
    const sus = gq.verdict === 'spoof' && now - gq.t < 10000;
    if (!onRoute && !smooth && (dn > Math.max(25000, 6 * net.acc) || (sus && dn > 8000))) return 'net';
  }
  // (1.1.51, замечание власника 01.12) Недосяжна точка. Підміна (чи «луна» справжнього сигналу, записаного деінде) поклала фуру на
  // наш же рейс за сотню кілометрів попереду, біля фінішу; точку «на нашому маршруті» вище не чіпаємо — і позначка перескочила. Фура не їде швидше
  // за свою найбільшу швидкість: від останнього справжнього місця (reis.lastGood) за час, що минув, вона не могла заїхати далі, ніж
  // 1,25 × найбільша швидкість × час + 3 км (+ точність самої точки). Далі — підміна, хоч би де лежала. У режимі GPS це вже ловить
  // «стрибок»; тут — після перезапуску, «приблизно» і без GPS. Якір — лише справжня точка GPS, не розрахунок: розрахунок без GPS,
  // що стартував зі старої точки, буває хибним на десятки й сотні кілометрів, і тоді він не пускав би справжній GPS.
  // Лише точки супутників (gps, точне fused): вишки не підміниш, а помиляються вони й на 10 км (для них — netCorrect); і не власний
  // збережений розрахунок ('saved' після перезапуску).
  const gnss = f.prov === 'gps' || (f.prov === 'fused' && f.acc != null && f.acc < 150);
  if (gnss && pos.mode !== 'gps' && !f.sim) {
    const a = lastGoodGet();
    if (a) {
      // час — коли точка прийшла, а не час у самій точці: підміна підробляє і його
      const dt = Math.max(0, now - a.t) / 1000;
      if (hav(a, f) > 1.25 * VMAX() * dt + 3000 + (f.acc || 0)) return 'reach';
    }
  }
  return '';
}
// Останнє справжнє місце (reis.lastGood) — з часом; null, якщо немає
function lastGoodGet() {
  try { const g = JSON.parse(localStorage.getItem('reis.lastGood') || 'null'); return g && g.lat != null && g.t > 0 ? g : null; } catch (_) { return null; }
}
function spoofSeen(why, f) {
  const first = Date.now() - pos.spoofAt > 60000;
  pos.spoofAt = Date.now(); pos.spoofWhy = why; pos.spoofProv = f.prov; pos.spoofLat = +f.lat; pos.spoofLon = +f.lon; pos.spoofSpd = f.spd;
  if (first) log('warn', `підміна GPS (${why}, ${f.prov}): ${(+f.lat).toFixed(3)}, ${(+f.lon).toFixed(3)} — відкинуто`);
  bus.emit('spoof', { why, prov: f.prov });
}
// Остання чесна швидкість: переживає перезапуск, щоб у зоні підміни спідометр не падав у «—».
function saveMotion(now) {
  if (now - motionT < 5000 || pos.sim) return; motionT = now;
  try { localStorage.setItem('reis.motion', JSON.stringify({ v: Math.round(vCruise * 10) / 10, t: now })); } catch (_) {}
}
// (1.1.58, прохання власника) Останнє місце зі справжнім GPS — «де зник GPS» на екрані «Знайдіть себе на карті»: видно, де й коли
// пропав сигнал. Окремо від reis.lastGood: туди пишеться й місце, яке поставила людина.
let lastGpsMem = null, lastGpsSaveT = 0;
function gpsMark(f, now) {
  if (f) lastGpsMem = { lat: +(+f.lat).toFixed(6), lon: +(+f.lon).toFixed(6), acc: f.acc == null ? null : Math.round(f.acc), t: now };
  if (!lastGpsMem || (f && now - lastGpsSaveT < 10000)) return; lastGpsSaveT = now;
  try { localStorage.setItem('reis.lastGps', JSON.stringify(lastGpsMem)); } catch (_) {}
}
export function lastGps() {
  if (lastGpsMem) return lastGpsMem;
  try { const g = JSON.parse(localStorage.getItem('reis.lastGps') || 'null'); return g && g.lat != null && g.t > 0 ? g : null; } catch (_) { return null; }
}
// Останнє справжнє місце: з нього стартуємо після перезапуску, якщо GPS підмінено.
let goodT = 0;
function saveGood() {
  const now = Date.now(); if (now - goodT < 20000 || pos.lat == null || pos.sim) return; goodT = now;
  try { localStorage.setItem('reis.lastGood', JSON.stringify({ lat: pos.lat, lon: pos.lon, t: now })); } catch (_) {}
}
// (1.1.50) Перезапуск програми без GPS (оновлення інтерфейсу, система вивантажила програму, оболонка перезавантажила сторінку):
// раніше розрахункове місце пропадало. Після перезапуску позначка ставала на ОСТАННЮ СПРАВЖНЮ точку GPS (могла бути годину
// тому й за десятки кілометрів), 45 с чекала «чи не з'явиться GPS» і лише тоді «їхала» від неї — показувала застаріле.
// Тепер розрахунок на рейсі зберігаємо раз на 5 с (і перед тим, як сторінка зникне): місце вздовж рейсу, швидкість, похибку.
// Після перезапуску — той самий рейс (звіряємо за довжиною й кінцями) і запис не старший 3 год: позначка одразу там,
// плюс шлях за час перерви (швидкість × час; довга перерва — 0,85, як для останньої точки, похибка росте).
const DR_KEY = 'reis.drState', DR_FRESH = 3 * 3600e3;
const routeKey = r => { if (!r || !r.c || !r.c.length) return ''; const a = r.c[0], b = r.c[r.c.length - 1]; return `${Math.round(r.total)}:${(+a[0]).toFixed(4)},${(+a[1]).toFixed(4)}:${(+b[0]).toFixed(4)},${(+b[1]).toFixed(4)}`; };
let drSavedT = 0, drStored = false, resumeDr = null;
function saveDr(force) {
  const now = Date.now();
  if (pos.sim || simOn || !route || pos.mode !== 'dr' || !pos.onRoute || pos.rd == null) return;
  if (!force && now - drSavedT < 5000) return; drSavedT = now;
  const v = Number.isFinite(pos.spd) ? pos.spd : vCruise;
  try { localStorage.setItem(DR_KEY, JSON.stringify({ rd: Math.round(pos.rd), v: Math.round(Math.max(0, v) * 10) / 10, sig: Math.round(pos.acc || 300), t: now, rk: routeKey(route), lat: pos.lat, lon: pos.lon, un: pos.unconf ? pos.unconf.t : undefined })); drStored = true; } catch (_) {}
}
function clearDr() { if (!drStored && !resumeDr) return; drStored = false; resumeDr = null; try { localStorage.removeItem(DR_KEY); } catch (_) {} }

// Планова швидкість ділянок маршруту (час Valhalla для фури) — запасна швидкість, коли інших немає
function makePlan(idx, mans) {
  const out = [];
  if (idx && mans) for (const m of mans) {
    const i0 = Math.min(m.i0, idx.cum.length - 1), i1 = Math.min(m.i1, idx.cum.length - 1), d0 = idx.cum[i0], d1 = idx.cum[i1];
    if (d1 - d0 > 30 && m.time > 0) out.push([d0, d1, (d1 - d0) / m.time]);
  }
  return out;
}
export function planSpeed(d) {
  const seg = plan.find(x => d >= x[0] && d < x[1]);
  return clamp(seg ? seg[2] : 16.7, 5, VMAX());        // невідомо — 60 км/год
}
export function setRoute(idx, mans = null) {
  if (!idx) clearDr();                                                  // (1.1.50) рейс завершили — збережений розрахунок ні до чого
  lastMans = mans; bus.emit('navRoute', { c: idx ? idx.c : null, mans });   // (1.1.48) журнал «Допомога в розробці»: рейс, як його бачить ведення
  const keepDr = pos.mode === 'dr' && route && idx && pos.onRoute;     // перебудова під час розрахунку — лишаємось на маршруті
  plan = makePlan(idx, mans); heldTurn = null; rejoinHold = 0;
  if (!idx || !keepDr) kf.on = false;
  // (1.1.53, журнал власника 01.12, 11:43) Рейс перебудували під час ведення без GPS — стара «хмара» лишалась увімкненою й вела
  // позначку СВОЄЮ відстанню (33 км старого рейсу) по лінії нового: позначка стала за 33 км попереду, а коли стару хмару замінила
  // нова (вимкнена) — 55 хв ішов простий розрахунок без звірки поворотів, аж до перезапуску програми. Стара хмара — про старий рейс.
  if (trk && trkFor !== idx) trk.on = false;
  netOffRun = []; netOffHold = false;
  route = idx; pos.rd = null; pos.onRoute = false; pos.off = 0;
  routeInUA = true;
  turns = idx ? findTurns(idx) : [];
  if (idx) for (let i = 0; i < idx.c.length; i += 200) if (!inUkraine({ lat: idx.c[i][0], lon: idx.c[i][1] })) { routeInUA = false; break; }
  if (idx && pos.lat != null) {
    const loc = idx.locate(pos, null);
    if (keepDr && loc && loc.off < 400) {
      // місце позначки — на новому рейсі: звідси нова хмара й замок на поворотах НОВОГО рейсу (причина й «не підтверджено» — як були)
      const sig = clamp(Math.max(pos.acc || 0, loc.off + 60), 60, UNCONF_ACC);
      pos.rd = loc.d; pos.onRoute = true; pos.off = 0; waitMv = null; netInnov = []; holdSince = 0;
      const a = idx.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
      pos.accRef = pos.drDist; pos.accBase = sig; pos.acc = Math.round(sig);
      kfInit(pos.rd, sig);
    }
    else matchRoute(pos, pos.spd);
  }
  if (idx && pos.mode === 'dr' && !pos.onRoute) rejoinRoute();    // (1.1.34) рейс задали (чи перебудували), коли GPS уже не було
  if (idx && pos.mode === 'approx' && !simOn) tryLock();
}

/* ---------- ведення по маршруту без GPS ----------
   Коли GPS немає або йому не можна вірити, позначка не стрибає за вишками (у полі вони помиляються на кілометри),
   а їде маршрутом: остання чесна швидкість × час, зупинки — з акселерометра, повороти — з гіроскопа.
   Вишки лише м'яко виправляють, якщо розрахунок явно відстав чи випередив. Так само працює BlindDriver. */
function estimateRd() {
  if (!route) return null;
  let a = null, b = null;
  try {
    const lg = JSON.parse(localStorage.getItem('reis.lastGood') || 'null');
    if (lg && lg.lat != null && Date.now() - lg.t < 30 * 60000) {
      const l = route.locate(lg, null), age = (Date.now() - lg.t) / 1000;
      // (1.1.34) до 1,5 км від рейсу (АЗС, стоянка): похибка — скільки було вбік; раніше далі 300 м остання точка не бралась
      if (l && l.off < REJOIN_MAX) a = { d: Math.min(route.total, l.d + (vCruise > 0.5 ? vCruise * age * 0.85 : 0)), sig: 150 + l.off + 0.25 * vCruise * age, src: 'last', age };
    }
  } catch (_) {}
  if (net && Date.now() - net.rt < 120000) {
    const l = route.locate(net, a ? a.d : pos.rd);
    if (l && l.off < Math.max(6000, 3 * net.acc)) b = { d: l.d, sig: Math.max(1500, net.acc), src: 'net', age: (Date.now() - net.rt) / 1000 };
  }
  if (a && b) return Math.abs(a.d - b.d) < 2 * b.sig + a.sig ? a : b;
  if (a || b) return a || b;
  // Ні свіжої справжньої точки, ні вишок (на Samsung без «Точності Google» мережевого місця немає зовсім):
  // беремо будь-яке відоме місце біля маршруту — далі поведе планова швидкість, а водій поправить («Де ви?», ±100).
  const cands = [];
  try { const lg = JSON.parse(localStorage.getItem('reis.lastGood') || 'null'); if (lg && lg.lat != null) cands.push(lg); } catch (_) {}
  if (pos.lat != null) cands.push({ lat: pos.lat, lon: pos.lon });
  for (const p of cands) { const l = route.locate(p, null); if (l && l.off < 5000) return { d: l.d, sig: 1500, src: 'stale', age: p.t > 0 ? (Date.now() - p.t) / 1000 : null }; }
  return null;
}
function placeOnRoute(d, accBase, reason, keepUnconf = false) {
  if (!keepUnconf) pos.unconf = null;
  waitMv = null;
  bus.emit('drPlace', { reason, d: Math.round(d), sig: Math.round(accBase) });        // (1.1.52) у журнал розробника: звідки й з якою похибкою
  pos.rd = clamp(d, 0, route.total); pos.onRoute = true; pos.off = 0;
  const p = route.at(pos.rd); pos.lat = p.lat; pos.lon = p.lon; pos.hdg = p.brg;
  if (pos.mode !== 'dr') { pos.mode = 'approx'; enterDR(reason); carry = 0; }    // оцінка вже врахувала час
  else pos.reason = reason;
  pos.accRef = pos.manRef = pos.drDist; pos.accBase = accBase; pos.acc = Math.round(accBase); netInnov = []; holdSince = 0;
  kfInit(pos.rd, accBase);
  bus.emit('pos', pos);
}
// (1.1.34) Повернення на рейс. Рейс іде, GPS зник, а остання точка лежала збоку від лінії рейсу більше ніж на 45–120 м
// (АЗС, стоянка, з'їзд, або глушіння вже кидало точки вбік). Раніше позначка йшла «вільним» розрахунком за гіроскопом
// і на рейс уже не поверталась: «перестав вести, збився, хоча їхали по маршруту» (водій, 26.11). Рейс задано — водій
// їде ним, тож ставимо позначку на найближче місце рейсу (похибка — скільки було вбік) і ведемо далі по рейсу.
// Далі від рейсу, ніж REJOIN_MAX, — це справді інша дорога: лишаємо вільний розрахунок, але щоп'ять секунд пробуємо знову,
// і щойно розрахована точка в межах своєї похибки дійде до рейсу — повертаємо на рейс.
const REJOIN_MAX = 1500;
let rejoinT = 0, rejoinHold = 0;
/** (1.1.37) Водій з'їхав на іншу дорогу, і рейс зараз перебудовується звідси (guide.js): стільки мілісекунд позначку на СТАРИЙ рейс
 *  не повертаємо — інакше вона поїде дорогою, якою фура вже не їде. Новий рейс (setRoute) притримку знімає. 0 — зняти. */
export function holdRejoin(ms) { rejoinHold = ms > 0 ? Date.now() + ms : 0; }
function rejoinRoute(lim = REJOIN_MAX) {
  if (!route || pos.onRoute || pos.lat == null || pos.mode !== 'dr' || simOn) return false;
  if (Date.now() < rejoinHold) return false;
  const l = route.locate(pos, pos.rd); if (!l || l.off > lim) return false;
  log('info', `GPS немає, позначка була за ${Math.round(l.off)} м від рейсу — ставимо на рейс і ведемо по ньому`);
  placeOnRoute(l.d, clamp(l.off + 120, 120, REJOIN_MAX), pos.reason || 'timeout');
  bus.emit('rejoin', { off: Math.round(l.off) });
  return true;
}
// Старт фільтра: швидкість — від водія, з останнього чесного GPS, з Wi-Fi або планова.
function kfInit(d, sig) {
  const now = Date.now();
  let v, sv, src;
  if (manualSpd != null) { v = manualSpd; sv = 1; src = 'manual'; }
  else if (vCruise > 0.5 && now - vCruiseT < 10 * 60000) { v = Math.min(vCruise, VMAX()); sv = 2.5; src = 'gps'; }
  else if (apSpd != null && now - apSpdT < 60000) { v = Math.min(apSpd, VMAX()); sv = Math.max(3, apSpdErr || 3); src = 'net'; }
  else { v = planSpeed(d); sv = 7; src = 'plan'; }
  Object.assign(kf, { on: true, d, v, Pdd: sig * sig, Pdv: 0, Pvv: sv * sv, src, out: [], measT: 0 });
  // (1.1.52) місце не підтверджене — без хмари й замка: простий розрахунок за планом, повороти не звужують похибку
  if (usePf() && tracker() && !pos.unconf) { trk.init(d, Math.max(sig, 15), v, Math.max(sv, 1.5), now / 1000, src === 'gps' || src === 'manual'); trkCal = { sig: trk.est.sig, t: now }; }
  else if (trk) { trk.on = false; pos.cp = null; }                       // (1.1.53) і кнопки «Поворот» немає: звіряти нема з чим
}
// Вишки/Wi-Fi: точка, спроєктована на маршрут. Викиди (стрибок вишки на 10 км) ігноруємо, доки 3 поспіль не скажуть те саме.
function kfMeasure(z, acc) {
  const R = Math.pow(Math.max(acc * 0.7, 250), 2), inn = z - kf.d, S = kf.Pdd + R;
  if (inn * inn > 9 * S) {
    kf.out.push(inn); if (kf.out.length > 3) kf.out.shift();
    if (kf.out.length < 3 || !kf.out.every(x => Math.sign(x) === Math.sign(inn) && Math.abs(x - inn) < 3 * Math.sqrt(R))) return false;
    kf.Pdd += inn * inn; kf.Pdv = 0; kf.Pvv = Math.max(kf.Pvv, 25);   // три поспіль — ми справді не там: довіряємо вишкам і заново вчимо швидкість
  }
  kf.out = [];
  const S2 = kf.Pdd + R, Kd = kf.Pdd / S2, Kv = kf.Pdv / S2;
  kf.d += Kd * inn; if (manualSpd == null) kf.v = clamp(kf.v + Kv * inn, 0, VMAX());
  const Pdd = kf.Pdd, Pdv = kf.Pdv;
  kf.Pdd = (1 - Kd) * Pdd; kf.Pdv = (1 - Kd) * Pdv; kf.Pvv = kf.Pvv - Kv * Pdv;
  if (kf.src === 'plan' && kf.Pvv < 12) kf.src = 'net';
  kf.d = clamp(kf.d, 0, route.total); kf.measT = Date.now();
  return true;
}
// Автоматично: рейс іде, GPS підмінено або давно немає, а вишки кажуть, що ми десь біля маршруту.
function tryLock() {
  const now = Date.now();
  if (!route || pos.mode !== 'approx' || now - lockT < 5000) return;
  // (1.1.50) перезапуск посеред розрахунку без GPS: той самий рейс — продовжуємо з того місця, де були (5 с — раптом GPS уже є)
  if (resumeDr && lastFixT < startT && now - startT <= 5000) return;          // (1.1.52) перші 5 с — чекаємо: продовжимо збережений розрахунок
  if (resumeDr && lastFixT < startT && now - startT > 5000) {
    const r = resumeDr; resumeDr = null;
    if (r.rk && r.rk === routeKey(route)) {
      const age = clamp((now - r.t) / 1000, 0, DR_FRESH / 1000), v = Math.max(0, +r.v || 0);
      const d = Math.min(route.total, r.rd + v * age * (age > 60 ? 0.85 : 1)), sig = clamp((+r.sig || 300) + 0.3 * v * age + 30, 60, 3000);
      if (v > 0.5) { vCruise = Math.min(v, VMAX()); vCruiseT = now; }
      lockT = now;
      log('info', `ведення без GPS: продовжуємо після перезапуску програми (перерва ${Math.round(age)} с), ±${Math.round(sig)} м`);
      // (1.1.52) до перезапуску місце було не підтверджене — таким і лишається (перезапуск нічого не підтвердив)
      if (r.un) { pos.unconf = { t: r.un, age: null, src: 'stale' }; placeOnRoute(d, UNCONF_ACC, 'resume', true); bus.emit('posUnconf', { ...pos.unconf, acc: UNCONF_ACC }); return; }
      placeOnRoute(d, sig, 'resume');
      bus.emit('drResume', { age: Math.round(age), d: Math.round(d), sig: Math.round(sig) });
      return;
    }
  }
  const noGps = now - Math.max(lastFixT, startT) > 45000, spoof = now - pos.spoofAt < 300000;
  if (!noGps && !spoof) return;
  lockT = now;
  const e = estimateRd();
  // (1.1.53) зачепитись нема за що (жодної точки біля рейсу): позначки на рейсі немає зовсім — питаємо людину (протокол «Де я?»)
  if (!e) { if (now - nowhereT > 300000) { nowhereT = now; bus.emit('posUnconf', { t: now, age: null, src: 'none', acc: null }); } return; }
  // (1.1.52, журнал власника 01.12) Місце не підтверджене. Програму відкрили (чи перезапустили) без GPS, а остання справжня точка —
  // давня: «stale» (старша за 30 хв) або оцінка з похибкою понад 5 км. Раніше позначка ставала на рейс біля неї з «±1,5 км», хоч точці
  // були години, і звірка поворотів «упевнювалась» у ній: на дорозі — 200 км позаду при «±53 м». Тепер чесно: позначка йде за планом
  // рейсу (як і раніше — щоб не «зависала на першій точці», замечание з S10), але з похибкою «невідомо де» (до 8 км), без звірки
  // поворотів і замка (простий розрахунок, не хмара); повідомлення «Де ви зараз — невідомо…» і кнопка «На маршрут». Знімається, щойно
  // водій скаже, де він, прийде GPS або вишки.
  if (e.src === 'stale' || e.sig > UNCONF_SIG) {
    // (1.1.53) …але не поспішаємо: зранку GPS «холодний» і шукає супутники до півтори хвилини — «не знаю, де ви» кажемо лише за 90 с
    // без GPS (у зоні підміни — одразу)
    if (!spoof && now - Math.max(lastFixT, startT) < UNCONF_AFTER) { lockT = now - 4000; return; }
    pos.unconf = { t: now, age: e.age == null ? null : Math.round(e.age), src: e.src };
    log('warn', `ведення без GPS: місце не підтверджене (остання справжня точка ${e.age == null ? 'невідомо коли' : Math.round(e.age / 60) + ' хв тому'}) — веду за планом приблизно, повороти не звіряю`);
    bus.emit('drStart', { src: e.src, age: pos.unconf.age, d: Math.round(e.d), sig: UNCONF_ACC, unconf: true });
    placeOnRoute(e.d, UNCONF_ACC, spoof ? 'spoof' : 'timeout', true);
    bus.emit('posUnconf', { ...pos.unconf, acc: UNCONF_ACC });
    return;
  }
  log('info', `ведення по маршруту без GPS: старт з ${e.src === 'last' ? 'останньої справжньої точки' : 'вишок'}, ±${Math.round(e.sig)} м`);
  bus.emit('drStart', { src: e.src, age: e.age == null ? null : Math.round(e.age), d: Math.round(e.d), sig: Math.round(e.sig) });
  placeOnRoute(e.d, clamp(e.sig, 100, 3000), spoof ? 'spoof' : 'timeout');
}
// Вручну: «На маршрут» — з найкращої оцінки або з точки, яку водій указав на карті.
export function snapToRoute(p = null) {
  if (!route) return false;
  if (p) { const l = route.locate(p, pos.rd); if (!l || l.off > 600) return false; placeOnRoute(l.d, 60, 'manual'); return true; }
  const e = estimateRd() || (pos.lat != null ? (() => { const l = route.locate(pos, pos.rd); return l ? { d: l.d, sig: Math.max(300, l.off) } : null; })() : null);
  if (!e) return false;
  placeOnRoute(e.d, clamp(e.sig, 100, 3000), 'manual');
  return true;
}
// «Де ви?»: водій вибрав місто чи орієнтир на маршруті — ставимо туди позначку й ведемо далі.
export function placeAtD(d, sig = 400) { if (!route) return false; bus.emit('drAct', { k: 'place', d }); const at = route.at(clamp(d, 0, route.total)); humanVsGps(at); placeOnRoute(d, sig, 'manual'); manualAt = Date.now(); manPt = { lat: at.lat, lon: at.lon, t: manualAt }; return true; }
// (1.1.53) Людина ставить позначку далі 3 км від місця, яке показує справний на вигляд GPS: хто правий — програма сама не вирішує.
// GPS після цього сам не повертається (як у зоні підміни): чекає кнопки «Прийняти GPS». Так плавна підміна не переб'є водія,
// а помилка водія не переб'є справжній GPS без його згоди.
function humanVsGps(p) {
  if (pos.mode !== 'gps' || !pos.raw || !p || p.lat == null) return;
  const d = hav(pos.raw, p); if (d <= 3000) return;
  pos.spoofAt = Date.now(); pos.spoofWhy = 'human'; pos.spoofProv = 'gps';
  log('warn', `водій поставив позначку за ${Math.round(d / 100) / 10} км від GPS — GPS повернеться лише через «Прийняти GPS»`);
  bus.emit('humanVsGps', { d: Math.round(d) });
}
export const estimateNow = () => estimateRd();
// Швидкість від водія (спідометр фури): поки GPS немає, рахуємо за нею. 0 — «стою». null — авто.
export function setManualSpeed(kmh) {
  bus.emit('drAct', { k: 'speed', kmh });
  manualSpd = kmh == null ? null : Math.max(0, kmh) / 3.6; manualSpdT = Date.now();
  if (kf.on) { if (manualSpd != null) { kf.v = manualSpd; kf.Pvv = 1; kf.src = 'manual'; } else { kf.src = 'plan'; kf.Pvv = 36; } }
  if (manualSpd != null && pos.mode !== 'dr' && pos.mode !== 'gps' && route) snapToRoute();
  bus.emit('pos', pos);
}
export const manualSpeed = () => manualSpd == null ? null : Math.round(manualSpd * 3.6);
// Вишки й Wi-Fi під час розрахунку по маршруту: у фільтр (місце і швидкість уздовж маршруту)
// (1.1.53, журнал власника 01.12 — 5 годин без GPS) З'ЇЗД ІЗ РЕЙСУ ЗА ВИШКАМИ Й WI-FI. За день фура тричі з'їжджала з рейсу, і щоразу
// мережеві точки (точність 50–160 м) лягали за 500 м – 7 км УБІК від лінії рейсу — за 40 с – 2 хв до того, як це виправили руками.
// Решта 560 мережевих точок дня — у межах 400 м від рейсу: жодної хибної тривоги. Раніше точку до 6 км убік вважали «на рейсі»
// й тягли позначку вздовж нього. Тепер точна точка (до NETOFF.acc) убік від рейсу на ≥ max(off, k × точність) — «осторонь»:
// уздовж рейсу нею нічого не виправляємо; три такі поспіль (за ≥ 20 с, згодні між собою з урахуванням руху) — фура не на рейсі:
// позначка стає в мережеве місце, рейс прокладається звідти (guide.js), у режимі «питати» — повідомлення з кнопкою.
// Точка знову на рейсі — тривогу знято, позначка сама повертається на рейс.
// (1.1.73) точні точки Wi-Fi (±≤ acc м): переставляють позначку на рейсі від far м розбіжності (і k своїх точностей); після дотику водія
// мовчать manMs; без рейсу — переставляють вільний розрахунок від max(free, freeK × точність)
const NETFIX = { acc: 100, far: 1000, k: 10, manMs: 90000, free: 300, freeK: 4 };
const NETOFF = { acc: 200, off: 500, k: 4, n: 3, span: 20000, keep: 120000, on: 400, onK: 3, again: 60000 };
let netOffRun = [], netOffAt = 0, netOffHold = false;
const netOnRoute = l => !!l && l.off <= Math.max(NETOFF.on, NETOFF.onK * net.acc);
function netOffCheck(now) {
  if (!route || simOn || pos.mode === 'gps' || pos.mode === 'none' && pos.lat == null && !net) { netOffRun = []; return false; }
  const l = route.locate(net, null); if (!l) return false;
  const side = net.acc <= NETOFF.acc && l.off >= Math.max(NETOFF.off, NETOFF.k * net.acc);
  if (!side) {
    if (netOnRoute(l) && net.acc <= NETOFF.acc) {
      netOffRun = [];
      if (netOffHold) {                                                  // точна точка знову на рейсі: тривогу знято, позначка — назад на рейс, у це місце
        netOffHold = false; rejoinHold = 0; rejoinT = 0;
        if (pos.mode === 'dr' && !pos.onRoute) { pos.lat = net.lat; pos.lon = net.lon; pos.reason = 'net'; rejoinRoute(Math.max(NETOFF.on, NETOFF.onK * net.acc)); }
      }
    }
    return false;
  }
  netOffRun = netOffRun.filter(x => now - x.t <= NETOFF.keep);
  // згодні між собою: нова точка не далі від попередніх, ніж фура проїде за цей час (плюс точності) — інакше це різні «викиди», рахуємо знову
  if (netOffRun.some(x => hav(x, net) > 1.25 * VMAX() * (now - x.t) / 1000 + 3 * Math.max(x.acc, net.acc) + 300)) netOffRun = [];
  netOffRun.push({ t: now, lat: net.lat, lon: net.lon, acc: net.acc, off: l.off });
  const proven = netOffRun.length >= NETOFF.n && now - netOffRun[0].t >= NETOFF.span;
  bus.emit('netSide', { off: Math.round(l.off), acc: Math.round(net.acc), n: netOffRun.length, proven });
  if (!proven) return true;
  // позначку — у мережеве місце (вільний розрахунок від нього), на старий рейс не повертаємо, поки точки осторонь
  rejoinHold = Math.max(rejoinHold, now + 90000); netOffHold = true;
  const sig = clamp(Math.max(net.acc, 100), 100, 500), first = pos.onRoute || pos.mode !== 'dr' || now - netOffAt > NETOFF.again;
  pos.unconf = null; waitMv = null; pos.lat = net.lat; pos.lon = net.lon; pos.acc = Math.round(sig);
  if (pos.mode === 'dr') { pos.reason = 'net'; pos.accRef = pos.manRef = pos.drDist; pos.accBase = sig; pos.pending = null; }
  else { pos.mode = 'approx'; enterDR('net'); pos.accBase = sig; }
  kf.on = false; if (trk) { trk.on = false; pos.cp = null; }
  matchRoute(pos, 0); pos.onRoute = false;
  bus.emit('pos', pos);
  if (first) {
    netOffAt = now;
    log('warn', `вишки/Wi-Fi: фура за ${Math.round(l.off)} м від рейсу (${netOffRun.length} точки поспіль, ±${Math.round(net.acc)} м) — позначку ставлю туди`);
    bus.emit('netOff', { off: Math.round(l.off), acc: Math.round(net.acc), n: netOffRun.length });
  }
  return true;
}
// (1.1.73, журнал водія 12.12, Дніпро) Рейсу немає (новий ще не вибрали), GPS підмінено — точні точки Wi-Fi раніше не робили нічого:
// позначка 8 хв стояла біля «Я тут», а фура поїхала на 3,5 км. Дві різні точні точки, згодні між собою з урахуванням руху, далеко від
// позначки — ставимо позначку туди, далі — вільний розрахунок від неї. Не раніше NETFIX.manMs після дотику водія.
let netFreeRun = [];
function netFree(now) {
  if (pos.mode !== 'dr' || !net || net.acc > NETFIX.acc || simOn) { netFreeRun = []; return; }
  netFreeRun = netFreeRun.filter(x => now - x.t <= 120000 && !(x.lat === net.lat && x.lon === net.lon));
  const ok = netFreeRun.some(x => now - x.t >= 4000 && hav(x, net) <= 1.25 * VMAX() * (now - x.t) / 1000 + 2 * Math.max(x.acc, net.acc) + 100);
  netFreeRun.push({ t: now, lat: net.lat, lon: net.lon, acc: net.acc });
  if (!ok || now - manualAt < NETFIX.manMs || pos.lat == null) return;
  const d = hav(pos, net); if (d < Math.max(NETFIX.free, NETFIX.freeK * net.acc)) return;
  log('warn', `без рейсу: позначку переставлено за Wi-Fi/вишками на ${Math.round(d)} м (±${Math.round(net.acc)} м)`);
  const sig = clamp(Math.max(net.acc, 50), 50, 300);
  pos.unconf = null; waitMv = null; pos.lat = net.lat; pos.lon = net.lon; pos.acc = Math.round(sig);
  pos.reason = 'net'; pos.accRef = pos.drDist; pos.accBase = sig; pos.pending = null;
  matchRoute(pos, 0); bus.emit('pos', pos);
  bus.emit('netReloc', { from: null, to: null, acc: Math.round(net.acc), free: Math.round(d) });
}
function netCorrect() {
  if (pos.mode !== 'dr' || !route || !pos.onRoute || pos.rd == null || !kf.on) return;
  // водій щойно сам поставив точку — перші 1,5 км вишкам не перебивати (відлік від його точки, а не від останньої вишки)
  // (1.1.73, журнал водія 12.12, Дніпро) …але не довше NETFIX.manMs: позначка чекала на повороті, розрахунковий шлях не ріс — і точні
  // точки Wi-Fi (±20–60 м, рівно на лінії рейсу) 4 хв не могли її зрушити, поки водій не поставив сам.
  if (pos.reason === 'manual' && pos.drDist - (pos.manRef ?? pos.accRef) < 1500 && Date.now() - manualAt < NETFIX.manMs) return;
  // (1.1.53) точна точка далі від рейсу, ніж її точність дозволяє, — не про місце ВЗДОВЖ рейсу (було: до 6 км убік — «на рейсі»)
  const l = route.locate(net, kf.d); if (!netOnRoute(l)) return;
  // (1.1.53) кожну мережеву точку на рейсі запам'ятовуємо: дві згодні між собою (через ≥ 4 с) — «близнюки», другий ключ для протоколу «Де я?»
  { const now = Date.now();
    netRel = netRel.filter(x => now - x.t <= 120000);
    const near = x => x.t < now - 4000 && Math.abs(x.d - l.d) < Math.max(1500, 2 * Math.max(x.acc, net.acc));
    net.twin = netRel.some(near);
    // (1.1.68) щоб ПЕРЕСТАВИТИ позначку (нижче), «близнюк» має бути іншою точкою: ті самі координати вдруге — не друге незалежне
    // вимірювання (журнал 05.12: дві однакові запам'ятовані точки ставали «згодними» й переставляли позначку на 15 км назад).
    // Для протоколу «Де я?» (net.twin) — як і було: точка вишки, що повертається та сама, там справді ознака «ми тут».
    net.twin2 = netRel.some(x => near(x) && !(x.lat === net.lat && x.lon === net.lon));
    netRel.push({ t: now, d: l.d, acc: net.acc, lat: net.lat, lon: net.lon }); }
  // (1.1.52) місце не підтверджене — перша ж мережева точка на рейсі краща за давню: ставимо туди, звідти — звичайне ведення
  if (pos.unconf) {
    const was = pos.rd;
    log('info', `місце підтверджене вишками/Wi-Fi (±${Math.round(net.acc)} м)`);
    placeOnRoute(l.d, clamp(Math.max(1500, net.acc), 300, 3000), 'net');
    bus.emit('netReloc', { from: Math.round(was), to: Math.round(l.d), acc: Math.round(net.acc), unconf: true });
    return;
  }
  // (1.1.52, журнал власника 01.12) Вишки й Wi-Fi кажуть «ви за 40 км попереду» з точністю 20–120 м, кілька разів поспіль, а позначка
  // стоїть «чекаю» на давно пройденому повороті з похибкою «±15 м»: м'яка поправка (нижче) таке відкидала як випадковий викид.
  // Дві мережеві точки за 2 хв, що збігаються між собою, далеко (понад 5 км і 5 своїх точностей) від позначки — переставляємо
  // позначку туди. Мережеве місце буває хибним на 5–10 км (так було на М-03), тому — лише великий розрив і лише двічі поспіль;
  // і не в перші 5 хв після того, як водій сам поставив позначку (він бачить дорогу).
  { const now = Date.now();
    // (1.1.73, журнал водія 12.12, Дніпро) точні (±≤ NETFIX.acc м — це Wi-Fi, не вишки) згодні точки — поріг не 5 км, а
    // max(NETFIX.far, NETFIX.k × точність): там 59 таких точок лягали рівно на лінію рейсу, а позначка 4 хв відставала на 2,5–4,8 км.
    // Хибні на 5–10 км (М-03) були неточними — для них лишається 5 км і 5 хв після дотику водія.
    const fine = net.acc <= NETFIX.acc;
    const far = Math.abs(l.d - pos.rd) > (fine ? Math.max(NETFIX.far, NETFIX.k * net.acc) : Math.max(5000, 5 * net.acc)) && net.acc <= 2000;
    const twin = far && net.twin2;
    if (twin && now - manualAt > (fine ? NETFIX.manMs : 300000)) {
      const was = pos.rd;
      log('warn', `розрахунок переставлено за вишками/Wi-Fi: ${Math.round((l.d - was) / 100) / 10} км (±${Math.round(net.acc)} м)`);
      placeOnRoute(l.d, clamp(3 * net.acc, 300, 3000), 'net');
      bus.emit('netReloc', { from: Math.round(was), to: Math.round(l.d), acc: Math.round(net.acc) });
      return;
    }
  }
  if (drTracker()) {
    const was = trk.est.d; trk.measure(l.d, net.acc, Date.now() / 1000); kf.d = trk.est.d; kf.measT = Date.now();
    if (Math.abs(trk.est.d - was) > 300) log('info', `розрахунок виправлено за вишками на ${Math.round(trk.est.d - was)} м`);
    pos.rd = trk.est.d; const p = route.at(pos.rd); pos.lat = p.lat; pos.lon = p.lon; pos.hdg = p.brg;
    pos.acc = Math.round(clamp(trk.est.sig, 15, 9999)); pos.accBase = pos.acc; pos.accRef = pos.drDist;
    bus.emit('pos', pos); return;
  }
  const was = kf.d;
  if (kfMeasure(l.d, net.acc)) {
    if (Math.abs(kf.d - was) > 300) log('info', `розрахунок виправлено за вишками на ${Math.round(kf.d - was)} м`);
    pos.rd = kf.d; const p = route.at(pos.rd); pos.lat = p.lat; pos.lon = p.lon; pos.hdg = p.brg;
    pos.acc = Math.round(Math.sqrt(kf.Pdd)); pos.accBase = pos.acc; pos.accRef = pos.drDist;
    bus.emit('pos', pos);
  }
}
// Різкі повороти маршруту (перехрестя, з'їзди, кільця): де гіроскоп має «відчути» поворот.
// Контрольні точки маршруту — повороти від 40°: і різкі (перехрестя, 70 м), і з'їзди (160 м), і плавні дуги (до 320 м).
// По них розрахункова позначка звіряється з гіроскопом: доганяє поворот або чекає, поки машина поверне.
export const TURN_MIN = 40;
const SPANS = [70, 160, 320];
function dirAt(idx, d, back) {                         // напрям дороги на 30 м до (back) чи після точки — без дрібних зламів лінії
  const a = idx.at(clamp(back ? d - 30 : d, 0, idx.total)), b = idx.at(clamp(back ? d : d + 30, 0, idx.total));
  return hav(a, b) > 3 ? bearing(a, b) : a.brg;
}
export function findTurns(idx) {
  const raw = [], step = 15;
  for (let d = 50; d < idx.total - 50; d += step) {
    for (const sp of SPANS) {
      const d0 = d - sp / 2, d1 = d + sp / 2; if (d0 < 0 || d1 > idx.total) continue;
      const ang = ((dirAt(idx, d1, false) - dirAt(idx, d0, true) + 540) % 360) - 180;
      if (Math.abs(ang) >= TURN_MIN) { raw.push({ d, ang, sp }); break; }
    }
  }
  // сусідні точки одного повороту — одна контрольна точка: найкрутіша, посередині повороту
  const out = [];
  for (const t of raw) {
    const last = out[out.length - 1];
    if (last && Math.sign(last.ang) === Math.sign(t.ang) && t.d - last.end <= Math.max(60, t.sp / 2)) {
      last.end = t.d; if (Math.abs(t.ang) > Math.abs(last.ang) + 2 || (Math.abs(t.ang) >= Math.abs(last.ang) - 2 && t.sp < last.sp)) { last.ang = t.ang; last.sp = t.sp; }
      last.d = Math.round((last.start + last.end) / 2);
      continue;
    }
    out.push({ d: t.d, ang: t.ang, sp: t.sp, start: t.d, end: t.d });
  }
  return out.map(t => ({ d: t.d, ang: Math.round(t.ang), sp: t.sp }));
}
// Гіроскоп відчув поворот: знаходимо такий самий поворот маршруту поблизу й ставимо позначку точно на нього.
function onTurn(ang, ago) {
  if (drTracker()) return;                                            // хмара звіряє повороти сама, безперервно
  if (pos.unconf) return;                                             // (1.1.52) місце не підтверджене — один схожий поворот нічого не доводить (протокол «Де я?»)
  if (pos.mode !== 'dr' || !route || !pos.onRoute || pos.rd == null || !turns.length) return;
  const v = curSpeed(), at = pos.rd - v * ago;                        // де ми були посеред повороту
  const w = clamp(300 + 0.25 * (pos.drDist - pos.accRef) + pos.accBase, 400, 3000);
  let best = null;
  for (const t of turns) {
    if (Math.abs(t.d - at) > w || Math.sign(t.ang) !== Math.sign(ang) || Math.abs(Math.abs(t.ang) - Math.abs(ang)) > Math.max(35, 0.6 * Math.abs(t.ang))) continue;
    if (!best || Math.abs(t.d - at) < Math.abs(best.d - at)) best = t;
  }
  if (!best) return;
  log('info', `поворот ${Math.round(ang)}° підтверджено гіроскопом: позначку зсунуто на ${Math.round(best.d + v * ago - pos.rd)} м`);
  pos.rd = clamp(best.d + v * ago, 0, route.total); holdSince = 0; heldTurn = best.d;
  if (kf.on) { kf.d = pos.rd; kf.Pdd = 40 * 40; kf.Pdv = 0; }
  const p = route.at(pos.rd); pos.lat = p.lat; pos.lon = p.lon; pos.hdg = p.brg;
  pos.accRef = pos.drDist; pos.accBase = 40; pos.acc = 40;
  bus.emit('pos', pos); bus.emit('turnMatch', { ang: Math.round(ang), d: Math.round(best.d) });
}
// Гіроскоп: поворот від 28° (було 50° — удвічі чутливіше), і різкий, і плавна дуга до 35 с.
// Поворот рахуємо від спокійного курсу до спокійного курсу: обгін (туди й назад) і кільце «прямо» дають ~0 і не плутають.
export const YAW_MIN = 28;
export function detectTurn(hist, now) {
  const n = hist.length; if (n < 3) return null;
  const y = hist[n - 1].yaw;
  let k = n - 2; while (k > 0 && now - hist[k].t < 1500) k--;                          // замір ~2 с тому (чи попередній, якщо рідше)
  if (Math.abs(y - hist[k].yaw) > 5) return null;                                       // ще повертаємо — чекаємо кінця
  let s = -1, best = 0;
  for (let i = k; i >= 0; i--) {
    const h = hist[i]; if (now - h.t > 40000) break;
    const stable = (i < 1 || Math.abs(hist[i - 1].yaw - h.yaw) < 4) && (i < 2 || Math.abs(hist[i - 2].yaw - h.yaw) < 6);
    const dy = y - h.yaw;
    if (stable && Math.abs(dy) >= YAW_MIN && Math.abs(dy) > Math.abs(best) + 2) { best = dy; s = i; }
  }
  if (s < 0) return null;
  // початок — останній спокійний замір перед поворотом; кінець — перший замір, де курс уже майже остаточний
  let a = s; while (a + 1 < n && Math.abs(hist[a + 1].yaw - hist[s].yaw) < 3) a++;
  let e = a; while (e < n - 1 && Math.abs(y - hist[e].yaw) > 4) e++;
  return { dy: best, ago: (now - (hist[a].t + hist[e].t) / 2) / 1000 };
}
/* ---------- (п. 39, 29.11) модуль у фурі: швидкість із шини і його власний гіроскоп ----------
   • Швидкість: тахограф (TCO1) чи колеса (CCVS1) — obd.js busSpeed. Тахограф може трохи брехати (шини стерлися, інший розмір) — поправку
     вчимо, поки є чесний GPS: відношення пройдених метрів за GPS і за шиною (лише на ходу, від 18 км/год; пам'ять — ~10 хв їзди),
     зберігається в телефоні. Без GPS ця швидкість іде в розрахунок окремим каналом (drpf.js step, busV), «їдемо / стоїмо» — теж із шини
     (вібрація телефона цього не скаже в заторі), а спідометр показує справжню швидкість, а не оцінку.
   • Курс: модуль прикручений до фури, його гіроскоп не «крутять у руках» — поки він живий (пакет IMU не старший за 3 с), розрахунок бере курс
     модуля, а не телефона (без «телефон у руках»: модуль у руки не беруть). Перехід між ними — без стрибка курсу. */
const BUS_K = { MIN: 0.85, MAX: 1.15, MEM_S: 600, NEED_M: 500, MIN_V: 5, MOD_YAW_MS: 3000 };
let busK = 1, busKn = 0, busSg = 0, busSb = 0, busKsaved = 0, busKT = 0, modYawT = 0, ySrc = null, yOff = 0, yLast = null;
try { const b = JSON.parse(localStorage.getItem('reis.busK') || 'null'); if (b && b.k >= BUS_K.MIN && b.k <= BUS_K.MAX) { busK = b.k; busKn = b.n || 0; busSg = busSb = b.m || 0; busSg *= busK; } } catch (_) {}
/** Швидкість фури з шини зараз: { v (м/с, з поправкою), raw (м/с, як каже шина), src, k } або null. */
export function busNow(now = Date.now()) {
  if (S.busUse === false) return null;
  const b = busSpeed(now); if (!b) return null;
  const raw = b.kmh / 3.6; return { v: raw * busK, raw, src: b.src, k: busK };
}
// поки GPS справжній — вчимо поправку шини (сума метрів GPS / сума метрів шини, давні метри поступово забуваються)
function busLearn(now, dt) {
  if (S.busLearn === false || pos.mode !== 'gps' || now - lastFixT > 1500 || now - pos.spoofAt < 120000 || simOn || !(dt > 0) || dt > 3) return;
  const b = busSpeed(now); if (!b || pos.spd < BUS_K.MIN_V || b.kmh / 3.6 < BUS_K.MIN_V) return;
  const f = Math.exp(-dt / BUS_K.MEM_S); busSg = busSg * f + pos.spd * dt; busSb = busSb * f + b.kmh / 3.6 * dt;
  if (busSb >= BUS_K.NEED_M) { busK = clamp(busSg / busSb, BUS_K.MIN, BUS_K.MAX); busKn++; }
  if (now - busKsaved > 30000 && busSb >= BUS_K.NEED_M) { busKsaved = now; try { localStorage.setItem('reis.busK', JSON.stringify({ k: +busK.toFixed(4), n: busKn, m: Math.round(busSb) })); } catch (_) {} }
}
/** Стан для екрана «GPS» і журналу: поправка шини, скільки метрів за нею, чи бере розрахунок курс модуля. */
export const busState = () => ({ k: +busK.toFixed(4), m: Math.round(busSb), now: busNow(), modYaw: Date.now() - modYawT < BUS_K.MOD_YAW_MS });
// той самий накопичений курс, хоч від телефона, хоч від модуля: при переході — без стрибка
function yawFrom(src, raw) { if (src !== ySrc) { yOff = yLast != null ? yLast - raw : 0; ySrc = src; } const y = raw + yOff; yLast = y; return y; }
function onModSens(p) {
  if (!p || !Number.isFinite(+p.yaw) || S.modYaw === false) return;
  modYawT = Date.now(); const y = yawFrom('mod', +p.yaw); yawNow = y; onYaw(y, 'mod');
}
const modYawLive = () => Date.now() - modYawT < BUS_K.MOD_YAW_MS;
// їдемо / стоїмо за шиною: true / false, або null — шини немає
function busMoving(now = Date.now()) { const b = busNow(now); return b ? b.raw > 0.3 : null; }
function onYaw(yaw, src = 'phone') {
  const now = Date.now();
  // (1.1.53) телефон у руках (за нахилом із секундної зведеної оболонки — handNat): цю секунду хмара викидає, простий детектор
  // починає з чистого аркуша. Гіроскоп модуля в роз'ємі руками не крутять.
  const hand = src !== 'mod' && now < handUntil, hint = src === 'mod' ? null : motionHint();
  if (trk) trk.addYaw(now / 1000, yaw, !moving, hand ? { ...(hint || {}), handled: true } : hint);
  if (hand) { yawHist.length = 0; arcLog.length = 0; ylog.length = 0; return; }
  arcStep(now, yaw);
  winPush(ylog, { t: now, yaw });     // (1.1.72) для звірки з GPS
  yawHist.push({ t: now, yaw }); while (yawHist.length && now - yawHist[0].t > 45000) yawHist.shift();
  const n = yawHist.length;
  if (n >= 4 && Math.abs(yaw - yawHist[n - 4].yaw) > 6 && !busNow(now)) { moving = true; stillT = 0; }     // машина крутиться — отже, їде (шина скаже точніше)
  if (!moving || now - lastTurnEv < 4000) return;
  const tr = detectTurn(yawHist, now); if (!tr) return;
  lastTurnEv = now; gyroSeen = now; yawHist = [{ t: now, yaw }];
  onTurn(tr.dy, tr.ago);
}
/* (1.1.53) Відчутий поворот ЦІЛКОМ — для пошуку місця за поворотами (locate.js). detectTurn вище спрацьовує, щойно набігло 28°
   (на плавній дузі траси 50° він каже «28°» — для звірки біля відомої позначки цього досить, для пошуку по всьому рейсу — ні).
   Тут — як у хмарі (drpf.js turnEvent): курс був спокійний → змінився на ARC.min° і більше → знову спокійний ARC.calm секунд;
   кут — від спокою до спокою, середина — мить, коли набігла половина. Подія 'feltTurn': кут, секунди в русі на середині повороту. */
const ARC = { min: 28, calm: 6, rate: 0.45, back: 150 };
let arcLog = [], arcLast = 0;
function arcStep(now, raw) {
  // дрейф гіроскопа (хмара вчить його на стоянках — trk.bias, °/с) знімаємо, інакше «спокою» може не бути зовсім
  const pr = arcLog[arcLog.length - 1], bias = trk && Number.isFinite(trk.bias) ? trk.bias : 0;
  const yaw = pr ? pr.y + (raw - pr.raw) - bias * Math.min(5, (now - pr.t) / 1000) : raw;
  arcLog.push({ t: now, y: yaw, raw, mv: movSec }); while (arcLog.length && now - arcLog[0].t > ARC.back * 1000) arcLog.shift();
  const L = arcLog, n = L.length; if (n < 2 * ARC.calm || !moving) return;
  const at = ms => { let k = n - 1; while (k > 0 && L[k].t > ms) k--; return L[k]; };
  const calmAt = k => { const a = at(L[k].t - ARC.calm * 1000); return L[k].t - a.t >= (ARC.calm - 1.5) * 1000 && Math.abs(L[k].y - a.y) / ((L[k].t - a.t) / 1000) <= ARC.rate; };
  if (!calmAt(n - 1)) return;                                             // ще повертаємо
  let s = -1;
  for (let k = n - 1 - ARC.calm; k >= 1; k--) { if (L[k].t < arcLast) break; if (calmAt(k) && Math.abs(yaw - L[k].y) >= ARC.min) { s = k; break; } }
  if (s < 0) return;
  const dy = yaw - L[s].y; let mid = L[s];
  for (let q = s; q < n; q++) if (Math.abs(L[q].y - L[s].y) >= Math.abs(dy) / 2) { mid = L[q]; break; }
  arcLast = now;
  bus.emit('feltTurn', { dy: Math.round(dy * 10) / 10, ago: Math.round((now - mid.t) / 100) / 10, mv: Math.round(mid.mv * 10) / 10 });
}
/* (1.1.53, завдання власника п. 4) Телефон у руках — за секундною зведеною оболонки №9+ (s.a — середнє прискорення, тобто куди
   дивиться «вниз»; s.w — середня кутова швидкість по осях, рад/с).
   ПОЧАТОК — лише обертання телефона НЕ навколо вертикалі швидше за HAND.rate (рука нахиляє телефон; фура в повороті обертає його
   навколо вертикалі) або «вниз» відхилився аж на HAND.far градусів. Саме відхилення «вниз» на 10–20° початком не вважаємо: гальмування
   2–3 м/с² чи різкий поворот нахиляють уявний «низ» на стільки ж, а телефон при цьому не обертається — інакше в різкому повороті
   програма «бачила б руку» й не зарахувала б поворот.
   ТРИВАЄ — поки «вниз» відхилений від звичного більше ніж на HAND.tilt градусів (телефон тримають інакше, ніж він стояв), і ще
   HAND.hold мс. Нове «звичне» — після HAND.calm спокійних секунд (телефон поставили в тримач інакше).
   У журналі 01.12: тримач 5° → рука 48°, хибний поворот −42°, прапорець смикався 7 разів. */
const HAND = { tilt: 10, far: 28, rate: 0.16, hold: 3000, calm: 5 };
let handUntil = 0, handBase = null, handPrev = null, handCalm = 0, handOn = false, movSec = 0;
function handNat(s, now) {
  const a = Array.isArray(s.a) && s.a.length === 3 ? s.a : null; if (!a) return;
  const m = Math.hypot(a[0], a[1], a[2]); if (!(m > 5 && m < 15)) return;                      // не сила тяжіння (удар, вільне падіння)
  const u = [a[0] / m, a[1] / m, a[2] / m], ang = (p, q) => Math.acos(clamp(p[0] * q[0] + p[1] * q[1] + p[2] * q[2], -1, 1)) * 180 / Math.PI;
  if (!handBase) handBase = u;
  let off = false;
  if (Array.isArray(s.w) && s.w.length === 3) { const wv = s.w[0] * u[0] + s.w[1] * u[1] + s.w[2] * u[2]; off = Math.hypot(s.w[0] - wv * u[0], s.w[1] - wv * u[1], s.w[2] - wv * u[2]) > HAND.rate; }
  const dev = ang(u, handBase), step = handPrev ? ang(u, handPrev) : 0; handPrev = u;
  if (off || dev > HAND.far || (now < handUntil && dev > HAND.tilt)) handUntil = now + HAND.hold;
  // спокій: «вниз» майже не рухається кілька секунд поспіль — це нове звичне положення (і в тримачі, і якщо телефон переклали)
  if (step < 2 && !off) {
    if (++handCalm >= HAND.calm) {
      if (dev > HAND.tilt) { handBase = u; handUntil = Math.min(handUntil, now); }
      else { const b = handBase.map((x, i) => x * 0.8 + u[i] * 0.2), bm = Math.hypot(b[0], b[1], b[2]) || 1; handBase = [b[0] / bm, b[1] / bm, b[2] / bm]; }
    }
  } else handCalm = 0;
  const on = now < handUntil;
  if (on !== handOn) { handOn = on; bus.emit('hand', { on, dev: Math.round(dev) }); }
}
// Поточна швидкість розрахунку: водій сказав → чесна швидкість GPS → Wi-Fi; стоїмо — 0.
function curSpeed() {
  if (manualSpd != null) return manualSpd;
  { const b = busNow(); if (b) return Math.min(b.v, VMAX() * 1.05); }                    // (п. 39) шина знає швидкість точно
  if (!moving) return 0;
  if (kf.on && pos.mode === 'dr') return kf.v;
  if (vCruise > 0.5) return Math.min(vCruise, VMAX());
  return apSpd != null && Date.now() - apSpdT < 60000 ? Math.min(apSpd, VMAX()) : 0;
}
export function setSim(on) {      // імітація і справжній GPS не змішуються: стан починаємо з чистого аркуша
  simOn = on; pos.sim = on; net = null; pos.raw = null; pos.pending = null; pos.reason = '';
  badRun = 0; cand = []; vCruise = 0; varStop = varMove = null; moving = true; pos.spd = 0;
  if (pos.mode === 'dr') { pos.mode = 'gps'; lastFixT = Date.now(); bus.emit('gpsBack', { err: 0, dur: 0, drDist: 0, reason: 'sim' }); }
}

function matchRoute(p, spd) {
  if (!route) { pos.onRoute = false; return null; }
  const loc = route.locate(p, pos.rd);
  if (!loc) { pos.onRoute = false; return null; }
  pos.off = loc.off;
  const tol = clamp((p.acc || 10) * 1.5, 45, 120);
  if (loc.off <= tol) { pos.onRoute = true; pos.rd = loc.d; return loc; }
  pos.onRoute = false; return null;
}

function accept(f) {
  const now = Date.now(); f.rt = now;
  let spd = f.spd;
  if ((spd == null || spd < 0) && pos.raw) {
    // Без швидкості у фіксі рахуємо за часом самого фікса, а не за часом, коли він дійшов: Android віддає фікси пачками,
    // і 25 м за 0,4 с (а насправді за 1 с) давали «183 км/год».
    const dt = f.t > 0 && pos.raw.t > 0 ? (f.t - pos.raw.t) / 1000 : (now - pos.raw.rt) / 1000;
    if (dt > 0.3 && dt < 10) spd = Math.min(hav(pos.raw, f) / dt, SUS_SPD());
  }
  if (spd == null || spd < 0) spd = 0;
  let hdg = pos.hdg || 0;
  if (spd >= 1.5) {
    if (f.brg != null) hdg = f.brg;
    else if (pos.raw && hav(pos.raw, f) > 3) hdg = bearing(pos.raw, f);
  } else if (pos.raw == null && compass != null) hdg = compass;
  if (spd > 3) { yawRef = yawNow; hdgRef = hdg; }
  const sv = Math.min(spd, VMAX());                       // крейсерська — не більша за обмежувач
  vCruise = vCruise > 0.5 ? vCruise * 0.6 + sv * 0.4 : sv;
  vCruiseT = now; saveMotion(now);
  if (inUkraine(f)) hadUA = true;
  pos.raw = f; lastFixT = now; pos.mode = 'gps'; pos.unconf = null;
  netDisprove(f, now);                                    // (1.1.68) застарілі точки вишок, від яких GPS нас уже відвів
  if (!pos.sim) gpsMark(f, now);
  pos.lat = f.lat; pos.lon = f.lon; pos.acc = f.acc == null ? null : Math.round(f.acc); pos.spd = spd; pos.hdg = hdg;
  const loc = matchRoute(f, spd);
  if (loc && loc.off < 35) {              // притискаємо позначку до дороги
    pos.lat = loc.lat; pos.lon = loc.lon;
    if (spd < 1.5) pos.hdg = loc.brg;
  }
  saveGood();
  bus.emit('pos', pos);
}

// Швидкість за вишками й Wi-Fi: пряма через усі точки за 4 хвилини, кожна з вагою за своєю точністю.
// Показуємо, лише коли рух помітно більший за похибку; Wi-Fi у селах дає ±50 м і добру оцінку, голі вишки — рідко.
function netSpeed(p) {
  const last = netHist[netHist.length - 1];
  if (last && (last.t === p.t || (last.lat === p.lat && last.lon === p.lon && p.rt - last.rt < 30000))) return;   // той самий збережений фікс
  if (!(p.acc > 0 && p.acc <= 300)) return;          // голі вишки (±1–3 км) швидкості не дають: лише Wi-Fi-точність
  netHist.push(p); netHist = netHist.filter(x => p.rt - x.rt <= 240000);
  if (netHist.length < 3 || p.rt - netHist[0].rt < 45000) return;
  const kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 111320;
  let W = 0, Wt = 0;
  const rows = netHist.map(x => {
    const s = clamp(x.acc || 1500, 25, 1500) / 1.4, w = 1 / (s * s), t = (x.rt - p.rt) / 1000;
    W += w; Wt += w * t;
    return { w, t, X: (x.lon - p.lon) * kx, Y: (x.lat - p.lat) * ky };
  });
  const tm = Wt / W; let Stt = 0, Stx = 0, Sty = 0;
  for (const r of rows) { const d = r.t - tm; Stt += r.w * d * d; Stx += r.w * d * r.X; Sty += r.w * d * r.Y; }
  if (!(Stt > 0)) return;
  const v = Math.hypot(Stx / Stt, Sty / Stt), sv = Math.sqrt(1 / Stt);
  if (v > VMAX() * 1.15) return;                         // фура так не їде — це стрибок між вишками, а не рух
  if (v > 2.5 * sv && sv < 4) { apSpd = v; apSpdErr = sv; apSpdT = p.rt; }
  else if (v + 2 * sv < 2.5) { apSpd = 0; apSpdErr = sv; apSpdT = p.rt; }
}
// Що показувати на спідометрі: справжня швидкість GPS, оцінка, «стоїть» або «невідомо».
export function speedView() {
  const fresh = apSpd != null && Date.now() - apSpdT < 60000, cap = v => Math.min(v, VMAX()) * 3.6;
  if (pos.mode === 'gps') return { kmh: pos.spd * 3.6, kind: 'gps' };
  if (manualSpd != null) return { kmh: manualSpd * 3.6, kind: manualSpd === 0 ? 'still' : 'manual' };
  { const b = busNow(); if (b) return b.raw < 0.3 ? { kmh: 0, kind: 'still', bus: true } : { kmh: b.v * 3.6, kind: 'bus' }; }   // (п. 39) справжня швидкість із шини фури
  if (!moving) return { kmh: 0, kind: 'still' };
  if (pos.mode === 'dr' && kf.on) return { kmh: cap(kf.v), kind: kf.src === 'plan' && !kfAcc ? 'plan' : 'est', acc: kfAcc };
  if (pos.mode === 'dr' && vCruise > 0.5) return { kmh: cap(pos.spd), kind: 'est' };
  if (fresh && apSpd > 0.5 && apSpd <= VMAX() * 1.15) return { kmh: cap(apSpd), kind: 'approx' };
  // GPS підмінено, а машина їде: тримаємо останню чесну швидкість (навіть із до перезапуску), поки не мине 15 хв
  if (pos.mode === 'approx' && vCruise > 0.5 && Date.now() - vCruiseT < 15 * 60000 && Date.now() - pos.spoofAt < 120000) return { kmh: cap(vCruise), kind: 'est' };
  if (pos.mode === 'approx' && pos.spd > 0.5) return { kmh: cap(pos.spd), kind: 'approx' };
  return { kmh: null, kind: 'none' };
}

// Поки GPS не знайшов супутників: показуємо приблизне місце за вишками й Wi-Fi або останнє відоме.
function approx(f, stale = false) {
  const active = pos.mode === 'none' || pos.mode === 'approx';
  const why = fake(f, Date.now());
  if (why) { if (active) spoofSeen(why, f); return 'rej:' + why; }      // поки GPS живий, про підміну судимо лише за ним самим
  if (!stale && f.prov === 'fused' && f.acc != null && f.acc < 3000) netSpeed({ lat: f.lat, lon: f.lon, acc: f.acc, rt: Date.now(), t: f.t });   // (1.1.68) запам'ятована — не рух
  if (!active) return 'skip';
  if ((f.prov === 'last' || f.prov === 'saved') && pos.mode !== 'none') return 'skip';
  const age = f.age > 0 ? f.age : 0;
  if (age > 7 * 86400) return 'old';
  let acc = Math.round(f.acc || 1500); if (age > 600) acc = Math.max(acc, 1000);
  if (pos.mode === 'approx' && pos.acc != null && acc > pos.acc * 2 && Date.now() - approxT < 60000) return 'worse';   // свіжу кращу точку не міняємо на гіршу
  approxT = Date.now();
  pos.mode = 'approx'; pos.lat = f.lat; pos.lon = f.lon; pos.acc = acc;
  pos.spd = f.spd > 0 ? f.spd : 0;
  if (f.brg != null) pos.hdg = f.brg; else if (compass != null) pos.hdg = compass;
  pos.approxSrc = f.prov; pos.approxAge = age;
  matchRoute(pos, pos.spd);
  bus.emit('pos', pos);
  if (route && !simOn) tryLock();
  return 'approx';
}

function enterDR(reason) {
  if (pos.lat == null || pos.mode === 'dr') return;
  pos.mode = 'dr'; pos.reason = reason; pos.lostSince = Date.now(); kf.on = false; gtrack = [];
  gpsMark(null, Date.now());                                // GPS зник — останню справжню точку записуємо одразу
  pos.drDist = 0; pos.accRef = 0; pos.manRef = 0; pos.accBase = clamp(pos.acc || 15, 15, 60);
  pos.pending = null; cand = []; badRun = 0;
  // Машина їхала й ті секунди, поки ми помічали втрату: надолужимо їх на першому ж кроці.
  carry = reason === 'manual' ? 0 : clamp((Date.now() - lastFixT) / 1000, 0, 15);
  log('warn', 'GPS: розрахунок без сигналу, причина=' + reason);
  bus.emit('gpsLost', { reason });
  bus.emit('pos', pos);
  if (reason !== 'manual') rejoinRoute();                 // (1.1.34) остання точка була збоку від рейсу — одразу на рейс
}

function exitDR(f) {
  const info = { err: Math.round(hav(pos, f)), dur: Math.round((Date.now() - pos.lostSince) / 1000), drDist: Math.round(pos.drDist), reason: pos.reason };
  pos.mode = 'gps'; pos.pending = null; cand = []; gtrack = []; badRun = 0; pos.raw = null; pos.reason = ''; manualSpd = null; holdSince = 0; kf.on = false; pos.cp = null;
  log('info', 'GPS відновлено: похибка розрахунку ' + info.err + ' м за ' + info.dur + ' с');
  clearDr();                                                    // (1.1.50) GPS є — збережений розрахунок більше не потрібен
  accept(f);
  bus.emit('gpsBack', info);
}

function onGps(f) {
  const v = judge(f);
  if (f.sim) return;
  bus.emit('gpsV', v);                                       // (1.1.52) рішення щодо точки — у журнал розробника (прийнято, відкинуто й чому)
  journal.push({ k: 'loc', rt: Date.now(), prov: f.prov, lat: +(+f.lat).toFixed(5), lon: +(+f.lon).toFixed(5), acc: f.acc == null ? null : Math.round(f.acc),
    spd: f.spd == null ? null : Math.round(f.spd * 10) / 10, brg: f.brg == null ? null : Math.round(f.brg), t: f.t, age: f.age, mock: f.mock || undefined,
    sats: f.prov === 'gps' && pos.sats ? `${pos.sats.used}/${pos.sats.vis}` + (pos.sats.cn0 != null ? '@' + Math.round(pos.sats.cn0) : '') : undefined, v, mode: pos.mode });
  trimJournal();
}
function trimJournal() { const lim = Date.now() - J_MS; while (journal.length && (journal[0].rt < lim || journal.length > 6000)) journal.shift(); }
/* (1.1.68, журнал водія 05.12: поганий GPS на трасі, позначка десятки разів відскакувала на 5–15 км НАЗАД і стояла там хвилинами)
   Мережа без даних — Android віддає ЗАПАМ'ЯТОВАНЕ місце: «network» — ті самі координати ще й ще (точка 10–15-хвилинної давнини),
   «fused» — останню точку GPS, лише з дедалі гіршою точністю (422 → 6059 м). Обидві чергувались, тож правило 1.1.53 «ті самі
   координати, що й попередня точка» не спрацьовувало: попередня щоразу була «інша». А дві однакові застарілі точки за 2 хв ставали
   «близнюками» — і позначку переставляло назад, хоч справжній GPS був 10–20 с тому за 15 км уперед (а «Штурман» — правий).
   Тепер не вимірювання (не правлять розрахунок, не стають «другою згодною», не йдуть «Штурману» й у швидкість за вишками):
   • точка, далі від останньої справжньої точки GPS, ніж фура могла доїхати (як правило 1.1.51 для самого GPS) — netFar;
   • ті самі координати, що вже бачили, а справжній GPS ПІСЛЯ того показав нас далеко від них — «спростована» (netDisprove);
   • ті самі координати, що вже бачили, але з гіршою точністю — це «старіє» запам'ятоване: позначку ним не правимо (для протоколу
     «Де я?» лишається, як і було).
   Ті самі координати без GPS-спростування — не відкидаємо: так буває й насправді (місце за однією вишкою — щоразу те саме,
   журнал 03.12: точка вишки поверталась кожні 40 с, і вона була правильна). */
export const NETSTALE = { keep: 1800000, max: 400, worse: 1.1, dis: 1500 };
function netStale(f, now) {
  const k = f.lat + ',' + f.lon, s0 = netSeen.get(k), acc = f.acc || 2000;
  if (!s0 || now - s0.t > NETSTALE.keep) {
    if (netSeen.size >= NETSTALE.max) for (const [kk, v] of netSeen) if (now - v.t > NETSTALE.keep || netSeen.size >= NETSTALE.max) netSeen.delete(kk); else break;
    netSeen.delete(k); netSeen.set(k, { t: now, acc, lat: f.lat, lon: f.lon, dis: false }); return '';
  }
  if (s0.dis) return 'disproved';
  return acc > s0.acc * NETSTALE.worse + 20 ? 'aging' : '';
}
// справжній GPS прийнято: мережеві координати, бачені раніше, від яких ми зараз далі, ніж їхня точність, — уже не про нас
function netDisprove(f, now) {
  if (!netSeen.size || simOn || now - pos.spoofAt < 1800000) return;
  for (const v of netSeen.values()) if (!v.dis && v.t < now - 2000 && hav(v, f) > Math.max(NETSTALE.dis, 3 * v.acc)) v.dis = true;
}
function netFar(f, now) {
  const g = lastGpsMem; if (!g || simOn || now - pos.spoofAt < 1800000) return false;   // у зоні підміни «останній GPS» сам під сумнівом
  const dt = (now - g.t) / 1000; if (!(dt >= 0) || dt > 1800) return false;
  return hav(g, f) > 1.25 * VMAX() * dt + 3 * Math.max(f.acc || 0, 100) + 1000;
}
function judge(f) {
  if (simOn && !f.sim) return 'sim-skip';
  const now = Date.now();
  // (1.1.50) Злите місце Android (fused) з точністю до 25 м — це вже супутники: після ввімкнення геоданих воно приходить за секунди,
  // а «чистий» GPS ще шукає супутники (холодний старт — до кількох хвилин). Раніше fused без GPS ішло лише в «приблизно», і після
  // ввімкнення GPS програма довго лишалась «без GPS». Тепер точне fused — як GPS, але лише поки сам GPS мовчить (обидва разом не смикаємо).
  if (f.prov === 'gps') gpsProvT = now;
  const fusedGood = f.prov === 'fused' && f.acc != null && f.acc <= 25 && now - gpsProvT > 3000;
  if (!fusedGood && (f.prov === 'network' || f.prov === 'fused' || f.prov === 'last' || f.prov === 'saved')) {
    // мережеве місце: і «network», і «fused» без супутників (точність гірша за 150 м) — це вишки й Wi-Fi
    if ((f.prov === 'network' || (f.prov === 'fused' && (f.acc || 0) >= 150)) && inUkraine(f)) {
      // (1.1.53, журнал власника 01.12) Android буває віддає ТУ САМУ точку ще й ще з новим часом: зв'язку немає — у хід іде
      // запам'ятована. О 12:07–12:12 чотири хвилини поспіль були одні координати, а фура їхала (датчики — як на трасі), і позначку
      // це тримало на місці: відстала на 10 км. Ті самі координати В РУСІ — не нове вимірювання: вдруге не враховуємо зовсім
      // (ні поправка, ні «друга згодна точка», ні швидкість за вишками; і «свіжою» така точка не стає). На стоянці — як і було.
      const same = !!net && net.lat === f.lat && net.lon === f.lon;
      if (same && moving) return approx(f, true);
      // (1.1.68) недосяжна від останньої справжньої точки GPS чи вже спростована нею — не про нас зовсім (див. вище, netFar / netDisprove)
      const st = netStale(f, now), gone = st === 'disproved' ? st : netFar(f, now) ? 'far' : '';
      if (gone) { bus.emit('netStale', { why: gone, acc: Math.round(f.acc || 0), prov: f.prov }); return approx(f, true); }
      // запам'ятоване, що «старіє» (ті самі координати, гірша точність), — позначку ним не правимо й «Штурману» не даємо;
      // для протоколу «Де я?» (ключ «вишки») лишається, як і було
      const aging = st === 'aging';
      const fresh = !net || net.t !== f.t || !same;
      net = { lat: f.lat, lon: f.lon, acc: f.acc || 2000, rt: now, t: f.t };
      if (aging) { bus.emit('netStale', { why: 'aging', acc: Math.round(f.acc || 0), prov: f.prov }); return approx(f, true); }
      netSpeed(net);
      if (fresh) bus.emit('netFix', { lat: net.lat, lon: net.lon, acc: net.acc });        // (1.1.54) «Штурману»: кожна нова точка вишок і Wi-Fi
      if (fresh && !netOffCheck(now)) { if (route) netCorrect(); else netFree(now); }
    }
    return approx(f);
  }
  let bad = '';
  if (f.acc != null && f.acc > 120) bad = 'weak';
  const why = fake(f, now);
  if (why) { bad = why; spoofSeen(why, f); }
  else if (S.spoof && !f.sim && f.spd != null && f.spd > SUS_SPD()) {         // фура з обмежувачем так не їде — «затягування» підміною
    bad = 'speed'; if (badRun >= 1 || pos.mode !== 'gps') spoofSeen('speed', f);   // один випадковий сплеск — ще не тривога
  }
  else if (S.spoof && pos.raw && pos.mode === 'gps') {
    const dt = (now - pos.raw.rt) / 1000, d = hav(pos.raw, f);
    if (!f.sim && d > 200 && d / Math.max(dt, 0.5) > MAX_SPD) { bad = 'jump'; spoofSeen('jump', f); }   // стрибок, якого фура не зробить
  }

  if (pos.mode === 'dr') {
    // (1.1.50) неточна точка (перші секунди після ввімкнення GPS) — не рахуємо, але й не скидаємо вже набрані точні: раніше кожна
    // така точка обнуляла лічильник, і повернення на GPS відкладалось, доки не прийдуть 4 точні поспіль
    if (bad === 'weak') return 'dr:weak';
    if (bad) { cand = []; gtrack = []; return 'dr:rej:' + bad; }
    f.rt = now;
    const last = cand[cand.length - 1];
    // (1.1.68) «стрибок, якого фура не зробить» — з поправкою на точність обох точок: при слабкому GPS (±48 м) сусідні точки за 1 с
    // бувають за 60–70 м, і раніше це щоразу скидало лічильник (журнал 05.12: повернення на GPS відкладалось на хвилину й довше)
    if (last && !f.sim && hav(last, f) > 55 * Math.max((now - last.rt) / 1000, 0.5) + (last.acc || 0) + (f.acc || 0)) { cand = []; gtrack = []; }
    cand.push(f); if (cand.length > 6) cand.shift();
    if (f.acc != null && f.acc <= SENSE.ACC) winPush(gtrack, { t: now, lat: f.lat, lon: f.lon, spd: f.spd });
    if (cand.length < 4) return 'dr:cand' + cand.length;
    const tol = Math.max(400, 0.25 * pos.drDist + 150), dEst = hav(pos, f);
    const netOk = net && now - net.rt < 90000 && net.acc < 3000 && hav(net, f) < Math.max(3000, 3 * net.acc);
    // (1.1.50) точка на нашому рейсі — справжній сигнал, навіть якщо сама позначка зараз осторонь лінії (раніше вимагали ще й її)
    const onRoute = route && (() => { const l = route.locate(f, pos.rd); return l && l.off < 60; })();
    // (1.1.50) «глушіння» за рівнем сигналу (AGC/C/N0) порівнюється з еталоном, який вчиться лише поки GPS справжній. Після довгої
    // їзди без GPS еталон застарілий (інше місце, телефон переставили) — і «глушіння» могло триматись вічно, хоч точки вже добрі.
    // Тож: точки точні (до 25 м), рівні й лежать на рейсі вже 15 с, підміни 10 хв не бачили — повертаємось. Ознака «підміна» — ні.
    const jamV = (gq.verdict === 'jam' || gq.verdict === 'spoof') && now - gq.t < 10000;
    const precise = cand.every(c => c.acc != null && c.acc <= 25);
    if (!(jamV && gq.verdict === 'jam' && onRoute && precise)) jamGoodT = 0; else if (!jamGoodT) jamGoodT = now;
    const jam = jamV && !(jamGoodT && now - jamGoodT >= 15000 && now - pos.spoofAt > 600000);
    // (1.1.51) …але в зоні підміни (бачили за останні 30 хв) — лише недалеко від розрахунку вздовж рейсу (tol, 3 похибки розрахунку,
    // не менш як 3 км) або коли вишки підтверджують. Інакше — «Прийняти GPS»: вирішує водій (підміна теж кладе точку на наш рейс)
    const sus = S.spoof && now - pos.spoofAt < 1800000;
    const far = onRoute && pos.rd != null && (() => { const l = route.locate(f, pos.rd); return l && Math.abs(l.d - pos.rd) > Math.max(tol, 3 * (pos.acc || 0), 3000); })();
    if (onRoute && !jam && !(sus && far && !netOk)) { exitDR(f); return 'back-route'; }   // GPS знову кладе нас на наш маршрут — це справжній сигнал
    // у ручному режимі GPS повертає лише водій — але тільки в зоні підміни (останні 10 хв). (1.1.50) Раніше будь-який дотик
    // («На рейс», «Де ви?», «Я тут», ±100) назавжди вимикав автоматичне повернення на GPS, і програма «зависала» без GPS.
    const manualHold = pos.reason === 'manual' && now - pos.spoofAt < 600000;
    // (1.1.68, журнал 05.12) Водій сам поставив «Я тут» (до 10 хв тому), а точні точки GPS лежать там, куди фура від тієї точки
    // могла доїхати, — це два ключі (людина й супутники): повертаємось. Раніше GPS за 1,4 км від розрахунку чекав «Прийняти GPS»,
    // бо розрахунок без GPS недооцінив швидкість (40 км/год замість 65) і позначка відстала. У зоні підміни — як і було (sus).
    const manOk = !sus && !!manPt && now - manPt.t < 600000 && cand.every(c => c.acc != null && c.acc <= 60) &&
      hav(manPt, f) <= 1.25 * VMAX() * (now - manPt.t) / 1000 + 300 + (f.acc || 0);
    if ((dEst <= tol || netOk || manOk || !S.spoof) && !jam && !manualHold) { exitDR(f); return manOk && dEst > tol && !netOk ? 'back-man' : 'back'; }
    // (1.1.72) датчики телефона згодні з GPS (поворот чи «стоїть / їде») — GPS справжній, хоч би де стояла позначка (див. SENSE)
    if (!manualHold && !(gq.verdict === 'spoof' && now - gq.t < 10000)) {
      const sk = senseKeys(now);
      if (sk.bad === 0 && (sus ? sk.turns >= 2 : (sk.turns >= 1 || sk.motion))) { bus.emit('gpsSense', { ...sk, d: Math.round(dEst), sus }); exitDR(f); return 'back-sens'; }
    }
    if (!pos.pending || Math.abs(pos.pending.d - dEst) > 200) { pos.pending = { lat: f.lat, lon: f.lon, d: Math.round(dEst) }; bus.emit('pos', pos); }
    return 'dr:pending';
  }

  if (bad) {
    if ((pos.mode === 'none' || pos.mode === 'approx') && bad === 'weak') { accept(f); return 'ok-weak'; }   // неточний GPS кращий за вишки
    if (pos.mode !== 'gps') return 'rej:' + bad;                      // ще немає справжньої позиції — підробку просто ігноруємо
    badRun++;
    if (badRun >= (bad === 'weak' ? 4 : 2)) enterDR(bad === 'weak' ? 'weak' : 'spoof');
    return 'rej:' + bad;
  }
  badRun = 0;
  accept(f);
  return 'ok';
}

// «Я тут»: водій сам ставить точку на карті (GPS підмінено, а вишки мовчать). Далі — розрахунок і кнопки ±100.
export function setManual(p) {
  manualAt = Date.now(); manPt = { lat: +p.lat, lon: +p.lon, t: manualAt };
  bus.emit('drAct', { k: 'here', lat: +(+p.lat).toFixed(5), lon: +(+p.lon).toFixed(5) });
  humanVsGps(p);
  if (route) { const l = route.locate(p, pos.rd); if (l && l.off < 300) { placeOnRoute(l.d, 50, 'manual'); saveGood(); return; } }
  const was = pos.mode;
  pos.lat = p.lat; pos.lon = p.lon; pos.acc = 50; pos.spd = 0;
  if (was === 'dr') { pos.reason = 'manual'; pos.accRef = pos.manRef = pos.drDist; pos.accBase = 50; pos.pending = null; }
  else { pos.mode = 'approx'; enterDR('manual'); pos.accBase = 50; }
  matchRoute(pos, 0);
  saveGood();
  bus.emit('pos', pos);
  // (1.1.37) рейс іде, а водій поставив себе осторонь від нього — він їде іншою дорогою: рейс перебудується від цього місця (guide.js)
  if (route && !pos.onRoute) bus.emit('manualOff', { off: Math.round(pos.off || 0) });
}

export function acceptPending() {
  bus.emit('drAct', { k: 'accept' });
  const f = cand[cand.length - 1];
  if (pos.mode === 'dr' && f) exitDR(f);
}

// Ручна поправка: водій бачить орієнтир і зсуває розрахункову точку вперед або назад.
export function nudge(d) {
  if (pos.lat == null) return;
  bus.emit('drAct', { k: 'nudge', d });
  if (pos.mode !== 'dr') enterDR('manual');
  if (route && pos.onRoute && pos.rd != null) {
    pos.rd = clamp(pos.rd + d, 0, route.total);
    const a = route.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
    if (!kf.on) kfInit(pos.rd, 30); else { kf.d = pos.rd; kf.Pdd = 30 * 30; kf.Pdv = 0; kf.out = []; }
    if (drTracker()) trk.shift(pos.rd - trk.est.d, 30);
  } else {
    const p = destPoint(pos, d >= 0 ? pos.hdg : (pos.hdg + 180) % 360, Math.abs(d));
    pos.lat = p.lat; pos.lon = p.lon;
  }
  pos.accRef = pos.manRef = pos.drDist; pos.accBase = 30; pos.acc = 30;
  bus.emit('pos', pos);
}

function tick() {
  const now = Date.now(), dt = clamp((now - lastTick) / 1000, 0, 300); lastTick = now;
  busLearn(now, dt);                                                // (п. 39) поправка швидкості шини — поки GPS справжній
  if (moving && dt < 5) movSec += dt;                               // (1.1.53) секунди в русі — відстань між відчутими поворотами (locate.js)
  { const bm = busMoving(now); if (bm != null) { moving = bm; if (!bm) stillT = 6; } }
  if (pos.mode === 'gps' && now - lastFixT > 5000) enterDR('timeout');
  if (pos.mode === 'approx' && route && !simOn) tryLock();
  if (pos.mode !== 'dr') { kf.on = false; return; }          // фільтр живе лише під час розрахунку; наступний старт — з поточного місця
  saveDr(false);                                             // (1.1.50) переживе перезапуск програми
  if (manualSpd === 0 && now - manualSpdT > 5 * 60000) { manualSpd = null; if (kf.on) { kf.src = 'plan'; kf.Pvv = 36; } }   // «стою» саме минає за 5 хв, як у BlindDriver
  if (route && pos.onRoute && pos.rd != null && !kf.on) kfInit(pos.rd, Math.max(pos.acc || 50, 50));
  if (kf.on && route && pos.onRoute && pos.rd != null && drTracker()) {
    const T = dt + carry; carry = 0;
    const before = trk.est.d;
    const av = accUse(), bv = busNow(now);
    trk.step(now / 1000, Math.max(T, 0.2), { moving, manualV: manualSpd, proven: now - gyroSeen < 40 * 60000, accV: av, busV: bv ? { v: bv.v } : null });
    kfAcc = !!(av && av.sig < 2) && !bv;
    const e = trk.est;
    kf.d = e.d; kf.v = manualSpd != null ? manualSpd : (moving ? e.v : 0);
    if (trk.o.gate) gateEvents(now); else calibrationCheck(now, before, e);
    const step = Math.max(0, e.d - pos.rd);
    pos.rd = e.d; const a = route.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
    // (1.1.52) позначка «чекає» на повороті, а фура їде (час у русі росте): найпевніше, вона вже за поворотом, і невідомо, наскільки.
    // Хмара ж стискається об поворот (журнал 01.12: ±1164 → ±15 м за 6 хв «чекаю», а позначка відстала на 33 км). Показуємо чесно:
    // похибка — не менше за половину шляху, який фура проїхала б за цей час у русі.
    const gw = trk.g && trk.g.state === 'wait';
    if (gw) { if (!waitMv) waitMv = { mv: trk.movT || 0 }; } else waitMv = null;
    const waitGrow = waitMv ? 0.5 * Math.max(vCruise, 8) * Math.max(0, (trk.movT || 0) - waitMv.mv) : 0;
    pos.drDist += step; pos.spd = kf.v; pos.acc = Math.round(clamp(Math.max(e.sig, waitGrow), 15, 99999));
    bus.emit('pos', pos);
    return;
  }
  if (kf.on && route && pos.onRoute && pos.rd != null) {
    // швидкість: водій > «стоїмо» (акселерометр) > фільтр; без жодних даних швидкість повільно тягнеться до планової
    const T = dt + carry; carry = 0;
    if (manualSpd != null) { kf.v = manualSpd; kf.Pvv = 1; }
    else if (!moving) { kf.v = 0; kf.Pvv = Math.min(kf.Pvv, 4); }
    else {
      // до планової — повільно: за 2 хв, якщо вишок давно не було, і за 15 хв, якщо вони щойно казали своє
      const vp = planSpeed(kf.d), k = Math.min(1, T / (now - (kf.measT || 0) > 300000 ? 120 : 900));
      if (kf.v < 1 && kf.src !== 'plan') kf.v = vp * 0.5;          // рушили після зупинки
      kf.v = clamp(kf.v + (vp - kf.v) * k, 0, VMAX());
      kf.Pvv = Math.min(kf.Pvv + 0.02 * T, 64);
    }
    const prev = kf.d;
    kf.d = Math.min(route.total, kf.d + kf.v * T);
    kf.Pdd += 2 * kf.Pdv * T + kf.Pvv * T * T + 4 * T; kf.Pdv += kf.Pvv * T;
    kf.Pdd = Math.min(kf.Pdd, 8000 * 8000);
    // Різкий поворот попереду: якщо гіроскоп працює — чекаємо, поки він відчує поворот, але не довше 8 с
    // і кожен поворот лише раз (раніше позначка стояла до 45 с і знову, якщо швидкість мала — «зависла на повороті»).
    const tn = yawNow != null && turns.find(t => t.d > prev - 1 && t.d <= kf.d + 1 && t.d !== heldTurn);
    if (tn && now - lastTurnEv > 20000) {
      if (!holdSince) holdSince = now;
      if (now - holdSince < 8000) kf.d = Math.max(prev, tn.d - 15);
      else { holdSince = 0; heldTurn = tn.d; }
    } else if (!tn) holdSince = 0;
    const step = kf.d - prev;
    pos.rd = kf.d;
    const a = route.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
    pos.drDist += Math.max(0, step); pos.spd = kf.v;
    pos.acc = Math.round(Math.sqrt(kf.Pdd));
    bus.emit('pos', pos);
    return;
  }
  // (1.1.34) вільний розрахунок під час рейсу: щоп'ять секунд пробуємо повернутись на рейс (у межах похибки розрахунку)
  if (route && !pos.onRoute && !simOn && now - rejoinT > 5000) { rejoinT = now; if (rejoinRoute(clamp(pos.acc || 150, 150, REJOIN_MAX))) return; }
  const v = curSpeed(), step = v * (dt + carry); carry = 0;
  if (step > 0) {
    const h = (yawNow != null && yawRef != null && hdgRef != null) ? ((hdgRef + yawNow - yawRef) % 360 + 360) % 360 : (compass != null ? compass : pos.hdg);
    const p = destPoint(pos, h, step); pos.lat = p.lat; pos.lon = p.lon; pos.hdg = h;
  }
  pos.drDist += step; pos.spd = v;
  pos.acc = Math.round(pos.accBase + 0.08 * (pos.drDist - pos.accRef));
  bus.emit('pos', pos);
}

// Замок на повороті: що сталося на контрольних точках за цей крок — на екран і в журнал
const CP_ASK = { next: 'телефон відчув поворот, схожий на наступний', turn: 'телефон відчув поворот, якого тут на рейсі немає', net: 'вишки кажуть, що фура вже далі' };
const CP_BY = { gyro: 'телефон відчув поворот', button: 'водій натиснув «Поворот»', skip: 'відчули вже наступний поворот', auto: 'без гіроскопа, за швидкістю', net: 'за вишками', pair: 'два відчуті повороти поспіль збіглися з рейсом (бік, кут, відстань)' };
function cpView() {
  const G = trk && trk.on && trk.o.gate ? trk.g : null, c = G && G.cp;
  return c ? { state: G.state, since: Math.round(G.since * 1000), dist: Math.round(Math.max(0, c.d0 - trk.est.d)), d: c.d, ang: c.ang, cls: c.cls, sgn: c.sgn, prog: G.prog, handled: !!G.handled, alive: !!G.alive, ask: G.ask || null } : null;
}
function gateEvents(now) {
  for (const ev of trk.takeEvents()) {
    const nx = trk.cps[trk.cpi] || null;
    if (ev.type === 'ask') {
      // (1.1.39) схоже, поворот уже позаду, але підтвердження немає — позначку не чіпаємо, просимо водія (кнопка «Поворот» блимає)
      log('info', `контрольний поворот ${ev.cp.ang}° не підтверджено: ${CP_ASK[ev.why] || ev.why}${ev.ang ? ' (' + ev.ang + '°)' : ''} — позначка чекає, прошу водія підтвердити`);
      bus.emit('cpAsk', ev); continue;
    }
    log('info', `контрольний поворот ${ev.cp.ang}° (${ev.cp.cls === 'red' ? 'різкий' : 'дуга'}) пройдено: ${CP_BY[ev.by] || ev.by}` + (ev.jump ? `, позначку підтягнуто на ${ev.jump} м` : '') + (ev.waited ? `, чекала ${ev.waited} с` : '') + (ev.tempo != null ? `, темп ×${ev.tempo.toFixed(2)}` : '') + (ev.hand ? ' — поворот різкий (відкинутий як «телефон у руках»), зараховано, коли телефон заспокоївся в тому ж нахилі' : ''));
    if (ev.by === 'gyro') gyroSeen = now;
    bus.emit('cpPass', { ...ev, next: nx ? { d: nx.d, cls: nx.cls, ang: nx.ang, sgn: nx.sgn, dist: Math.round(Math.max(0, nx.d0 - trk.est.d)) } : null, sig: Math.round(trk.est.sig) });
  }
  pos.cp = cpView();
}
// Кнопка «Поворот»: водій каже, що він на наступному контрольному повороті (телефон його не відчув або позначка відстала)
export function passTurn() {
  if (!drTracker() || !route || !trk.o.gate) return null;
  bus.emit('drAct', { k: 'turn' });
  const c = trk.passNext(Date.now() / 1000); if (!c) return null;
  syncFromTracker(); gateEvents(Date.now()); bus.emit('pos', pos);
  return c;
}
// (1.1.34) Дотик до контрольного повороту на карті без GPS: позначка переходить на нього (d — місце повороту на рейсі)
export function jumpToCp(d) {
  if (pos.mode !== 'dr' || !route || !pos.onRoute) return null;
  bus.emit('drAct', { k: 'cp', d });
  if (drTracker() && trk.o.gate) {
    const i = trk.cps.findIndex(c => Math.abs(c.d - d) < 1); if (i < 0) return null;
    const r = trk.jumpTo(i, Date.now() / 1000); if (!r) return null;
    syncFromTracker(); gateEvents(Date.now());
    log('info', `водій торкнувся контрольного повороту ${r.cp.ang}° на карті — позначку поставлено ${r.after ? 'за ним (телефон уже відчув поворот)' : 'перед ним (чекаємо повороту)'}`);
    bus.emit('pos', pos); return r;
  }
  placeOnRoute(d, 60, 'manual'); return { cp: { d, ang: 0, cls: 'yellow' }, after: false };
}
// (1.1.56, власник: «потрібна кнопка не лише на наступну поворотну точку, а й на попередні; зараз доводиться відмотувати ↓100»)
// Без GPS позначка буває попереду фури (фура стала, їде повільніше за план). Позначка не проскакує контрольний поворот без
// підтвердження, тож фура — десь між останнім пройденим поворотом і позначкою. Кнопка «Назад до повороту» ставить позначку
// одразу за попереднім контрольним поворотом — так само, як ↓100, лише одним дотиком і туди, де фура напевно була.
// Ще дотик протягом BACK.chain — ще на один поворот назад. Скасувати — дотиком до сповіщення (повертає, де була).
export const BACK = { after: 8, min: 40, chain: 20000, undo: 30000 };
let backLast = null;
/** Контрольний поворот, за який стане позначка після дотику «Назад до повороту», і на скільки назад; null — нікуди. */
export function prevCp(now = Date.now()) {
  if (pos.mode !== 'dr' || !route || !pos.onRoute || pos.rd == null) return null;
  const cps = routeCps(), lim = backLast && now - backLast.t < BACK.chain ? backLast.d : Infinity;
  for (let i = cps.length - 1; i >= 0; i--) {
    const c = cps[i], to = c.d1 + BACK.after;
    if (to < pos.rd - BACK.min && c.d < lim) return { cp: c, to, back: pos.rd - to };
  }
  return null;
}
export function backToCp() {
  const r = prevCp(); if (!r) return null;
  const now = Date.now(), from = pos.rd;
  bus.emit('drAct', { k: 'back', d: Math.round(r.cp.d), from: Math.round(from) });
  pos.rd = clamp(r.to, 0, route.total);
  const a = route.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
  if (!kf.on) kfInit(pos.rd, 15); else { kf.d = pos.rd; kf.Pdd = 15 * 15; kf.Pdv = 0; kf.out = []; }
  if (drTracker()) { trk.shift(pos.rd - trk.est.d, 12); pos.cp = cpView(); }
  pos.accRef = pos.manRef = pos.drDist; pos.accBase = 15; pos.acc = 15;
  backLast = { t: now, d: r.cp.d, to: pos.rd, from: backLast && now - backLast.t < BACK.chain ? backLast.from : from };
  log('info', `водій: «Назад до повороту» — позначку з ${Math.round(from)} м рейсу поставлено одразу за контрольним поворотом ${r.cp.ang}° (${Math.round(pos.rd)} м), на ${Math.round(from - pos.rd)} м назад`);
  bus.emit('pos', pos);
  return { cp: r.cp, back: Math.round(from - pos.rd) };
}
/** Скасувати «Назад до повороту»: позначка — туди, де була перед першим дотиком (з поправкою на те, скільки відтоді проїхали). */
export function undoBack() {
  const b = backLast; if (!b || Date.now() - b.t > BACK.undo || pos.mode !== 'dr' || !route || pos.rd == null) return false;
  backLast = null;
  nudge(b.from - b.to);                                              // відтоді фура проїхала стільки ж — зсув той самий
  return true;
}
export function undoTurn() {
  if (!drTracker() || !trk.undoPass(Date.now() / 1000)) return false;
  syncFromTracker(); pos.cp = cpView(); bus.emit('pos', pos);
  return true;
}
function syncFromTracker() {
  const e = trk.est; kf.d = e.d; pos.rd = e.d; const a = route.at(pos.rd); pos.lat = a.lat; pos.lon = a.lon; pos.hdg = a.brg;
  pos.acc = Math.round(clamp(e.sig, 15, 9999)); pos.accBase = pos.acc; pos.accRef = pos.manRef = pos.drDist;
}
// Звірка відбулась: хмара була розмита (>120 м) і зібралась (<70 м) біля контрольного повороту — кажемо водієві
function calibrationCheck(now, before, e) {
  if (!trkCal) trkCal = { sig: e.sig, t: now, peak: e.sig };
  trkCal.peak = Math.max(trkCal.peak || 0, e.sig);
  if (trkCal.peak > 120 && e.sig < 70) {
    const cp = trk.cps.find(c => e.d >= c.d0 - 60 && e.d <= c.d1 + 500);
    if (cp) {
      const nx = trk.nextCp(e.d, 200);
      log('info', `звірка на повороті ${cp.ang}° (${cp.cls === 'red' ? 'різкий' : 'дуга'}): похибка була ±${Math.round(trkCal.peak)} м, тепер ±${Math.round(e.sig)} м`);
      bus.emit('turnMatch', { ang: cp.ang, cls: cp.cls, d: cp.d, was: Math.round(trkCal.peak), now: Math.round(e.sig), next: nx ? { d: nx.d, cls: nx.cls, ang: nx.ang } : null });
    }
    trkCal = { sig: e.sig, t: now, peak: e.sig };
  }
}
// Калібрування телефона (calib.js): кут повороту від служби множимо на поправку цього телефона. Кут накопичений, тому
// поправку застосовуємо до приростів — зміна калібрування посеред поїздки не дає «стрибка» (і хибного повороту).
let calK = 1, calRaw0 = null, calBase = 0;
export function calYaw(raw) {
  const k = gyroK();
  if (calRaw0 == null) { calRaw0 = raw; calBase = raw; calK = k; }
  else if (k !== calK) { calBase += (raw - calRaw0) * calK; calRaw0 = raw; calK = k; }
  return calBase + (raw - calRaw0) * calK;
}
/* ---------- (1.1.37) швидкість з акселерометра після зупинки (accel.js) ----------
   Служба навігації (оболонка №9) щосекунди дає середнє прискорення a й кутову швидкість w в осях телефона. Поки GPS справжній —
   оцінка рахується «в тіні» й звіряється з GPS (самоперевірка), вісь руху вчиться з розгонів. Без GPS оцінку бере розрахунок —
   якщо вона на цьому телефоні зійшлась із GPS. S.accUse: 'off' — не брати ніколи, 'on' — брати без перевірки (стенд), інакше — сама. */
let acc = null, accOut = null, accT = 0;
const ACC_HAND_PEAK = 1.2;                       // рад/с: фура так не крутиться й не гойдається — телефон узяли в руку
// посекундний запис датчиків за останні 2 години — у журнал GPS, для розбору справжнього рейсу. Рядок: час (с), швидкість GPS (−1 — немає),
// вібрація, прискорення x y z, кутова швидкість x y z, тиск, швидкість з акселерометра, її похибка, «без GPS» (0/1), пік оберту, тривалість пакета
const sensLog = [];
function accel() {
  if (!acc) { let cal = null; try { cal = JSON.parse(localStorage.getItem('reis.acc') || 'null'); } catch (_) {} acc = new AccelSpeed({}, cal); }
  return acc;
}
function accStep(s, quiet) {
  const now = Date.now();
  if (!Array.isArray(s.a) || !Array.isArray(s.w)) {
    // секунда без датчиків (служба не встигла, датчик віддав пачкою) — не біда; довше — відлік від зупинки втрачено
    if (acc && now - accT > 3500) { acc.step(null); accOut = null; }
    return;
  }
  const A = accel(), gpsOk = pos.mode === 'gps' && now - lastFixT < 2500 && now - pos.spoofAt > 120000 && !simOn;
  const hint = motionHint(), dt = s.dt > 0.3 && s.dt < 3.5 ? +s.dt : 1;      // скільки секунд гіроскопа в цьому пакеті (оболонка рахує за мітками датчика)
  // «у руках»: датчик нахилу (sensors.js), калібрування гіроскопа або різкий оберт телефона (згладжений пік кутової швидкості від оболонки)
  accOut = A.step({ a: s.a, w: s.w, quiet }, gpsOk ? { v: pos.spd } : null, !!(hint && hint.handled) || calBusy() || s.wp > ACC_HAND_PEAK, dt);
  accT = now;
  if (A.changed) { try { localStorage.setItem('reis.acc', JSON.stringify(A.cal)); } catch (_) {} }
  const r = x => Math.round(x * 1000) / 1000;
  sensLog.push([Math.round(now / 1000), gpsOk ? Math.round(pos.spd * 10) / 10 : -1, s.var == null ? -1 : +(+s.var).toFixed(5), ...s.a.map(r), ...s.w.map(x => Math.round(x * 1e5) / 1e5),
    s.press == null ? -1 : Math.round(s.press * 100) / 100, accOut ? Math.round(accOut.v * 10) / 10 : -1, accOut ? Math.round(accOut.sig * 10) / 10 : -1, pos.mode === 'dr' ? 1 : 0,
    s.wp == null ? -1 : +(+s.wp).toFixed(2), +dt.toFixed(2)]);
  if (sensLog.length > 7200) sensLog.splice(0, sensLog.length - 7200);
}
/** Стенд: забути оцінювач (наступний крок візьме збережене калібрування заново). */
export function accelReset() { acc = null; accOut = null; sensLog.length = 0; }
/** Оцінка для розрахунку без GPS: { v, sig } або null (немає даних, вимкнено, чи на цьому телефоні вона ще не зійшлась із GPS). */
function accUse() {
  const mode = S.accUse || 'auto';
  if (mode === 'off' || !acc || !accOut || Date.now() - accT > 2500) return null;
  return mode === 'on' || acc.proven() ? accOut : null;
}
/** Стан для екрана «GPS» і журналу: скільки рушань звірено з GPS, чи сходиться, чи береться в розрахунок. */
export const accelState = () => acc ? { ...acc.stats(), use: !!accUse(), mode: S.accUse || 'auto', v: accOut ? +accOut.v.toFixed(1) : null, sig: accOut ? +accOut.sig.toFixed(1) : null, age: accOut ? Math.round(accOut.age) : null, fresh: Date.now() - accT < 2500 } : null;
// (1.1.54) «Штурману» — щосекунди: на скільки повернула фура (той самий курс, яким користується ведення: гіроскоп телефона
// з калібруванням або курс модуля), чи їдемо, чи телефон у руках, рівень вібрації
let ysPrev = null, ysT = 0;
function yawStepEmit(s) {
  const now = Date.now(), dt = ysT ? (now - ysT) / 1000 : 1, y = yawNow; ysT = now;
  const dy = y != null && ysPrev != null && dt > 0.3 && dt < 3 && !calBusy() ? y - ysPrev : null; ysPrev = y;
  bus.emit('yawStep', { dy, dt: clamp(dt, 0.2, 3), moving, hand: handOn, v: s.var == null ? null : s.var });
}
function onSens(s) {
  if (s.hdg != null) compass = s.hdg;
  handNat(s, Date.now());
  if (s.yaw != null) {
    const y = calYaw(s.yaw);
    if (!modYawLive()) {                                 // (п. 39) курс модуля живий — гіроскоп телефона в розрахунок не йде
      const yy = yawFrom('phone', y); yawNow = yy;
      if (calBusy()) yawHist.length = 0;                 // іде калібрування: телефон крутять у руках — це не повороти фури
      else onYaw(yy);
    }
  }
  if (s.var == null) { accStep(s, false); yawStepEmit(s); return; }
  lastVar = s.var;
  winPush(vlog, { t: Date.now(), v: s.var });     // (1.1.72) для звірки з GPS
  // Самокалібрування: запам'ятовуємо рівень вібрації на стоянці й у русі, поки GPS живий.
  if (pos.mode === 'gps' && Date.now() - lastFixT < 2500) {
    if (pos.spd < 0.5) varStop = ema(varStop, s.var); else if (pos.spd > 5) varMove = ema(varMove, s.var);
  }
  // поріг «їдемо» — ближче до рівня стоянки (чутливіше удвічі, ніж середнє геометричне); «стоїмо» — лише після 6 с спокою
  const thr = (varStop != null && varMove != null && varMove > 2.5 * varStop) ? varStop * Math.pow(varMove / varStop, 0.3) : 0.002;
  const bm = busMoving();
  if (bm != null) { moving = bm; stillT = bm ? 0 : 6; }   // (п. 39) «їдемо / стоїмо» — з шини фури, а не з вібрації телефона
  else if (s.var > thr) { moving = true; stillT = 0; } else if (++stillT >= 6) moving = false;
  accStep(s, s.var <= thr);
  yawStepEmit(s);
  // (до 1.1.12 сильну тряску вважали «телефон у руках» і на хвилину глушили гіроскоп — але фуру на бруківці трясе так само.
  //  Тепер «у руках» визначаємо за нахилом телефона — див. sensors.js.)
}

// AGC і C/N0: поки GPS справжній — вчимо еталон телефона; далі порівнюємо. Глушіння: обидва падають.
// Підміна: сильний сигнал (C/N0 вище звичного) при помітно нижчому AGC — чужий передавач поруч.
function onGq(q) {
  const now = Date.now();
  gq.agc = q.agc != null ? +q.agc : null; gq.cn0 = q.cn0 != null ? +q.cn0 : null; gq.n = q.n || 0; gq.t = now;
  const trusted = pos.mode === 'gps' && now - lastFixT < 3000 && now - pos.spoofAt > 120000;
  if (trusted) { if (gq.agc != null) gq.agcBase = ema(gq.agcBase, gq.agc, 0.03); if (gq.cn0 != null) gq.cnBase = ema(gq.cnBase, gq.cn0, 0.03); }
  let v = '';
  if (gq.agcBase != null && gq.agc != null) {
    const dA = gq.agc - gq.agcBase, dC = gq.cn0 != null && gq.cnBase != null ? gq.cn0 - gq.cnBase : 0;
    if (dA < -6 && dC < -4) v = 'jam'; else if (dA < -6 && dC > 2) v = 'spoof'; else if (dA < -6) v = 'agc';
  }
  if (v !== gq.verdict) { gq.verdict = v; if (v) log('warn', `GNSS: ${v} (AGC ${gq.agc && gq.agc.toFixed(1)} при еталоні ${gq.agcBase && gq.agcBase.toFixed(1)}, C/N0 ${gq.cn0 && gq.cn0.toFixed(1)})`); }
  journal.push({ k: 'gq', rt: now, agc: gq.agc == null ? null : +gq.agc.toFixed(1), cn0: gq.cn0 == null ? null : +gq.cn0.toFixed(1), n: gq.n, base: gq.agcBase == null ? null : +gq.agcBase.toFixed(1), v });
  trimJournal();
}

export function start() {
  if (timer) return;
  bus.on('gps', onGps);
  bus.on('sens', onSens);
  bus.on('modSens', onModSens);             // (п. 39) секундна зведена датчика модуля (obd.js, пакет IMU)
  startMotion();
  bus.on('gnss', g => { pos.sats = g; });
  bus.on('gnssq', onGq);
  lastTick = Date.now();
  timer = setInterval(tick, 1000);
  setInterval(() => {                       // раз на 10 с — стан супутників і руху до журналу
    journal.push({ k: 'st', rt: Date.now(), mode: pos.mode, sats: pos.sats ? { ...pos.sats } : null, moving, vCruise: Math.round(vCruise * 10) / 10,
      apSpd: apSpd == null ? null : Math.round(apSpd * 10) / 10, apErr: apSpdErr == null ? null : Math.round(apSpdErr * 10) / 10, speed: speedView() });
    trimJournal();
  }, 10000);
  restoreSaved();
  // сторінка от-от зникне (перезапуск після оновлення, система вивантажує) — зберегти розрахунок саме зараз
  const bye = () => saveDr(true);
  window.addEventListener('pagehide', bye); window.addEventListener('beforeunload', bye);
  document.addEventListener('visibilitychange', () => { if (document.hidden) bye(); });
}
export const routeTurns = () => turns.slice();
let lastMans = null;
bus.on('devlogNeedRoute', () => { if (route) bus.emit('navRoute', { c: route.c, mans: lastMans }); });
// Стенд перевірки ведення без GPS (tests/bench): ті самі обробники, але час і такт задає стенд
// (1.1.51) і рівень сигналу та супутники — повторення журналу «Допомога в розробці» (tools/devlog/replay.mjs) бачить «глушіння», як телефон
// Після перезапуску — з останнього справжнього місця; (1.1.50) а якщо до перезапуску вели без GPS і цей розрахунок новіший — з нього.
function restoreSaved() {
  try {
    const m = JSON.parse(localStorage.getItem('reis.motion') || 'null');            // чесна швидкість до перезапуску (не старша 10 хв)
    if (m && m.v > 0.5 && Date.now() - m.t < 10 * 60000) { vCruise = Math.min(m.v, VMAX()); vCruiseT = m.t; }
  } catch (_) {}
  try {
    const g = JSON.parse(localStorage.getItem('reis.lastGood') || 'null');
    const r = JSON.parse(localStorage.getItem(DR_KEY) || 'null');
    if (r && r.t && Date.now() - r.t < DR_FRESH && r.lat != null && (!g || !g.t || r.t > g.t)) {
      resumeDr = r; drStored = true;
      onGps({ prov: 'saved', lat: r.lat, lon: r.lon, acc: clamp(+r.sig || 300, 300, 3000), age: Math.round((Date.now() - r.t) / 1000), t: r.t });
    } else if (g && g.lat != null) onGps({ prov: 'saved', lat: g.lat, lon: g.lon, acc: 300, age: Math.round((Date.now() - g.t) / 1000), t: g.t });
  } catch (_) {}
}
// (1.1.52) Повторення журналу на стенді (tools/devlog/replay.mjs): у журналі посередині рядок 'i' — програму перезапустили (оновлення,
// система вивантажила). Стан ведення — з нуля, як після завантаження сторінки; збережене (reis.lastGood, reis.drState) — як було.
// opts.noDrState — як до 1.1.50: збереженого розрахунку немає (перевірити, що сталося б зі старою версією).
export function benchRestart(opts = {}) {
  if (opts.noDrState) { try { localStorage.removeItem(DR_KEY); } catch (_) {} } else saveDr(true);
  startT = Date.now(); lastFixT = 0; lockT = 0; kf.on = false; cand = []; badRun = 0; carry = 0; resumeDr = null; drStored = false;
  waitMv = null; netRel = []; netHist = []; net = null; jamGoodT = 0; netOffRun = []; netOffAt = 0; netOffHold = false; netFreeRun = []; netSeen = new Map(); manPt = null;
  Object.assign(pos, { mode: 'none', lat: null, lon: null, acc: null, spd: 0, hdg: 0, raw: null, pending: null, rd: null, onRoute: false, off: 0,
    reason: '', drDist: 0, accRef: 0, accBase: 15, unconf: null });
  arcLog = []; arcLast = 0; handBase = null; handUntil = 0;
  bus.emit('navRestart');
  restoreSaved();
}
/* ---------- (1.1.53) протокол «Де я?» (locate.js): що nav.js знає про місце й чим може допомогти ---------- */
// Коридор досяжності вздовж рейсу від останнього точного місця (reis.lastGood): назад фура не їхала, вперед — не далі, ніж
// 1,25 × найбільша швидкість × час + 3 км. null — рейсу чи якоря немає, або якір не біля цього рейсу (тоді шукаємо по всьому рейсу).
/** (1.1.60) Чи можна прокладати рейс «від мого місця», не питаючи людину: справжній GPS; свіжа точка вишок / Wi-Fi; щойно втрачений
 *  GPS (розрахунок ще не розійшовся); місце, яке людина сама поставила чи поправила кілька хвилин тому. Давня чи непідтверджена
 *  точка — ні: тоді програма спершу просить знайти себе на карті («Звідки їдемо?»), а не мовчки прокладає рейс зі старого місця. */
export const START_TRUST = { net: 300000, dr: 120000, manual: 600000 };
export function startTrust(now = Date.now()) {
  if (pos.sim || pos.mode === 'gps') return true;
  if (pos.lat == null || pos.unconf) return false;
  if (now - manualAt < START_TRUST.manual) return true;
  if (pos.mode === 'approx') return (pos.approxAge || 0) * 1000 + (now - approxT) < START_TRUST.net;
  if (pos.mode === 'dr') return pos.reason !== 'manual' && now - pos.lostSince < START_TRUST.dr;
  return false;
}
/** (1.1.60) Коло досяжності без рейсу: від місця, де востаннє був справжній GPS, фура не могла від'їхати далі — метри; null — GPS не було. */
export function reachFromGps(now = Date.now()) {
  const g = lastGps(); if (!g) return null;
  return { lat: g.lat, lon: g.lon, t: g.t, r: 1.25 * VMAX() * Math.max(0, now - g.t) / 1000 + 3000 };
}
export function reachCorridor(now = Date.now()) {
  if (!route) return null;
  const a = lastGoodGet(); if (!a) return null;
  const l = route.locate(a, null); if (!l || l.off > 5000) return null;
  const dt = Math.max(0, now - a.t) / 1000;
  return { lo: Math.max(0, l.d - 2000), hi: Math.min(route.total, l.d + 1.25 * VMAX() * dt + 3000), d: l.d, age: Math.round(dt) };
}
export function locEvidence() {
  const now = Date.now(), cor = reachCorridor(now);
  let n = null;
  let side = null;
  if (net && route && now - net.rt < 120000) {
    const l = route.locate(net, pos.rd), age = Math.round((now - net.rt) / 1000);
    if (netOnRoute(l)) n = { d: l.d, acc: net.acc, age, twin: !!net.twin };
    else if (l && netOffRun.length && now - netOffRun[netOffRun.length - 1].t < 120000) side = { off: Math.round(l.off), acc: Math.round(net.acc), age, n: netOffRun.length };
  }
  return { now, mode: pos.mode, rd: pos.rd, acc: pos.acc, onRoute: !!pos.onRoute, route: !!route, total: route ? route.total : 0, reason: pos.reason, drDist: pos.drDist, drSince: pos.lostSince,
    gpsAge: lastFixT ? Math.round((now - lastFixT) / 1000) : null, gpsAcc: pos.mode === 'gps' ? pos.acc : null, pending: pos.pending ? { ...pos.pending } : null,
    spoofAge: pos.spoofAt ? Math.round((now - pos.spoofAt) / 1000) : null, net: n, side, cor, unconf: !!pos.unconf, moving, movSec, vmax: VMAX(), v: vCruise, hand: handOn,
    wait: waitMv && trk ? Math.round(0.5 * Math.max(vCruise, 8) * Math.max(0, (trk.movT || 0) - waitMv.mv)) : 0 };
}
// «Не знаю, де ви»: позначка далі йде за планом із похибкою «невідомо де», без хмари й замка на поворотах (як після старту з давньою
// точкою, 1.1.52). З GPS — нічого не робимо (GPS і є правда; суперечку людини з GPS розв'язує «Прийняти GPS»).
export function setLost(why) {
  if (!route || pos.mode === 'gps' || pos.unconf) return false;
  const d = pos.onRoute && pos.rd != null ? pos.rd : (() => { const e = estimateRd(); return e ? e.d : null; })();
  if (d == null) return false;
  pos.unconf = { t: Date.now(), age: null, src: why };
  log('warn', `ведення без GPS: місце втрачено (${why}) — веду за планом приблизно, повороти не звіряю`);
  placeOnRoute(d, UNCONF_ACC, 'lost', true);                              // причина «lost»: це не слово водія й не вишки
  return true;
}
// Автоматичний пошук знайшов місце (вишки, повороти): ставимо позначку, далі — звичайне ведення з хмарою й замком
export function seekPlace(d, sig, why = 'seek') { if (!route) return false; placeOnRoute(d, clamp(sig, 150, 3000), why); return true; }
// скільки секунд у русі фура їде від a до b за планом рейсу (для відстані між відчутими поворотами)
export function legSec(a, b) { const t = tracker(); try { return t ? t.legTime(Math.min(a, b), Math.max(a, b)) : Math.abs(b - a) / 18; } catch (_) { return Math.abs(b - a) / 18; } }
export function benchStart() { bus.on('gps', onGps); bus.on('sens', onSens); bus.on('modSens', onModSens); bus.on('gnssq', onGq); bus.on('gnss', g => { pos.sats = g; }); lastTick = Date.now(); }
/** Стенд: забути поправку шини й курс модуля (свіжий телефон). */
export function busReset() { busK = 1; busKn = 0; busSg = busSb = 0; modYawT = 0; ySrc = null; yOff = 0; yLast = null; }
export const benchTick = () => tick();
export const debugState = () => ({ accel: accelState(), bus: busState(), yawHist: yawHist.slice(-12), lastVar, lastTurnEv, vCruise, vCruiseT, moving, varStop, varMove, net, compass, yawNow, cand: cand.length, badRun, apSpd, apSpdErr, apSpdT, manualSpd, turns: turns.length, holdSince, gq: { ...gq }, kf: { ...kf, out: kf.out.length }, gyroSeen,
  pf: trk && trk.on ? { d: Math.round(trk.est.d), v: +trk.est.v.toFixed(1), sig: Math.round(trk.est.sig), bias: +trk.bias.toFixed(3), trust: trk.trust, cps: trk.cps.length, cpi: trk.cpi, gate: trk.o.gate ? { ...cpView(), align: trk.align, off: trk.off == null ? null : Math.round(trk.off) } : null, mMed: trk.mMed == null ? null : +trk.mMed.toFixed(2), tw: (trk.tw || []).length } : null });
/** Журнал GPS для розбору: усе, що віддав телефон за останні 40 хв, і що з цим зробив застосунок. */
export function gpsJournal() {
  return { app: 'Reis', made: new Date().toISOString(), spoofCheck: !!S.spoof, pos: { ...pos, raw: undefined, pending: undefined }, state: debugState(), accel: accelState(), accCal: acc ? acc.cal : null, entries: journal.slice(),
    // посекундно: [час, швидкість GPS (−1 — немає), вібрація, прискорення x y z, кутова швидкість x y z, тиск, швидкість з акселерометра, її похибка, без GPS]
    sens: sensLog.slice() };
}
