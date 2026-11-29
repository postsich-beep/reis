// (1.1.42) Перенесення даних: «Зберегти дані у файл» і «Завантажити» — на новому телефоні чи після перевстановлення.
// Що йде у файл: налаштування (без ключів і кодів), «Дім» і «Робота», улюблені, недавні місця, свої позначки душу й точки
// перевірених місць, навчання стрічки, історія пошуку, архів рейсів (без лінії маршруту — її легко побудувати знову),
// архів поїздок, трек REC, заміри покриття. Калібрування — лише на телефон тієї самої моделі.
// Що НЕ йде: ключ Claude, токен тривог, код групи, секрет телефона, власна адреса супутника (у ній буває ключ),
// тимчасове (позначки водіїв, черги, кеш карти, журнали), «Мої проїзди» й згода на «Безпечний шлях» (на новому телефоні —
// заново), офлайн-карта (1,9 ГБ) і голос — їх треба завантажити знову.
import { bus, db, log, S, VERSION, SECRET_KEYS, defaultOf, settingKeys } from './core.js';
import * as P from './platform.js';

export const BK = {
  LS: ['reis.favs', 'reis.recent', 'reis.marks', 'reis.vpLoc', 'reis.weights', 'reis.addrAuto', 'reis.homeStat', 'reis.searchHist'],
  KV: ['trips', 'jrIdx', 'track', 'rough'],
  // не переносимо: ключі й коди, прив'язане до телефона, згода (питаємо заново), Лабораторія
  SKIP: [...SECRET_KEYS, 'gyroCal', 'gyroAlt', 'csp', 'safeConsent', 'safeSend', 'safeAsked', 'onboarded', 'repTopic'],
  MAX: 60 * 1024 * 1024
};
const KIND = 'reis-backup';
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const httpsOk = v => { try { return new URL(v).protocol === 'https:'; } catch (_) { return false; } };

/** Налаштування для файлу: без ключів і того, що прив'язане до телефона; власну адресу супутника — ні (у ній буває ключ). */
function settingsOut() {
  let raw = {}; try { raw = JSON.parse(localStorage.getItem('reis.settings') || '{}') || {}; } catch (_) {}
  const o = {};
  for (const [k, v] of Object.entries(raw)) if (!BK.SKIP.includes(k)) o[k] = v;
  if (o.satUrl && o.satUrl !== defaultOf('satUrl')) delete o.satUrl;
  return o;
}
/** Зібрати все в один обʼєкт. withJourneys — з архівом поїздок (найбільша частина файлу). */
export async function make({ withJourneys = true } = {}) {
  const info = P.appInfo() || {}, ls = {}, kv = {};
  for (const k of BK.LS) { try { const v = localStorage.getItem(k); if (v != null) ls[k] = v; } catch (_) {} }
  const trips = await db.get('kv', 'trips');
  if (Array.isArray(trips)) kv.trips = trips.map(t => ({ ...t, route: null, cams: [], stops: [] }));        // без лінії маршруту
  for (const k of ['track', 'rough']) { const v = await db.get('kv', k); if (v != null) kv[k] = v; }
  if (withJourneys) {
    const idx = await db.get('kv', 'jrIdx');
    if (Array.isArray(idx)) { kv.jrIdx = idx; kv.jr = {}; for (const m of idx) { const pts = await db.get('kv', 'jr:' + m.id); if (Array.isArray(pts)) kv.jr[m.id] = pts; } }
  }
  const out = { kind: KIND, v: 1, app: VERSION.name, web: VERSION.web, made: new Date().toISOString(), settings: settingsOut(), ls, kv };
  if (S.gyroCal != null && info.model) out.calib = { model: info.model, gyroCal: S.gyroCal, gyroAlt: !!S.gyroAlt };
  return out;
}
export const fileName = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `reis-dani-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`; };
/** Android 9 і старіші: оболонка кладе файл у папку самої програми — він зникне разом із нею. */
export const oldAndroid = () => P.isNative && +(P.appInfo() || {}).sdk > 0 && +(P.appInfo() || {}).sdk < 29;
export async function saveToFile(opts) {
  const o = await make(opts), txt = JSON.stringify(o), name = fileName();
  const ok = P.saveText(name, 'application/json', txt);
  log('info', `перенесення даних: ${ok ? 'збережено' : 'не збереглось'} ${name}, ${Math.round(txt.length / 1024)} КБ`);
  return ok ? { name, size: txt.length, text: txt } : null;
}

/* ---------- завантаження ---------- */
/** Перевірити текст файлу. { ok, data, sum } або { ok: false, err: 'json' | 'kind' | 'big' }. */
export function parse(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, err: 'empty' };
  if (text.length > BK.MAX) return { ok: false, err: 'big' };
  let d; try { d = JSON.parse(text.trim()); } catch (_) { return { ok: false, err: 'json' }; }
  if (!isObj(d) || d.kind !== KIND || d.v !== 1 || !isObj(d.settings) || !isObj(d.ls || {}) || !isObj(d.kv || {})) return { ok: false, err: 'kind' };
  const kv = d.kv || {}, ls = d.ls || {}, cnt = k => { try { const v = JSON.parse(ls[k] || 'null'); return Array.isArray(v) ? v.length : 0; } catch (_) { return 0; } };
  const sum = { made: String(d.made || '').slice(0, 25), app: String(d.app || '').slice(0, 20), home: !!(isObj(d.settings.home) && d.settings.home.lat != null), work: !!(isObj(d.settings.work) && d.settings.work.lat != null),
    favs: cnt('reis.favs'), recent: cnt('reis.recent'), trips: Array.isArray(kv.trips) ? kv.trips.length : 0, journeys: Array.isArray(kv.jrIdx) ? kv.jrIdx.length : 0 };
  return { ok: true, data: d, sum };
}
/** Значення налаштування з файлу годиться: відоме, того самого типу, адреси — лише https. */
function settingOk(k, v) {
  if (BK.SKIP.includes(k) || !/^[a-zA-Z]\w{0,40}$/.test(k)) return false;
  if (k === 'home' || k === 'work') return v === null || (isObj(v) && isFinite(v.lat) && isFinite(v.lon) && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180);
  if (/Url$/.test(k)) return typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v) && httpsOk(v.replace(/[{}]/g, ''));   // адреси джерел — лише https
  if (typeof v === 'string' && /:\/\//.test(v) && !/^https:\/\//.test(v)) return false;
  if (settingKeys().includes(k)) {
    const d = defaultOf(k);
    if (d === null || d === undefined) return v === null || typeof v !== 'function';
    if (Array.isArray(d)) return Array.isArray(v);
    return typeof d === typeof v && (typeof v !== 'number' || isFinite(v));
  }
  // інші відомі програмі налаштування (не мають значення за замовчуванням): лише прості значення й невеликі обʼєкти
  if (typeof v === 'boolean' || (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && v.length <= 300)) return true;
  return (isObj(v) || Array.isArray(v)) && JSON.stringify(v).length <= 20000;
}
const mergeById = (a, b) => { const have = new Set((a || []).map(x => x && x.id)); return [...(a || []), ...(b || []).filter(x => isObj(x) && typeof x.id === 'string' && !have.has(x.id))]; };
/** Застосувати файл: налаштування з файлу; списки й архіви — додаємо те, чого в телефоні ще немає. Повертає, що зроблено. */
export async function apply(d) {
  const done = { settings: 0, ls: 0, trips: 0, journeys: 0, calib: false };
  let raw = {}; try { raw = JSON.parse(localStorage.getItem('reis.settings') || '{}') || {}; } catch (_) {}
  for (const [k, v] of Object.entries(d.settings || {})) if (settingOk(k, v)) { raw[k] = v; done.settings++; }
  const info = P.appInfo() || {};
  if (isObj(d.calib) && info.model && d.calib.model === info.model && d.calib.gyroCal != null) { raw.gyroCal = d.calib.gyroCal; raw.gyroAlt = !!d.calib.gyroAlt; done.calib = true; }
  localStorage.setItem('reis.settings', JSON.stringify(raw));
  for (const k of BK.LS) {
    const v = (d.ls || {})[k]; if (typeof v !== 'string') continue;
    let nv; try { nv = JSON.parse(v); } catch (_) { continue; }
    let cur = null; try { cur = JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) {}
    if (Array.isArray(nv) && Array.isArray(cur)) {         // списки: додаємо нове (ті самі місця не дублюємо)
      const key = x => JSON.stringify(x && (x.id != null ? x.id : [x.lat, x.lon, x.label, x.q]));
      const have = new Set(cur.map(key)); nv = [...cur, ...nv.filter(x => !have.has(key(x)))];
    } else if (isObj(nv) && isObj(cur)) nv = { ...cur, ...nv };
    localStorage.setItem(k, JSON.stringify(nv)); done.ls++;
  }
  const kv = d.kv || {};
  if (Array.isArray(kv.trips)) { const cur = await db.get('kv', 'trips'), m = mergeById(Array.isArray(cur) ? cur : [], kv.trips); done.trips = m.length - (Array.isArray(cur) ? cur.length : 0); await db.set('kv', 'trips', m); }
  if (Array.isArray(kv.jrIdx)) {
    const cur = await db.get('kv', 'jrIdx'), list = Array.isArray(cur) ? cur : [], have = new Set(list.map(x => x.id)), add = [];
    for (const m of kv.jrIdx) { if (!isObj(m) || typeof m.id !== 'string' || have.has(m.id)) continue; const pts = kv.jr && kv.jr[m.id]; if (!Array.isArray(pts) || pts.length < 2 || !pts.every(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]))) continue; await db.set('kv', 'jr:' + m.id, pts); add.push(m); }
    if (add.length) await db.set('kv', 'jrIdx', [...add, ...list]);
    done.journeys = add.length;
  }
  for (const k of ['track', 'rough']) { if (kv[k] == null) continue; const cur = await db.get('kv', k); if (cur == null || (Array.isArray(cur) && !cur.length)) await db.set('kv', k, kv[k]); }
  log('info', `перенесення даних: завантажено (налаштувань ${done.settings}, списків ${done.ls}, рейсів ${done.trips}, поїздок ${done.journeys})`);
  bus.emit('backupLoaded', done);
  return done;
}
