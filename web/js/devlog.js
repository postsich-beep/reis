// «Допомога в розробці» (1.1.48, просьба власника 30.11): докладний журнал роботи ведення — щоб розбирати складні місця
// (поворот не зарахувався, позначка відстала) не за фото екрана, а за тим, що бачили датчики й що вирішила програма.
//
// Пишемо ВХОДИ ведення так, як їх отримує nav.js (точки GPS, датчики раз на секунду, курс модуля, рейс, дії водія) — за ними
// розбір на стенді відтворює поїздку секунда в секунду на тому самому коді (tools/devlog/replay.mjs) і перевіряє виправлення.
// І ВИХОДИ: де програма вважала фуру щосекунди, стан замка на повороті, події (поворот пройдено, «був?», GPS пропав/повернувся).
//
// Два телефони в одній машині: один із GPS (еталон), другий без геоданих — обидва з увімкненим режимом. Журнали зводить
// tools/devlog/compare.mjs за часом: де насправді була фура і де її бачив телефон без GPS.
//
// Журнал лежить лише в цьому телефоні (IndexedDB, останні DL_HOURS годин) і нікуди сам не йде: «Надіслати журнал» — файл
// (оболонка зберігає в «Завантаження» → «Reis»), його водій сам пересилає. Ключів, кодів груп, адрес «Дім/Робота» тут немає.
//
// (1.1.51, власник: «продумай взаємодію») Що в журналі цікаве — розробник не мусить шукати по всій поїздці:
//  • «Позначка» — кнопка-жучок на карті, поки журнал пишеться: одне касання ставить у журнал рядок ['k', час, …] («тут дивно»),
//    причину («поворот», «відстала»…) можна дописати одним дотиком, а можна й ні;
//  • файл можна взяти коротший — останні 30 хв чи 2 год (повторенню на стенді додаємо рейс і опис телефона, що були до того);
//  • на початку файла — зведення ('sum'): відрізки без GPS, позначки, події, дотики. Видно одразу, ще до розбору;
//  • ще рядки: 'n' — супутники (vis, used, cn0), 'q' — рівень сигналу (agc, cn0), 'l' — програму згорнули / розгорнули;
//    (1.1.52) 'j' — рішення щодо точки GPS; події drStart / drPlace (звідки стартувало ведення без GPS і з якою похибкою), posUnconf, netReloc.
import { bus, S, db, VERSION, log } from './core.js';
import { pos, debugState } from './nav.js';
import { mapDiag } from './map.js';                 // (1.1.67) стан карти: звідки вона, чи порожнє тло, спроби

// У базі журнал лежить шматками по 5 хвилин ('devlog-<номер>') і списком шматків ('devlog-idx'): раз на 30 с пишемо лише новий
// шматок, а не весь журнал (6 годин — це десятки тисяч рядків, переписувати їх щоразу — гальмувати телефон у рейсі).
const DL_HOURS = 6, FLUSH_MS = 30000, BUCKET = 300000, IDX = 'devlog-idx';
const dl = { on: false, t0: 0, rows: [], timer: null, flushT: null, dirty: new Set(), loaded: false };
const bucketOf = ms => Math.floor(ms / BUCKET);
const r1 = x => x == null || !Number.isFinite(+x) ? null : Math.round(x * 10) / 10;
const r5 = x => x == null || !Number.isFinite(+x) ? null : Math.round(x * 1e5) / 1e5;

/** Коротке ім'я цього телефона в журналі (щоб не плутати два файли): 4 знаки, назавжди. */
export function devId() {
  let id = null; try { id = localStorage.getItem('reis.devId'); } catch (_) {}
  if (!id) { id = Math.random().toString(36).slice(2, 6).toUpperCase(); try { localStorage.setItem('reis.devId', id); } catch (_) {} }
  return id;
}
function push(row) {
  if (!dl.on) return;
  dl.rows.push(row); dl.dirty.add(bucketOf(row[1]));
  const lim = Date.now() - DL_HOURS * 3600e3;
  if (dl.rows.length > 2000 && dl.rows[0][1] < lim) { let k = 0; while (k < dl.rows.length && dl.rows[k][1] < lim) k++; dl.rows.splice(0, k); }
}
// входи — як є (копія, без посилань на живі об'єкти)
const cp = o => { try { return JSON.parse(JSON.stringify(o)); } catch (_) { return null; } };
function onGps(d) { push(['g', Date.now(), cp(d)]); }
function onSens(d) { push(['s', Date.now(), cp(d)]); }
function onMod(d) { push(['m', Date.now(), { yaw: d && d.yaw }]); }
function onRoute(d) { push(['r', Date.now(), d && d.c ? { c: d.c.map(p => [p[0], p[1]]), mans: cp(d.mans) } : null]); }   // точки рейсу — як є (повторення на стенді має бачити той самий рейс)
function onAct(d) { push(['a', Date.now(), cp(d)]); }
function onEv(type) { return d => push(['e', Date.now(), type, cp(d)]); }
// (1.1.51) супутники (оболонка шле раз на 3 с: скільки видно, скільки в розрахунку, середній сигнал CN0) і рівень сигналу для
// «глушіння» (раз на 2 с: AGC, CN0) — щоб було видно, де GPS пропадає (тримач, руки, глушилка), і щоб повторення на стенді бачило
// те саме, що nav.js (за 'gnssq' він вирішує «глушіння»). І коли програму згорнули й розгорнули.
function onSats(d) { push(['n', Date.now(), cp(d)]); }
function onGq(d) { push(['q', Date.now(), cp(d)]); }
function onVis() { push(['l', Date.now(), { hidden: !!document.hidden }]); }
// (1.1.52) що nav.js вирішив щодо кожної точки GPS: 'ok', 'dr:cand2', 'rej:reach', 'back-route'… (у парі з рядком 'g' перед ним)
function onV(v) { push(['j', Date.now(), v]); }
// вихід — раз на секунду
function tick() {
  const st = debugState(), pf = st && st.pf, g = pf && pf.gate;
  push(['p', Date.now(), {
    m: pos.mode, la: r5(pos.lat), lo: r5(pos.lon), h: r1(pos.hdg), v: r1(pos.spd), a: r1(pos.acc), rd: r1(pos.rd), on: pos.onRoute ? 1 : 0, off: r1(pos.off),
    lc: pos.loc || 'ok', un: pos.unconf ? 1 : undefined,
    pf: pf ? { d: pf.d, v: pf.v, sig: pf.sig, cpi: pf.cpi, tr: pf.trust } : null,
    g: g ? cp(g) : null
  }]);
}
const EVS = ['cpPass', 'cpAsk', 'turnMatch', 'gpsLost', 'gpsBack', 'rejoin', 'spoof', 'manualOff', 'drResume', 'drStart', 'drPlace', 'posUnconf', 'netReloc',
  'locState', 'locClaim', 'locAsk', 'locAnswer', 'locHeard', 'locHyp', 'feltTurn', 'hand', 'humanVsGps', 'netSide', 'netOff', 'agState', 'agFound', 'agDrill', 'mapState',
  'netStale', 'routeReq', 'autoRoute', 'autoFail', 'gpsSense'];   // (1.1.72) GPS повернуто за датчиками телефона   // (1.1.68) відкинуті точки вишок; запити до сервера маршрутів і перебудова після з'їзду      // (1.1.53) протокол «Де я?»: стани, заяви, питання, відповіді, здогадки
const handlers = [];
function meta() {
  return { app: 'Reis', kind: 'devlog', v: 1, ver: VERSION.name, web: VERSION.web, id: devId(), ua: navigator.userAgent,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, truck: cp(S.truck), drAlgo: S.drAlgo, drOpts: cp(S.drOpts || null), accUse: S.accUse,
    gyroCal: cp(S.gyroCal || null), map: mapState() };
}
// (1.1.67) стан карти на цю мить (у рядку 'i' — на запуску, в описі файла — коли файл зроблено)
function mapState() { try { return mapDiag(); } catch (_) { return null; } }
async function flush() {
  if (!dl.dirty.size) return;
  const ids = [...dl.dirty]; dl.dirty.clear();
  try {
    for (const id of ids) await db.set('kv', 'devlog-' + id, dl.rows.filter(r => bucketOf(r[1]) === id));
    const keep = new Set(dl.rows.map(r => bucketOf(r[1]))), old = (await db.get('kv', IDX)) || [];
    for (const id of old) if (!keep.has(id)) await db.del('kv', 'devlog-' + id);                 // старші за 6 годин — геть
    await db.set('kv', IDX, [...keep]);
  } catch (e) { log('warn', 'devlog ' + e); }
}
export async function devlogStart() {
  if (dl.on) return;
  dl.on = true; dl.t0 = Date.now();
  if (!dl.loaded) {                                   // після перезапуску — продовжуємо той самий журнал
    dl.loaded = true;
    try { const ids = (await db.get('kv', IDX)) || [], old = [];
      for (const id of ids.sort((a, b) => a - b)) { const b = await db.get('kv', 'devlog-' + id); if (Array.isArray(b)) old.push(...b); }
      dl.rows = old.concat(dl.rows); } catch (_) {}
  }
  push(['i', Date.now(), meta()]);
  const on = (ev, fn) => { bus.on(ev, fn); handlers.push([ev, fn]); };
  on('gps', onGps); on('sens', onSens); on('modSens', onMod); on('navRoute', onRoute); on('drAct', onAct); on('gnss', onSats); on('gnssq', onGq); on('gpsV', onV);
  try { document.addEventListener('visibilitychange', onVis); } catch (_) {}
  for (const e of EVS) on(e, onEv(e));
  dl.timer = setInterval(tick, 1000); dl.flushT = setInterval(flush, FLUSH_MS);
  bus.emit('devlogNeedRoute');                       // рейс, що вже йде, — у журнал одразу
}
export function devlogStop() {
  if (!dl.on) return;
  push(['x', Date.now()]); flush();
  dl.on = false; clearInterval(dl.timer); clearInterval(dl.flushT);
  for (const [ev, fn] of handlers.splice(0)) bus.off(ev, fn);
  try { document.removeEventListener('visibilitychange', onVis); } catch (_) {}
}
/** Скільки вже записано: хвилин, приблизний розмір (МБ), позначок. */
export function devlogStat() {
  const rows = dl.rows, n = rows.length; if (!n) return { min: 0, mb: 0, n: 0, marks: 0 };
  const min = Math.round((rows[n - 1][1] - rows[0][1]) / 60000);
  let marks = 0; for (const r of rows) if (r[0] === 'k') marks++;
  return { min, mb: Math.round(n * 0.25 / 1024 * 10) / 10, n, marks };
}
const p2 = x => String(x).padStart(2, '0');
export const hhmm = ms => { const d = new Date(ms); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const hms = ms => { const d = new Date(ms); return hhmm(ms) + ':' + p2(d.getSeconds()); };
/** Позначка: «тут дивно» (кнопка-жучок на карті). Повертає час позначки або null, коли журнал не пишеться. */
export function devlogMark(why = '') {
  if (!dl.on) return null;
  const t = Date.now();
  push(['k', t, { why: String(why || ''), m: pos.mode, la: r5(pos.lat), lo: r5(pos.lon), rd: r1(pos.rd), v: r1(pos.spd) }]);
  return t;
}
/** Дописати причину до позначки (дотик до «поворот», «відстала»… після жучка). */
export function devlogMarkWhy(t, why) {
  for (let i = dl.rows.length - 1; i >= 0; i--) { const r = dl.rows[i]; if (r[1] < t) break; if (r[0] === 'k' && r[1] === t) { r[2].why = String(why || ''); dl.dirty.add(bucketOf(t)); return true; } }
  return false;
}
/** Останні позначки (для вікна «Допомога в розробці»): [{t, why}], новіші — першими. */
export function devlogMarks(n = 5) {
  const out = []; for (let i = dl.rows.length - 1; i >= 0 && out.length < n; i--) { const r = dl.rows[i]; if (r[0] === 'k') out.push({ t: r[1], why: r[2] && r[2].why || '' }); }
  return out;
}
// Зведення на початку файла: розробник бачить головне ще до розбору (і тоді, коли файл прочитано не повністю).
function summary(rows) {
  const n = rows.length; if (!n) return null;
  const t0 = rows[0][1], t1 = rows[n - 1][1], noGps = [], marks = [], ev = {}, acts = {}, gaps = [];
  let st = null, restarts = 0, lastP = null;
  for (const r of rows) {
    if (r[0] === 'p') {
      const x = r[2] || {};
      // (1.1.68) програма спала (згорнули, екран погас) — рядків 'p' немає. Це не «без GPS» (журнал 05.12: година стоянки в зведенні
      // вийшла «без GPS 62 хв», хоч GPS був добрий): відрізок закриваємо, а паузу пишемо окремо
      if (lastP && r[1] - lastP[1] > 60000) {
        if (st) { noGps.push({ from: hms(st.from), to: hms(lastP[1]), min: Math.round((lastP[1] - st.from) / 6000) / 10, then: 'gap' }); st = null; }
        gaps.push({ from: hms(lastP[1]), to: hms(r[1]), min: Math.round((r[1] - lastP[1]) / 6000) / 10 });
      }
      if (x.m === 'dr' && !st) st = { from: r[1], la: x.la, lo: x.lo };
      else if (x.m !== 'dr' && st) { noGps.push({ from: hms(st.from), to: hms(r[1]), min: Math.round((r[1] - st.from) / 6000) / 10, then: x.m }); st = null; }
      lastP = r;
    } else if (r[0] === 'k') marks.push({ t: hms(r[1]), why: r[2] && r[2].why || '', mode: r[2] && r[2].m, rd: r[2] && r[2].rd });
    else if (r[0] === 'e') ev[r[2]] = (ev[r[2]] || 0) + 1;
    else if (r[0] === 'a') { const k = r[2] && r[2].k || '?'; acts[k] = (acts[k] || 0) + 1; }
    else if (r[0] === 'i') restarts++;
  }
  if (st) noGps.push({ from: hms(st.from), to: null, min: Math.round(((lastP ? lastP[1] : t1) - st.from) / 6000) / 10, then: null });
  return { from: new Date(t0).toISOString(), to: new Date(t1).toISOString(), min: Math.round((t1 - t0) / 60000), rows: n,
    starts: restarts, noGps, gaps, marks, ev, acts };
}
/** Файл для розробника: назва й текст (JSON). min — лише останні min хвилин (0 — увесь журнал). */
export function devlogFile(min = 0) {
  const d = new Date(), all = dl.rows;
  let rows = all;
  if (min > 0 && all.length) {
    const from = all[all.length - 1][1] - min * 60000;
    rows = all.filter(r => r[1] >= from);
    // повторенню на стенді потрібні рейс і опис телефона, що були до початку шматка: беремо останні такі рядки перед ним
    let lastI = null, lastR = null;
    for (const r of all) { if (r[1] >= from) break; if (r[0] === 'i') lastI = r; else if (r[0] === 'r') lastR = r; }
    rows = [lastI, lastR].filter(Boolean).concat(rows);
  }
  const tail = min > 0 ? '-' + (min % 60 ? min + 'm' : min / 60 + 'h') : '';
  const name = `reis-dev-${devId()}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${tail}.json`;
  const text = JSON.stringify({ meta: meta(), made: d.toISOString(), sum: summary(rows), rows });
  return { name, text, mb: Math.round(text.length / 1048576 * 10) / 10 };
}
export async function devlogClear() {
  dl.rows = []; dl.dirty.clear();
  try { const ids = (await db.get('kv', IDX)) || []; for (const id of ids) await db.del('kv', 'devlog-' + id); await db.del('kv', IDX); } catch (_) {}
}
export const devlogOn = () => dl.on;
// вмикається й вимикається налаштуванням S.devHelp
export function devlogInit() {
  const sync = () => { if (S.devHelp) devlogStart(); else devlogStop(); };
  bus.on('settings', k => { if (k === 'devHelp') sync(); }); sync();
}
