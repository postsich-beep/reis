// «Допомога в розробці» (1.1.49, просьба власника 30.11): докладний журнал роботи ведення — щоб розбирати складні місця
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
// (оболонка зберігає в «Завантаження»), його водій сам пересилає. Ключів, кодів груп, адрес «Дім/Робота» тут немає.
import { bus, S, db, VERSION, log } from './core.js';
import { pos, debugState } from './nav.js';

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
// вихід — раз на секунду
function tick() {
  const st = debugState(), pf = st && st.pf, g = pf && pf.gate;
  push(['p', Date.now(), {
    m: pos.mode, la: r5(pos.lat), lo: r5(pos.lon), h: r1(pos.hdg), v: r1(pos.spd), a: r1(pos.acc), rd: r1(pos.rd), on: pos.onRoute ? 1 : 0, off: r1(pos.off),
    pf: pf ? { d: pf.d, v: pf.v, sig: pf.sig, cpi: pf.cpi, tr: pf.trust } : null,
    g: g ? cp(g) : null
  }]);
}
const EVS = ['cpPass', 'cpAsk', 'turnMatch', 'gpsLost', 'gpsBack', 'rejoin', 'spoof', 'manualOff'];
const handlers = [];
function meta() {
  return { app: 'Reis', kind: 'devlog', v: 1, ver: VERSION.name, web: VERSION.web, id: devId(), ua: navigator.userAgent,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, truck: cp(S.truck), drAlgo: S.drAlgo, drOpts: cp(S.drOpts || null), accUse: S.accUse,
    gyroCal: cp(S.gyroCal || null) };
}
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
  on('gps', onGps); on('sens', onSens); on('modSens', onMod); on('navRoute', onRoute); on('drAct', onAct);
  for (const e of EVS) on(e, onEv(e));
  dl.timer = setInterval(tick, 1000); dl.flushT = setInterval(flush, FLUSH_MS);
  bus.emit('devlogNeedRoute');                       // рейс, що вже йде, — у журнал одразу
}
export function devlogStop() {
  if (!dl.on) return;
  push(['x', Date.now()]); flush();
  dl.on = false; clearInterval(dl.timer); clearInterval(dl.flushT);
  for (const [ev, fn] of handlers.splice(0)) bus.off(ev, fn);
}
/** Скільки вже записано: хвилин і приблизний розмір (МБ). */
export function devlogStat() {
  const rows = dl.rows, n = rows.length; if (!n) return { min: 0, mb: 0, n: 0 };
  const min = Math.round((rows[n - 1][1] - rows[0][1]) / 60000);
  return { min, mb: Math.round(n * 0.25 / 1024 * 10) / 10, n };
}
/** Файл для розробника: назва й текст (JSON). */
export function devlogFile() {
  const d = new Date(), p2 = x => String(x).padStart(2, '0');
  const name = `reis-dev-${devId()}-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.json`;
  return { name, text: JSON.stringify({ meta: meta(), made: d.toISOString(), rows: dl.rows }) };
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
