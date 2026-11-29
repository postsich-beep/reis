// (1.1.33) Модуль OBD: показання машини з її власної мережі — лише прийом.
// Вантажівки Євро 5 / Євро 6 усіх європейських марок передають у свою мережу стандартні повідомлення SAE J1939 (на них же
// побудований інтерфейс FMS для тахографів і GPS-трекерів). Модуль у роз'ємі слухає ці повідомлення й передає їх у телефон;
// тут ми їх розшифровуємо. У машину не надсилається нічого.
// Звідки кадри: оболонка (Android) викликає window.__reis('obd', { id, d }) — id — 29-бітний ідентифікатор CAN (числом або
// шістнадцятковим рядком), d — 8 байтів (рядок «0A1B…» чи масив); або пачкою: { f: [[id, d], …] }. Стан зв'язку —
// window.__reis('obdLink', { state: 'search' | 'ok' | 'lost' | 'err', dev: 'назва модуля', msg }).
// (54) Свій модуль «Рейс» (firmware/, протокол Bluetooth v1 — firmware/PROTOCOL.md): оболонка №11 передає сповіщення модуля
// як є — window.__reis('mod', { c: 'can' | 'stat' | 'imu' | 'info' | 'wifi' | 'ota', h: 'hex' або ['hex', …] }); розбір —
// тут, у веб-частині: новий параметр шини додається оновленням веб-частини, без нового APK. Пошук модуля — лише кнопкою
// «Знайти модуль» (N.modScan): запит дозволу Bluetooth бачить тільки той, хто шукає модуль; результати —
// window.__reis('modScan', { state: 'scan' | 'done' | 'err', list: [{ id, name, rssi }], msg }).
import { bus, log, S } from './core.js';
import { t } from './i18n.js';

// чи вміє оболонка підключати модуль (Bluetooth): оболонка №11 (п. 40) — N.modScan / modStop / modConnect / modForget / modWrite
const nat = () => window.ReisNative || null;
export const supported = () => { const n = nat(); return !!(n && typeof n.modScan === 'function'); };

// (1.1.35, Олексій) Логіка: модуль «апріорі вимкнений», доки пристрій зчитування не підключено, — перемикач неактивний. Пристрій
// підключився (про це каже оболонка) — модуль умикається сам, і тоді перемикачем його можна вимкнути чи ввімкнути знову.
// conn — пристрій зчитування підключено (оболонка бачить модуль); link: 'none' — пристрою немає; 'conn' — підключено, показань ще
// немає; 'ok' — показання йдуть; 'lost' — пристрій є, але показань немає понад 5 с
export const st = { conn: false, link: 'none', dev: '', msg: '', last: 0, frames: 0, vals: {}, demo: false,
  // (54) пошук модуля: scan — 'idle' | 'scan' | 'done' | 'err'; found — знайдені модулі [{ id, name, rssi }]
  scan: 'idle', found: [], linkState: 'none',
  // (54) що каже сам модуль: info — INFO (прошивка, плата), mod — останній STAT (шина, вольти, датчик), imu — секундна зведена
  // датчика (як sens телефона), wifi — останній скан, ota — стан оновлення; pk — пакетів прийнято, lost — втрачено (за номерами)
  info: null, mod: null, imu: null, wifi: null, ota: null, pk: 0, lost: 0, canAt: 0, src: {} };
const STALE = 5000;

/* ---------- розшифровка J1939 ---------- */
// PGN з 29-бітного ідентифікатора: пріоритет(3) · EDP · DP · PF(8) · PS(8) · SA(8); PF < 240 — PS це адреса, а не частина PGN
export function pgnOf(id) { let p = (id >>> 8) & 0x3FFFF; if (((p >> 8) & 0xFF) < 240) p &= 0x3FF00; return p; }
// значення «немає» за J1939: 1 байт ≥ 0xFB, 2 байти ≥ 0xFB00, 4 байти ≥ 0xFB000000; 2-бітне поле: 2 — помилка, 3 — немає
const u8 = (b, i) => b[i] >= 0xFB ? null : b[i];
const u16 = (b, i) => { const v = b[i] | (b[i + 1] << 8); return v >= 0xFB00 ? null : v; };
const u32 = (b, i) => { const v = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 16777216; return v >= 0xFB000000 ? null : v; };
const bits2 = (b, i, sh) => { const v = (b[i] >> sh) & 3; return v >= 2 ? null : v; };
const lin = (v, k, o = 0) => v == null ? null : v * k + o;
const DEG = 180 / Math.PI;

// Показання за групами. pgn — повідомлення J1939 (назва — для довідки), f — як дістати значення з 8 байтів.
// Підібрано «по темі» навігатора: рух, стійкість, керування, паливо, стан машини. Даних про водія (картка тахографа) не беремо.
export const PARAMS = [
  // рух
  { k: 'speedW', g: 'move', pgn: 0xFEF1, n: 'CCVS1', u: 'kmh', f: b => lin(u16(b, 1), 1 / 256) },
  { k: 'speedT', g: 'move', pgn: 0xFE6C, n: 'TCO1', u: 'kmh', f: b => lin(u16(b, 6), 1 / 256) },
  { k: 'rpm', g: 'move', pgn: 0xF004, n: 'EEC1', u: 'rpm', f: b => lin(u16(b, 3), 0.125) },
  { k: 'gear', g: 'move', pgn: 0xF005, n: 'ETC2', u: 'gear', f: b => lin(u8(b, 3), 1, -125) },
  { k: 'dist', g: 'move', pgn: 0xFEC1, n: 'VDHR', u: 'km', f: b => lin(u32(b, 0), 0.005) },
  // стійкість
  { k: 'steer', g: 'stab', pgn: 0xF009, n: 'VDC2', u: 'deg', f: b => lin(lin(u16(b, 0), 1 / 1024, -31.374), DEG) },
  { k: 'yaw', g: 'stab', pgn: 0xF009, n: 'VDC2', u: 'degs', f: b => lin(lin(u16(b, 3), 1 / 8192, -3.92), DEG) },
  { k: 'latAcc', g: 'stab', pgn: 0xF009, n: 'VDC2', u: 'ms2', f: b => lin(u16(b, 5), 1 / 2048, -15.687) },
  { k: 'lonAcc', g: 'stab', pgn: 0xF009, n: 'VDC2', u: 'ms2', f: b => lin(u8(b, 7), 0.1, -12.5) },
  { k: 'abs', g: 'stab', pgn: 0xF001, n: 'EBC1', u: 'act', f: b => bits2(b, 0, 4) },
  { k: 'asr', g: 'stab', pgn: 0xF001, n: 'EBC1', u: 'act', f: b => bits2(b, 0, 0) },
  { k: 'axle', g: 'stab', pgn: 0xFEBF, n: 'EBC2', u: 'kmh', f: b => lin(u16(b, 0), 1 / 256) },
  // керування
  { k: 'brake', g: 'drive', pgn: 0xF001, n: 'EBC1', u: 'pct', f: b => lin(u8(b, 1), 0.4) },
  { k: 'accel', g: 'drive', pgn: 0xF003, n: 'EEC2', u: 'pct', f: b => lin(u8(b, 1), 0.4) },
  { k: 'cruise', g: 'drive', pgn: 0xFEF1, n: 'CCVS1', u: 'onoff', f: b => bits2(b, 3, 0) },
  { k: 'park', g: 'drive', pgn: 0xFEF1, n: 'CCVS1', u: 'onoff', f: b => bits2(b, 0, 2) },
  // паливо
  { k: 'fuelRate', g: 'fuel', pgn: 0xFEF2, n: 'LFE', u: 'lh', f: b => lin(u16(b, 0), 0.05) },
  { k: 'fuelLvl', g: 'fuel', pgn: 0xFEFC, n: 'DD', u: 'pct', f: b => lin(u8(b, 1), 0.4) },
  { k: 'adblue', g: 'fuel', pgn: 0xFE56, n: 'AT1T1I', u: 'pct', f: b => lin(u8(b, 0), 0.4) },
  { k: 'fuelTot', g: 'fuel', pgn: 0xFEE9, n: 'LFC', u: 'l', f: b => lin(u32(b, 4), 0.5) },
  // стан машини
  { k: 'cool', g: 'eng', pgn: 0xFEEE, n: 'ET1', u: 'c', f: b => lin(u8(b, 0), 1, -40) },
  { k: 'amb', g: 'eng', pgn: 0xFEF5, n: 'AMB', u: 'c', f: b => lin(u16(b, 3), 0.03125, -273) },
  { k: 'batt', g: 'eng', pgn: 0xFEF7, n: 'VEP1', u: 'v', f: b => lin(u16(b, 4), 0.05) },
  { k: 'hours', g: 'eng', pgn: 0xFEE5, n: 'HOURS', u: 'h', f: b => lin(u32(b, 0), 0.05) }
];
export const GROUPS = ['move', 'stab', 'drive', 'fuel', 'eng'];
const BY_PGN = new Map();
for (const p of PARAMS) { if (!BY_PGN.has(p.pgn)) BY_PGN.set(p.pgn, []); BY_PGN.get(p.pgn).push(p); }

const hexBytes = d => Array.isArray(d) ? d.map(x => x & 0xFF) : String(d || '').replace(/[^0-9a-f]/gi, '').match(/../g)?.map(h => parseInt(h, 16)) || [];
/** Один кадр CAN → оновлені показання. Повертає кількість розпізнаних значень.
 *  (54) Один PGN буває від кількох блоків (адреса джерела — молодший байт ідентифікатора): напр., CCVS1 від двигуна (0x00) і
 *  від панелі приладів (0x17) з різним числом — рядок «блимав». Тепер показання тримається за одним джерелом: за меншою
 *  адресою (у J1939 це основний блок: двигун 00, коробка 03, гальма 0B; панель 17 і тахограф EE — далі); інше джерело
 *  береться, лише коли це замовкло (понад 5 с). */
export function feed(id, data, now = Date.now()) {
  const n = typeof id === 'string' ? parseInt(id.replace(/^0x/i, ''), 16) : +id;
  if (!Number.isFinite(n)) return 0;
  const pgn = pgnOf(n), sa = n & 0xFF, src = st.src[pgn] || (st.src[pgn] = {}); src[sa] = (src[sa] || 0) + 1;
  const list = BY_PGN.get(pgn); if (!list) return 0;
  const b = hexBytes(data); if (b.length < 8) return 0;
  let k = 0;
  for (const p of list) {
    const old = st.vals[p.k]; if (old && old.sa != null && sa > old.sa && now - old.t < STALE) continue;   // інше (старше за адресою) джерело, а своє ще свіже
    let v = null; try { v = p.f(b); } catch (_) {} if (v != null && Number.isFinite(v)) { st.vals[p.k] = { v, t: now, sa }; k++; }
  }
  if (k) { st.last = now; st.frames++; }
  return k;
}
export const fresh = (k, now = Date.now()) => { const x = st.vals[k]; return x && now - x.t < STALE ? x.v : null; };
/** (п. 39) Швидкість фури з шини — для ведення без GPS і спідометра: { kmh, src: 'T' (тахограф, TCO1) | 'W' (колеса, CCVS1), age } або null.
 *  Тахограф — першим (його повіряють), колеса — запасом. Не беремо «приклад» (ні з вікна модуля, ні режим «приклад» самого модуля)
 *  і показання, старші за 3 с (модуль шле пачку кадрів кожні 100 мс): швидкість, що «застигла» на 5 с, у «стоп-поїхали» зашкодила б більше, ніж допомогла. */
export function busSpeed(now = Date.now(), maxAge = 3000) {
  if (st.demo || modDemo(now)) return null;
  for (const [k, src] of [['speedT', 'T'], ['speedW', 'W']]) {
    const x = st.vals[k]; if (!x || !Number.isFinite(x.v) || x.v < 0 || x.v > 200) continue;
    const age = now - x.t; if (age >= 0 && age <= maxAge) return { kmh: x.v, src, age };
  }
  return null;
}
export const freshCount = (now = Date.now()) => Object.keys(st.vals).filter(k => fresh(k, now) != null).length;

/* ---------- як показати ---------- */
const nf = (v, d = 0) => v.toLocaleString('uk-UA', { minimumFractionDigits: d, maximumFractionDigits: d });
export function fmt(p, v) {
  if (v == null) return '—';
  switch (p.u) {
    case 'kmh': return nf(v, 0) + ' ' + t('obdU_kmh');
    case 'rpm': return nf(Math.round(v / 10) * 10, 0) + ' ' + t('obdU_rpm');
    case 'gear': return v === 0 ? 'N' : v < 0 ? 'R' + (v === -1 ? '' : -v) : String(v);
    case 'km': return nf(v, v < 100 ? 2 : 1) + ' ' + t('obdU_km');
    case 'deg': return nf(v, 0) + '°';
    case 'degs': return nf(v, 1) + ' °/' + t('obdU_s');
    case 'ms2': return nf(v, 2) + ' ' + t('obdU_ms2');
    case 'act': return t(v ? 'obdAct' : 'obdIdle');
    case 'onoff': return t(v ? 'obdOn' : 'obdOff');
    case 'pct': return nf(v, 0) + ' %';
    case 'lh': return nf(v, 1) + ' ' + t('obdU_lh');
    case 'l': return nf(v, 0) + ' ' + t('obdU_l');
    case 'c': return nf(v, 0) + ' °C';
    case 'v': return nf(v, 1) + ' ' + t('obdU_v');
    case 'h': return nf(v, 0) + ' ' + t('obdU_h');
    default: return nf(v, 1);
  }
}

/* ---------- увімкнути / вимкнути ---------- */
let emitT = 0, emitQ = false, watchT = 0;
function emit() { if (emitT) { emitQ = true; return; } bus.emit('obd', st); emitT = setTimeout(() => { emitT = 0; if (emitQ) { emitQ = false; emit(); } }, 250); }
// Перемикач: діє лише коли пристрій підключено. Вимкнули — показання не беремо й не показуємо (пристрій лишається підключеним).
export function setOn(on) {
  if (!st.conn) return false;
  S.obd = !!on; st.demo = false;
  if (!on) { st.vals = {}; st.last = 0; st.link = 'conn'; }
  log('info', 'модуль OBD: ' + (on ? 'увімкнено' : 'вимкнено'));
  emit(); return true;
}
// увімкнено = пристрій підключено й водій його не вимкнув (за замовчуванням — увімкнено, щойно підключився)
export const isOn = () => st.conn && S.obd !== false;
// показання йдуть просто зараз
export const linkOk = () => isOn() && st.link === 'ok' && Date.now() - st.last < STALE;

// Приклад показань (як виглядатиме з модулем): чесно позначений «приклад», зникає з першим справжнім кадром чи з закриттям вікна
const DEMO = [
  ['18FEF100', '00 80 55 00 00 00 00 00'],          // 85,5 км/год за колесами
  ['0CFE6CEE', '00 00 00 00 00 00 40 55'],          // 85,25 км/год за тахографом
  ['0CF00400', 'F0 7D 82 30 2A 00 F0 7D'],          // 1350 об/хв
  ['18F00503', '89 00 00 8F 00 00 00 00'],          // передача 18
  ['18FEC1EE', '40 9F 5A 03 10 27 00 00'],          // ≈ 281 351 км
  ['18F0090B', '24 7D 00 5A 7D 5C 7D 7F'],          // кермо, поворот, прискорення
  ['18F0010B', '00 00 00 00 00 00 00 00'],          // ABS і ASR не працюють, гальмо 0 %
  ['0CF00300', '00 50 00 00 00 00 00 00'],          // газ 32 %
  ['18FEF200', '8C 02 00 00 00 00 00 00'],          // 32,6 л/год
  ['18FEFC17', 'FF A6 00 00 00 00 00 00'],          // паливо 66 %
  ['18FE5600', 'BE 00 00 00 00 00 00 00'],          // AdBlue 76 %
  ['18FEE900', '00 00 00 00 A0 F0 1A 00'],          // всього витрачено
  ['18FEEE00', '7D 00 00 00 00 00 00 00'],          // 85 °C
  ['18FEF500', '00 00 00 C0 24 00 00 00'],          // повітря +20 °C
  ['18FEF700', '00 00 00 00 30 02 00 00'],          // 28 В
  ['18FEE500', 'A0 86 01 00 00 00 00 00']           // 5000 мотогодин
];
export function demo(on) {
  st.demo = !!on;
  if (on) { const now = Date.now(); for (const [id, d] of DEMO) feed(id, d, now + 3600e3); }      // «приклад» не старіє, поки вікно відкрите
  else { st.vals = {}; st.last = 0; }
  emit();
}

/* ---------- (54) протокол Bluetooth v1 свого модуля (firmware/PROTOCOL.md) ----------
   Кожне сповіщення модуля — пакет: [тип u8][номер u8][t0 u32 — мс від увімкнення модуля], далі — своє для кожного типу.
   Усі числа — молодшим байтом уперед. Номер — окремий лічильник для кожного типу: пропуск номера = втрачений пакет. */
export const PKT = { CAN: 1, IMU: 2, STAT: 3, INFO: 4, WIFI: 5, OTA: 6 };
export const CAP = { CAN: 1, IMU: 2, VBAT: 4, WIFI: 8, SD: 16, GPS: 32, TXWIRE: 64, OTA: 128 };
export const FL = { DEMO: 1, ACK: 2, USB: 4, CHARGING: 8, SIM: 16, OTA: 32, WIFI: 64, SYS24: 128 };
export const BUS = ['try', 'locked', 'silent', 'errors'];          // STAT.can_state (rc_ab_state_t у прошивці)
const le16 = (b, o) => b[o] | (b[o + 1] << 8), le32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216;
const s16 = (b, o) => { const v = le16(b, o); return v >= 0x8000 ? v - 0x10000 : v; }, s32 = (b, o) => le32(b, o) | 0;
/** Розібрати один пакет (масив байтів). null — не пакет протоколу v1. */
export function parsePkt(b) {
  if (!b || b.length < 6) return null;
  const type = b[0], seq = b[1], t0 = le32(b, 2), out = { type, seq, t0 };
  if (type === PKT.CAN) {
    const fr = []; let o = 6, t = t0;
    while (o + 6 <= b.length) { const dlc = b[o + 5]; if (dlc > 8 || o + 6 + dlc > b.length) break; t += b[o]; const raw = le32(b, o + 1);
      fr.push({ t, id: raw & 0x1FFFFFFF, ext: raw >= 0x80000000, d: b.slice(o + 6, o + 6 + dlc) }); o += 6 + dlc; }
    out.frames = fr; return out;
  }
  if (type === PKT.STAT && b.length >= 38) return Object.assign(out, { caps: le16(b, 6), bus: BUS[b[8]] || 'try', kbps: le16(b, 9), v: le16(b, 11) / 1000,
    rx: le32(b, 13), passed: le32(b, 17), err: le32(b, 21), missed: le32(b, 25), flags: b[29], reset: b[30], heap: le16(b, 31), drop: le16(b, 33),
    sleep: le16(b, 35) === 0xFFFF ? null : le16(b, 35), filter: b[37] });
  if (type === PKT.INFO && b.length >= 20) { let name = ''; for (let i = 20; i < Math.min(b.length, 36) && b[i]; i++) name += String.fromCharCode(b[i]);
    return Object.assign(out, { proto: b[6], hw: b[7], fw: b[8] + '.' + b[9] + '.' + b[10], git: le32(b, 11).toString(16), caps: le16(b, 15), imuWho: b[17], role: b[18], ack: b[19], name }); }
  // IMU — у тих самих одиницях, що й sens телефона (NavService.kt): a, s — м/с²; w — рад/с; dt — с; wp — рад/с; yaw — градуси за годинниковою
  if (type === PKT.IMU && b.length >= 42) return Object.assign(out, { dt: le16(b, 6) / 1000, n: le16(b, 8),
    a: [0, 1, 2].map(i => s16(b, 10 + 2 * i) / 1000), s: [0, 1, 2].map(i => le16(b, 16 + 2 * i) / 1000), w: [0, 1, 2].map(i => s32(b, 22 + 4 * i) / 1e6),
    wp: le16(b, 34) / 1000, yaw: s32(b, 36) / 100, temp: s16(b, 40) / 100 });
  if (type === PKT.WIFI && b.length >= 8) { const ap = []; for (let o = 8; o + 8 <= b.length; o += 8) ap.push({ b: Array.from(b.slice(o, o + 6), x => x.toString(16).padStart(2, '0')).join(':'), r: b[o + 6] >= 128 ? b[o + 6] - 256 : b[o + 6], ch: b[o + 7] });
    return Object.assign(out, { scan: b[6], last: !!(b[7] & 1), ap }); }
  if (type === PKT.OTA && b.length >= 16) return Object.assign(out, { state: ['idle', 'recv', 'done', 'err'][b[6]] || 'err', err: b[7], got: le32(b, 8), size: le32(b, 12) });
  return null;
}
const lastSeq = {}; let wifiAcc = null;
function seqCheck(type, seq) {
  const p = lastSeq[type]; lastSeq[type] = seq; if (p == null) return;
  const gap = (seq - p - 1) & 255; if (gap > 0 && gap < 128) st.lost += gap;               // пропуск номера — пакети загубились по дорозі
}
/** Сповіщення модуля від оболонки: { c: назва характеристики, h: hex або масив hex }. Повертає кількість розібраних пакетів. */
export function onMod(d, now = Date.now()) {
  if (!d) return 0;
  const list = Array.isArray(d.h) ? d.h : [d.h]; let n = 0, fed = false;
  if (!st.conn) { st.conn = true; st.link = 'conn'; st.linkState = 'conn'; }                  // пакети йдуть — отже, модуль підключено
  for (const h of list) {
    const p = parsePkt(hexBytes(h)); if (!p) continue; n++; st.pk++;
    if (p.type !== PKT.INFO) seqCheck(p.type, p.seq);
    if (p.type === PKT.CAN) {
      st.canAt = now; if (!isOn() || !p.frames.length) continue;                             // вимкнено водієм — показань не беремо
      if (st.demo) { st.demo = false; st.vals = {}; }
      const tl = p.frames[p.frames.length - 1].t;
      for (const f of p.frames) feed(f.id, f.d, now - Math.max(0, tl - f.t)); fed = true;
    } else if (p.type === PKT.STAT) { p.at = now; st.mod = p; }
    else if (p.type === PKT.INFO) { st.info = p; if (p.name && !st.dev) st.dev = p.name; }
    else if (p.type === PKT.IMU) { p.at = now; st.imu = p; bus.emit('modSens', p); }         // для ведення без GPS (п. 39)
    else if (p.type === PKT.WIFI) { if (!wifiAcc || wifiAcc.scan !== p.scan) wifiAcc = { scan: p.scan, ap: [] }; wifiAcc.ap.push(...p.ap);
      if (p.last) { st.wifi = { scan: p.scan, ap: wifiAcc.ap, at: now }; wifiAcc = null; bus.emit('modWifi', st.wifi); } }
    else if (p.type === PKT.OTA) st.ota = p;
  }
  if (fed && st.link !== 'ok' && st.last) st.link = 'ok';
  emit(); return n;
}
const fresh2 = (x, now = Date.now()) => x && now - x.at < STALE ? x : null;
/** Що каже шина (за STAT модуля чи за самими кадрами): 'ok' — знайомі показання йдуть; 'alive' — шина працює, але знайомих
 *  показань немає; 'silent' — шина мовчить; 'errors' — лише помилки; 'try' — модуль шукає швидкість; null — модуль цього не каже. */
export function busState(now = Date.now()) {
  if (linkOk()) return 'ok';
  const m = fresh2(st.mod, now);
  if (m) { if (m.bus === 'locked') return now - st.canAt < STALE || m.rx > 0 ? 'alive' : 'silent'; return m.bus; }
  return now - st.canAt < STALE ? 'alive' : null;                                              // кадри йдуть, але жоден не знайомий
}
/** Рядок стану модуля: «шина 250 кбіт/с · 27,8 В · датчик руху · прошивка 0.1.0» (порожньо — модуль про себе нічого не сказав). */
export function statusLine(now = Date.now()) {
  const m = fresh2(st.mod, now), i = st.info, out = []; if (!m && !i) return '';
  if (m) {
    out.push(m.bus === 'locked' ? t('obdLnBus', m.kbps) : m.caps & CAP.CAN || m.bus !== 'silent' ? t('obdLnBus_' + m.bus) : t('obdLnNoBus'));
    if (m.caps & CAP.VBAT) out.push(nf(m.v, 1) + ' ' + t('obdU_v')); else if (m.flags & FL.USB) out.push(t('obdLnUsb'));
    if (m.caps & CAP.IMU) out.push(t('obdLnImu'));
  }
  if (i) out.push(t('obdLnFw', i.fw));
  if (st.lost) out.push(t('obdLnLost', st.lost));
  return out.join(' · ');
}
export const modDemo = (now = Date.now()) => { const m = fresh2(st.mod, now); return !!(m && m.flags & FL.DEMO); };
export const modSim = () => !!(st.info && st.info.role === 1);

/* ---------- (54) пошук модуля — лише за кнопкою ---------- */
const call = (fn, ...a) => { const n = nat(); if (!n || typeof n[fn] !== 'function') return false; try { n[fn](...a); return true; } catch (e) { st.msg = String(e && e.message || e); return false; } };
export function scan() { if (!supported()) return false; st.scan = 'scan'; st.found = []; st.msg = ''; emit(); return call('modScan'); }
export function scanStop() { call('modStop'); if (st.scan === 'scan') st.scan = st.found.length ? 'done' : 'idle'; emit(); }
/** Підключитись до знайденого модуля й запам'ятати його (наступного запуску оболонка під'єднається сама, без пошуку). */
export function connect(id) {
  const m = st.found.find(x => x.id === id) || { id, name: id };
  S.obdDev = { id: m.id, name: m.name || m.id }; st.dev = S.obdDev.name; st.scan = 'idle'; st.linkState = 'search';
  call('modStop'); call('modConnect', m.id); emit(); return true;
}
/** Забути модуль: від'єднатись і більше не підключатись самим. */
export function forget() {
  call('modForget'); S.obdDev = null; st.conn = false; st.link = 'none'; st.linkState = 'none'; st.dev = ''; st.msg = ''; st.vals = {}; st.last = 0;
  st.info = st.mod = st.imu = st.wifi = st.ota = null; st.lost = 0; st.src = {}; for (const k in lastSeq) delete lastSeq[k];
  log('info', 'модуль OBD: забуто'); emit(); return true;
}
export const remembered = () => S.obdDev && S.obdDev.id ? S.obdDev : null;
/** Команда модулю (CTRL), hex — напр., '0501' «приклад з модуля». */
export function modCmd(hex) { return call('modWrite', String(hex)); }

export function init() {
  bus.on('native:obd', d => {
    if (!d) return;
    if (!st.conn) { st.conn = true; st.link = 'conn'; }               // кадри йдуть — отже, пристрій підключено
    if (!isOn()) { emit(); return; }                                   // вимкнено водієм — показань не беремо
    if (st.demo) { st.demo = false; st.vals = {}; }
    const now = Date.now(); st.canAt = now;
    if (Array.isArray(d.f)) for (const [id, x] of d.f) feed(id, x, now); else feed(d.id, d.d, now);
    if (st.link !== 'ok' && st.last) st.link = 'ok';
    emit();
  });
  bus.on('native:mod', d => { try { onMod(d); } catch (e) { log('err', 'mod: ' + e); } });
  bus.on('native:modScan', d => {
    if (!d) return;
    if (Array.isArray(d.list)) st.found = d.list.filter(x => x && x.id).map(x => ({ id: String(x.id), name: String(x.name || x.id), rssi: x.rssi == null ? null : +x.rssi })).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
    st.scan = d.state === 'scan' ? 'scan' : d.state === 'err' ? 'err' : 'done'; st.msg = d.msg || (d.state === 'err' ? st.msg : '');
    emit();
  });
  // стан від оболонки: 'ok' / 'conn' / 'lost' — пристрій підключено; 'search' — підключаюсь; 'none' / 'off' / 'err' — пристрою немає
  bus.on('native:obdLink', d => {
    if (!d) return;
    const was = st.conn; st.conn = d.state === 'ok' || d.state === 'conn' || d.state === 'lost'; st.linkState = d.state || 'none';
    st.dev = d.dev || (st.conn || d.state === 'search' ? st.dev : ''); st.msg = d.msg || '';
    if (!st.conn) { st.link = 'none'; st.vals = {}; st.last = 0; st.mod = null; st.imu = null; for (const k in lastSeq) delete lastSeq[k]; }
    else if (!was || st.link === 'none') st.link = 'conn';
    if (st.conn !== was) log('info', 'пристрій зчитування OBD: ' + (st.conn ? 'підключено' + (st.dev ? ' (' + st.dev + ')' : '') : 'відключено'));
    emit();
  });
  // показань давно немає — «показань немає» (повертається сам, щойно кадри підуть)
  clearInterval(watchT);
  watchT = setInterval(() => { if (st.link === 'ok' && Date.now() - st.last > STALE) { st.link = 'lost'; emit(); } }, 1000);
  // (54) Модуль шукаємо ЛИШЕ кнопкою «Знайти модуль» — інакше з Bluetooth-оболонкою запит дозволу побачив би кожен, у кого модуля
  // немає. Запам'ятали модуль раніше — просимо оболонку під'єднатись до нього (без пошуку й без нового запиту дозволу).
  const r = remembered();
  if (r && supported()) { st.dev = r.name; st.linkState = 'search'; call('modConnect', r.id); }
}
