// Платформа: один інтерфейс поверх Android-оболонки (window.ReisNative) і звичайного браузера.
import { bus, log, S, uid } from './core.js';
import { ukSpeech } from './ukspeech.js';

const N = window.ReisNative || null;
export const isNative = !!N;

/* Події від оболонки приходять сюди: window.__reis(type, payload) */
const pendingHttp = new Map();
let ttsResolve = null, ttsId = null;
let sttHandler = null;
window.__reis = (type, d) => {
  try {
    if (type === 'loc') bus.emit('gps', d);
    else if (type === 'sens') bus.emit('sens', d);
    else if (type === 'gnss') bus.emit('gnss', d);
    else if (type === 'gnssq') bus.emit('gnssq', d);
    else if (type === 'http') {
      const p = pendingHttp.get(d.id); if (!p) return;
      pendingHttp.delete(d.id); clearTimeout(p.timer);
      if (d.error) p.rej(new Error(d.error)); else p.res({ status: d.status, text: d.body || '' });
    }
    else if (type === 'tts') { if (d.id === ttsId && ttsResolve) { const r = ttsResolve; ttsResolve = null; r(); } }
    else if (type === 'stt') { if (sttHandler) sttHandler(d); }
    // (оболонка №11) модуль OBD — події mod { c, h }, modScan, obdLink ідуть далі як native:… (розбирає obd.js, firmware/PROTOCOL.md)
    else bus.emit('native:' + type, d);
  } catch (e) { log('err', 'native event ' + type + ': ' + e); }
};

/* ---------- геолокація ---------- */
let watchId = null;
export function startLocation() {
  // (п. 17) Місце питаємо лише після згоди водія на екрані першого запуску («Дозволити»); «Не зараз» — не питаємо, доки не торкнеться плашки
  if (!S.onboarded || S.locLater) { log('info', 'місце не питаємо: водій ще не дозволив'); return; }
  if (N) { try { N.startTracking(); } catch (e) { log('err', 'startTracking ' + e); } return; }
  if (!navigator.geolocation || watchId != null) return;
  watchId = navigator.geolocation.watchPosition(p => {
    const c = p.coords;
    bus.emit('gps', {
      lat: c.latitude, lon: c.longitude, acc: c.accuracy || 50,
      spd: c.speed == null || isNaN(c.speed) ? null : c.speed,
      brg: c.heading == null || isNaN(c.heading) ? null : c.heading,
      t: p.timestamp || Date.now(), prov: 'gps'
    });
  }, e => { log('warn', 'geolocation: ' + e.message); bus.emit('gpsError', e.code); },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  startBrowserSensors();
}
export function stopLocation() {
  if (N) { try { N.stopTracking(); } catch (_) {} return; }
  if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
}

/* Датчики в браузері: компас і рівень вібрації (рух/стоянка). В оболонці це робить сервіс. */
let sensorsOn = false;
function startBrowserSensors() {
  if (sensorsOn) return; sensorsOn = true;
  let hdg = null; const win = [];
  const onOri = e => {
    if (e.webkitCompassHeading != null) hdg = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) hdg = (360 - e.alpha) % 360;
  };
  window.addEventListener('deviceorientationabsolute', onOri, true);
  window.addEventListener('deviceorientation', onOri, true);
  window.addEventListener('devicemotion', e => {
    const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
    win.push(Math.hypot(a.x, a.y, a.z)); if (win.length > 100) win.shift();
  });
  setInterval(() => {
    if (win.length < 20 && hdg == null) return;
    let v = null;
    if (win.length >= 20) { const m = win.reduce((s, x) => s + x, 0) / win.length; v = win.reduce((s, x) => s + (x - m) ** 2, 0) / win.length; }
    bus.emit('sens', { hdg, var: v, press: null });
  }, 1000);
}

/* ---------- голос: синтез ---------- */
const langTag = () => S.lang === 'ru' ? 'ru-RU' : 'uk-UA';
export function speak(text) {
  if (!text) return Promise.resolve();
  if (N) {
    return new Promise(res => {
      if (ttsResolve) { const r = ttsResolve; ttsResolve = null; r(); }
      ttsId = uid(); ttsResolve = res;
      // якісний голос читає лише літери: числа, траси, скорочення — словами (системному голосу так теж добре)
      const say = neuralOn() ? ukSpeech(String(text)) : String(text);
      try { N.speak(say, langTag(), S.ttsRate || 1, ttsId); } catch (e) { ttsResolve = null; res(); }
      setTimeout(() => { if (ttsResolve === res) { ttsResolve = null; res(); } }, 4000 + text.length * 120);
    });
  }
  return new Promise(res => {
    const ss = window.speechSynthesis; if (!ss) { res(); return; }
    try {
      ss.cancel();
      const u = new SpeechSynthesisUtterance(String(text));
      u.lang = langTag(); u.rate = S.ttsRate || 1; u.onend = res; u.onerror = res;
      ss.speak(u);
      setTimeout(res, 4000 + text.length * 120);
    } catch (_) { res(); }
  });
}
/* ---------- якісні голоси (оболонка з 1.1.2): пакет моделі в телефоні, системний голос — запасний ---------- */
const neuralOn = () => hasVoices() && (S.ttsVoice || 'system') !== 'system' && S.lang !== 'ru';
export const hasVoices = () => !!(N && typeof N.voiceStatus === 'function');
export function setVoice(pack, sid, lang) { if (hasVoices()) { try { N.setVoice(pack || '', sid | 0, lang || ''); } catch (_) {} } }
export function voiceStatus() { if (hasVoices()) { try { return JSON.parse(N.voiceStatus()); } catch (_) {} } return null; }
export function voiceDownload(pack) { if (hasVoices()) { try { N.voiceDownload(pack); return true; } catch (_) {} } return false; }
export function voiceCancel() { if (hasVoices()) { try { N.voiceCancel(); } catch (_) {} } }
export function voiceDelete(pack) { if (hasVoices()) { try { N.voiceDelete(pack); } catch (_) {} } }
export function stopSpeak() {
  if (N) { try { N.stopSpeak(); } catch (_) {} } else if (window.speechSynthesis) window.speechSynthesis.cancel();
  if (ttsResolve) { const r = ttsResolve; ttsResolve = null; r(); }
}

/* ---------- голос: розпізнавання. Повертає текст або '' ----------
   onInfo (оболонка №10+): { state:'level', v:0…1 } — рівень звуку; { state:'mic', kind, name, how, why } — який мікрофон
   слухає (how: 'own' — програма сама, 'system' — розпізнавач телефона); { state:'hint', code } — підказка водієві. */
let browserRec = null;
export const canListen = () => !!N || !!(window.SpeechRecognition || window.webkitSpeechRecognition);
/** Оболонка вміє вибирати мікрофон (№10, «Рейс» 1.1.38). */
export const micCapable = () => !!(N && typeof N.setMic === 'function');
export function setMic(mode) { if (micCapable()) { try { N.setMic(String(mode || 'auto')); } catch (_) {} } }
export function micInfo() { if (micCapable()) { try { return JSON.parse(N.micInfo()); } catch (_) {} } return null; }
export function micLangDownload() { if (micCapable() && typeof N.micLangDownload === 'function') { try { return !!N.micLangDownload(langTag()); } catch (_) {} } return false; }
export function listen(onPartial, onInfo) {
  return new Promise((res, rej) => {
    if (N) {
      let done = false;
      const finish = (fn, v) => { if (done) return; done = true; sttHandler = null; clearTimeout(guard); fn(v); };
      const guard = setTimeout(() => { try { N.stopListen(); } catch (_) {} finish(res, ''); }, 20000);
      sttHandler = d => {
        if (d.state === 'partial' && onPartial) onPartial(d.text || '');
        else if (d.state === 'final') finish(res, d.text || '');
        else if (d.state === 'error') (d.code === 'nomatch' || d.code === 'timeout') ? finish(res, '') : finish(rej, new Error(d.code || 'stt'));
        else if (onInfo && (d.state === 'level' || d.state === 'mic' || d.state === 'hint')) { try { onInfo(d); } catch (_) {} }
      };
      setMic(S.mic);
      try { N.listen(langTag()); } catch (e) { finish(rej, e); }
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { rej(new Error('nostt')); return; }
    const r = browserRec = new SR(); r.lang = langTag(); r.interimResults = !!onPartial; r.maxAlternatives = 1;
    let text = '';
    r.onresult = e => {
      let s = ''; for (const x of e.results) s += x[0].transcript;
      text = s; if (onPartial) onPartial(s);
    };
    r.onerror = e => { if (e.error === 'no-speech' || e.error === 'aborted') res(''); else rej(new Error(e.error)); };
    r.onend = () => res(text);
    try { r.start(); } catch (e) { rej(e); }
  });
}
export function stopListen() {
  if (N) { try { N.stopListen(); } catch (_) {} if (sttHandler) sttHandler({ state: 'final', text: '' }); }
  else if (browserRec) { try { browserRec.stop(); } catch (_) {} }
}

/* ---------- мережа ----------
   viaNative: запити до сайтів без CORS (Telegram, тривоги) йдуть через оболонку. */
export async function http(url, { method = 'GET', headers = {}, body = null, timeout = 20000, viaNative = false } = {}) {
  if (N && viaNative) {
    return new Promise((res, rej) => {
      const id = uid();
      const timer = setTimeout(() => { pendingHttp.delete(id); rej(new Error('timeout')); }, timeout + 2000);
      pendingHttp.set(id, { res, rej, timer });
      try { N.http(id, method, url, JSON.stringify(headers), body == null ? '' : String(body), timeout); }
      catch (e) { pendingHttp.delete(id); clearTimeout(timer); rej(e); }
    });
  }
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetch(url, { method, headers, body: body == null ? undefined : body, signal: ac.signal });
    return { status: r.status, text: await r.text() };
  } finally { clearTimeout(timer); }
}
export async function getJson(url, opts) {
  const r = await http(url, opts);
  if (r.status < 200 || r.status >= 300) { const e = new Error('HTTP ' + r.status); e.status = r.status; e.body = r.text; throw e; }
  return JSON.parse(r.text);
}

/* ---------- різне ---------- */
let wakeLock = null;
export async function keepAwake(on) {
  if (N) { try { N.keepAwake(!!on); } catch (_) {} return; }
  try {
    if (on && navigator.wakeLock && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (_) {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !N && !wakeLock && S.keepAwake !== false) keepAwake(true); });

export function saveText(name, mime, text) {
  if (N) { try { N.saveFile(name, mime, text); return true; } catch (e) { log('err', 'saveFile ' + e); return false; } }
  try {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return true;
  } catch (e) { return false; }
}
/** (1.1.40) Що можна відкрити з програми: https-сторінки (без логіна й пароля в адресі) і телефон місця «tel:+380…»; (п. 20.1)
 *  http-сторінки — лише коли посилання йде в зовнішній браузер (opts.http): оболонка №11+ відкриває його тільки ACTION_VIEW
 *  з BROWSABLE назовні, браузерна версія — новою вкладкою. javascript:, data:, file:, intent: та інше — ні (адреси «Сайт» беруться
 *  з OpenStreetMap, тобто з чужих рук). */
export function safeUrl(url, opts = {}) {
  const s = String(url == null ? '' : url).trim();
  if (/^tel:\+?\d{3,15}$/.test(s)) return s;
  try { const u = new URL(s); if ((u.protocol === 'https:' || (opts.http && u.protocol === 'http:')) && u.hostname && !u.username && !u.password) return u.href; } catch (_) {}
  return null;
}
/** Чи відкриє оболонка «tel:» і «http://» (№11+; у №10 місток пропускає лише https). Браузерна версія — так. Оболонка №11 каже
 *  про себе в info(): nativeRev ≥ 11, share, files, alertVol. Одна перевірка для дзвінка й сайту (links.js, openUrl). */
export const linksCapable = () => { if (!N) return true; const i = appInfo(); return i.tel === true || i.share === true || (+i.nativeRev || 0) >= 11; };
export function openUrl(url) {
  const u = safeUrl(url, { http: linksCapable() });
  if (!u) { log('warn', 'посилання не відкрито: дозволено лише https, http у зовнішній браузер (оболонка №11) і номер телефона'); return false; }
  if (u.startsWith('tel:')) {
    if (!linksCapable()) return false;                 // стара оболонка дзвінок не відкриє — екран покаже номер текстом
    if (!N) { location.href = u; return true; }
  }
  if (N) { try { N.openUrl(u); return true; } catch (_) { return false; } }
  window.open(u, '_blank', 'noopener'); return true;
}
export function notify(title, text) { if (N) { try { N.postNotice(String(title), String(text)); } catch (_) {} } }
// force — попередження, яке мусить дійти й тоді, коли вібрацію вимкнено в налаштуваннях (низький проїзд попереду, п. 56)
export function vibrate(ms, force = false) { if (S.vibrate === false && !force) return; if (N) { try { N.vibrate(ms); return; } catch (_) {} } if (navigator.vibrate) navigator.vibrate(ms); }
/** (п. 56) Гучність телефона на час важливого попередження (низький проїзд): 1–3 — ступінь (оболонка піднімає гучність, 3 — до найбільшої),
 *  0 — повернути, як було. Уміє оболонка №11 (ReisNative.alertVolume); старіша — повертає false, гучність лишається як є. */
export const alertCapable = () => !!(N && typeof N.alertVolume === 'function');
export function alertVolume(level) { if (alertCapable()) { try { N.alertVolume(level | 0); return true; } catch (_) {} } return false; }
export function appInfo() {
  if (N) { try { return JSON.parse(N.info()); } catch (_) {} }
  return { app: 'web', code: 0, native: false };
}
/** Вікно поверх інших програм (оболонка №8+): чи вміє оболонка, і «потрібне / не потрібне» (повертає, чи телефон це підтримує). */
export const pipCapable = () => !!(N && typeof N.setPip === 'function');
export function setPip(on) { if (pipCapable()) { try { return !!N.setPip(!!on); } catch (_) {} } return false; }
export function openLocationSettings() { if (N && typeof N.openLocationSettings === 'function') { try { N.openLocationSettings(); return true; } catch (_) {} } return false; }
export function openAppSettings() { if (N && typeof N.openAppSettings === 'function') { try { N.openAppSettings(); return true; } catch (_) {} } return false; }
/* ---------- офлайн-карта (лише в застосунку) ---------- */
export const offlineSupported = () => !!N && typeof N.offlineStatus === 'function';
export function offlineStatus() { if (!offlineSupported()) return null; try { return JSON.parse(N.offlineStatus()); } catch (_) { return null; } }
export function offlineCheck() { if (offlineSupported()) { try { N.offlineCheck(); } catch (_) {} } }
export function offlineDownload(wifiOnly) { if (offlineSupported()) { try { N.offlineDownload(!!wifiOnly); return true; } catch (_) {} } return false; }
export function offlineCancel() { if (offlineSupported()) { try { N.offlineCancel(); } catch (_) {} } }
export function offlineDelete() { if (offlineSupported()) { try { N.offlineDelete(); } catch (_) {} } }
export function checkUpdate() { if (N) { try { N.checkUpdate(); return true; } catch (_) {} } return false; }
export const canReloadUi = () => !!(N && typeof N.reloadUi === 'function');
/** Перезавантажити інтерфейс на щойно встановлену версію (оболонка з 1.0.9). */
export function reloadUi() { if (N && typeof N.reloadUi === 'function') { try { N.reloadUi(); return true; } catch (_) {} } return false; }
export function applyWebUpdate() { if (N) { try { N.applyWebUpdate(); return true; } catch (_) {} } return false; }
export function installApk() { if (N) { try { N.installApk(); return true; } catch (_) {} } return false; }
/** Запасний шлях оновлення — reis.apk браузером (оболонка з 1.1.1; старіші й так відкривають браузер в installApk). */
export function apkInBrowser() { if (N) { try { if (typeof N.apkInBrowser === 'function') N.apkInBrowser(); else N.installApk(); return true; } catch (_) {} } return false; }
export function nativeReady() { if (N) { try { N.ready(); } catch (_) {} } }

/* ---------- (оболонка №11) модуль OBD по Bluetooth ----------
   Методи оболонки й події — firmware/PROTOCOL.md («Що бачить веб-частина»): N.modScan() (лише кнопкою; дозвіл Bluetooth —
   тут), modStop(), modConnect(id) (без запиту дозволу), modForget(), modWrite(hex), modOta(hex), modRecord(on); події
   mod { c, h: hex }, modScan { state, list, msg }, obdLink { state, dev, msg } — їх веде obd.js. */
export const modCapable = () => !!(N && typeof N.modScan === 'function');
export const online = () => navigator.onLine !== false;
