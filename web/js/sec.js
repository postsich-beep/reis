// (1.1.42) Закритий канал групи: шифрування й псевдоніми (WebCrypto, без сторонніх бібліотек).
//   • «Код групи» (S.repKey) знають лише свої телефони. З нього виходять ім'я каналу на ntfy.sh і ключ AES-GCM — обидва
//     через PBKDF2-SHA-256 (150 000 кроків, різні «солі»): навіть власник сервера ntfy, що бачить імена каналів, не підбере
//     короткий код швидким перебором SHA-256. Хто не знає коду, не прочитає й не підробить повідомлення.
//   • Замість постійного номера телефона в повідомленні — псевдонім на кожну позначку: HMAC(секрет телефона, id позначки).
//     Той самий телефон на тій самій позначці — той самий псевдонім (один голос), різні позначки одного телефона не звʼязати.
//   • Секрет телефона (32 випадкові байти) лежить лише в цьому телефоні («reis.sec»), у файл перенесення даних не йде.
const enc = new TextEncoder(), dec = new TextDecoder();
export const CODE_MIN = 8;
const SEC_LS = 'reis.sec', TOPIC_SALT = 'reis.topic.v2', KEY_SALT = 'reis.rep.key.v2', KDF_ITER = 150000;

export function b64u(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  const r = atob(s), out = new Uint8Array(r.length); for (let i = 0; i < r.length; i++) out[i] = r.charCodeAt(i); return out;
}
const hex = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
export const subtleOk = () => !!(globalThis.crypto && crypto.subtle && crypto.getRandomValues);
/** Код, як його ввели на різних телефонах: без пробілів, малими літерами (клавіатура сама ставить велику першу). */
export const normCode = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export const codeOk = s => normCode(s).length >= CODE_MIN;
/** Новий код групи: 16 знаків без схожих літер (0/о, 1/l), чотирма групами — щоб легко продиктувати. */
export function newCode() {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789', b = new Uint8Array(16); crypto.getRandomValues(b);
  let s = ''; for (let i = 0; i < 16; i++) { if (i && i % 4 === 0) s += '-'; s += A[b[i] % A.length]; }
  return s;
}
export async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }

/* ---------- ключі групи ---------- */
const kcache = new Map();
/** { topic, key, code } для коду групи (обчислюється раз на код; PBKDF2 на старому телефоні — частка секунди). */
export function groupKeys(code) {
  const c = normCode(code);
  if (!kcache.has(c)) kcache.set(c, (async () => {
    const base = await crypto.subtle.importKey('raw', enc.encode(c), 'PBKDF2', false, ['deriveKey', 'deriveBits']);
    const tb = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(TOPIC_SALT), iterations: KDF_ITER, hash: 'SHA-256' }, base, 128);
    const topic = 'reis2' + hex(tb);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: enc.encode(KEY_SALT), iterations: KDF_ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { topic, key, code: c };
  })());
  const p = kcache.get(c); p.catch(() => kcache.delete(c));
  return p;
}
/** Зашифрувати обʼєкт: '{"v":2,"iv":…,"d":…}'. Імʼя каналу — додаткові дані: перекласти повідомлення в інший канал не вийде. */
export async function seal(k, obj) {
  const iv = new Uint8Array(12); crypto.getRandomValues(iv);
  const d = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(k.topic) }, k.key, enc.encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 2, iv: b64u(iv), d: b64u(d) });
}
/** Розшифрувати текст повідомлення з каналу. Чуже, зіпсоване, старого формату — null. */
export async function open(k, text) {
  let m; try { m = typeof text === 'string' ? JSON.parse(text) : text; } catch (_) { return null; }
  if (!m || m.v !== 2 || typeof m.iv !== 'string' || typeof m.d !== 'string' || m.d.length > 8000) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(m.iv), additionalData: enc.encode(k.topic) }, k.key, unb64u(m.d));
    const o = JSON.parse(dec.decode(pt));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch (_) { return null; }
}

/* ---------- секрет телефона і псевдоніми ---------- */
let hkey = null;
function phoneSecret() {
  let s = ''; try { s = localStorage.getItem(SEC_LS) || ''; } catch (_) {}
  if (!/^[\w-]{40,}$/.test(s)) { const b = new Uint8Array(32); crypto.getRandomValues(b); s = b64u(b); try { localStorage.setItem(SEC_LS, s); } catch (_) {} }
  return s;
}
function hmacKey() {
  if (!hkey) hkey = crypto.subtle.importKey('raw', unb64u(phoneSecret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hkey;
}
/** Псевдонім цього телефона для рядка s (id позначки, «відрізок + місяць»): 16 знаків, з нього не видно телефона. */
export async function pseud(s) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(), enc.encode(String(s)));
  return b64u(new Uint8Array(sig).slice(0, 12));
}
