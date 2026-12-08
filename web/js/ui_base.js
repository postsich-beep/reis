// Спільне для екранів: іконки, панелі, спливаючі сповіщення.
import { bus, S, esc } from './core.js';

export const $ = id => document.getElementById(id);

/* Прозорість плашок: непрозорість легких плашок (кнопки, швидкість, низ) і похідні для панелей,
   картки маневру і кольорової шторки. Значення — у змінних CSS, див. кінець app.css. */
export const GLASS = { low: 0.82, mid: 0.6, high: 0.4, max: 0.22 };
export function applyGlass() {
  const a = GLASS[S.glass] ?? GLASS.high, r = document.documentElement.style, cl = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  r.setProperty('--ga', a.toFixed(2));
  r.setProperty('--gs', cl(a + 0.36, 0.6, 0.95).toFixed(2));
  r.setProperty('--gm', cl(a + 0.5, 0.92, 0.96).toFixed(2));        // (п. 14) плашка маневру щільна за будь-якої прозорості: відстань і вулицю не перебиває підпис карти
  r.setProperty('--gc', cl(a + 0.3, 0.62, 0.92).toFixed(2));
}
const I = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const ICON = {
  trip: I('<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>'),
  feed: I('<path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>'),
  mic: I('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>'),
  chat: I('<path d="M4 5h16v11H9l-5 4Z"/>'),
  gpsSig: I('<circle cx="12" cy="12" r="3.4" fill="currentColor"/><path d="M7.1 7.1a7 7 0 0 0 0 9.8M16.9 7.1a7 7 0 0 1 0 9.8M4.2 4.2a11 11 0 0 0 0 15.6M19.8 4.2a11 11 0 0 1 0 15.6"/>'),
  lab: I('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3"/><path d="M7.5 15h9"/>'),
  north: I('<path d="M12 3 17 20 12 16.5 7 20Z"/>'),
  head: I('<circle cx="12" cy="12" r="9"/><path d="M12 6.5 15 15l-3-1.8L9 15Z" fill="currentColor"/>'),
  sun: I('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.2 5.2l1.8 1.8M17 17l1.8 1.8M5.2 18.8 7 17M17 7l1.8-1.8"/>'),
  moon: I('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/>'),
  auto: I('<path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 3v18" /><path d="M12 3a9 9 0 0 1 9 9h-9Z" fill="currentColor" stroke="none"/>'),
  vol: I('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>'),
  mute: I('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M4 4l16 16" stroke-width="2.4"/>'),      // (1.1.55) динамік, перекреслений навскіс
  gear: I('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
  center: I('<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>'),
  x: I('<path d="M6 6l12 12M18 6 6 18"/>'),
  back: I('<path d="m14.5 5-7 7 7 7"/>'),
  up: I('<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/>', 'stroke-width="2.6"'),
  down: I('<path d="M12 5v14M5.5 12.5 12 19l6.5-6.5"/>', 'stroke-width="2.6"'),
  like: I('<path d="M7 10v10H4V10Zm0 0 4.5-7c1.6 0 2.5 1.2 2.2 2.8L13 9.5h5.2a2 2 0 0 1 2 2.4l-1.3 6.4a2 2 0 0 1-2 1.7H7"/>'),
  dislike: I('<path d="M7 14V4H4v10Zm0 0 4.5 7c1.6 0 2.5-1.2 2.2-2.8L13 14.5h5.2a2 2 0 0 0 2-2.4l-1.3-6.4a2 2 0 0 0-2-1.7H7"/>'),
  q: I('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 1 1 3.6 2.4c-.7.4-1.1 1-1.1 1.8M12 17v.2"/>'),
  here: I('<circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="8"/>'),
  send: I('<path d="M4 12 20 4l-5 16-3.5-6.5Z"/>'),
  pin: I('<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.4"/>'),
  layers: I('<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'),
  // кнопка «Що показувати на карті» на головному екрані: шари карти з міткою зверху
  layersPin: I('<path d="m3 16.6 9 4.6 9-4.6"/><path d="M12 8.2 3 12.6l9 4.6 9-4.6Z"/><path d="M12 13.4s4.4-3.9 4.4-7.1a4.4 4.4 0 0 0-8.8 0c0 3.2 4.4 7.1 4.4 7.1Z" fill="#f59e0b" stroke="none"/><circle cx="12" cy="6.3" r="1.7" fill="#fff" stroke="none"/>'),
  quick: I('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.3"/><circle cx="9" cy="17" r="2.3"/>'),
  truck: I('<path d="M2.5 6.5h11v9h-11z"/><path d="M13.5 9.5h4l3 3.2v2.8h-7"/><circle cx="6.5" cy="17" r="1.8"/><circle cx="16.5" cy="17" r="1.8"/>'),
  car: I('<path d="M4 14.5 5.6 9.4A2 2 0 0 1 7.5 8h9a2 2 0 0 1 1.9 1.4l1.6 5.1"/><rect x="3" y="14" width="18" height="3.5" rx="1.2"/><circle cx="7" cy="18.5" r="1.4"/><circle cx="17" cy="18.5" r="1.4"/>'),
  places: I('<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11Z"/><path d="m12 6.6 1.1 2.3 2.5.3-1.8 1.7.5 2.5-2.3-1.3-2.3 1.3.5-2.5-1.8-1.7 2.5-.3Z" fill="currentColor" stroke-width="1"/>'),
  route: I('<circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="6" r="2.6"/><path d="M8.6 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.4"/>', 'stroke-width="2.4"'),
  rec: I('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" fill="currentColor"/>'),
  where: I('<path d="M12 21.5s-6.5-6-6.5-11.3a6.5 6.5 0 0 1 13 0c0 5.3-6.5 11.3-6.5 11.3Z"/><path d="M10.1 8.6a2 2 0 1 1 2.9 1.9c-.6.3-1 .7-1 1.4"/><path d="M12 14.4v.1"/>'),   // (1.1.53) «Де я?» — перевірка місця
  dev: I('<rect x="8" y="7.5" width="8" height="12" rx="4"/><path d="M12 7.5V11M9.5 4.5l1.5 3M14.5 4.5l-1.5 3M8 11.5H4.5M8 15.5H5M16 11.5h3.5M16 15.5h3"/>'),   // (1.1.48) «Допомога в розробці»
  awake: I('<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M12 7.5v4l2.5 1.5"/>'),
  check: I('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  trash: I('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>'),
  // «Архів рейсів» — годинник зі стрілкою назад («що їздили раніше»); «Зберегти рейс» — дискета (загальновідомий знак «зберегти»)
  archive: I('<path d="M3.6 12a8.4 8.4 0 1 0 2.5-6"/><path d="M3.4 3.8v4.6H8"/><path d="M12 7.6V12l3.1 2"/>'),
  save: I('<path d="M5 4h11.4L20 7.6V20H5z"/><path d="M8.4 4v4.6h6.2V4"/><path d="M8 20v-6.4h8V20"/>'),
  shower: I('<path d="M5 21V8a4 4 0 0 1 4-4h1a4 4 0 0 1 4 4"/><path d="M10.5 8h7"/><path d="M12 12v.01M15 12v.01M18 12v.01M12.5 15v.01M15.5 15v.01M18.5 15v.01M13 18v.01M16 18v.01M19 18v.01"/>'),
  go: I('<path d="M5 12h13M12.5 6l6 6-6 6"/>', 'stroke-width="2.6"'),
  warn: I('<path d="M12 4.2 2.9 19.6h18.2z"/><path d="M12 10.2v4.6"/><path d="M12 17.3v.2"/>', 'stroke-width="2.2"'),
  plus: I('<path d="M12 5v14M5 12h14"/>', 'stroke-width="2.6"'),
  // (1.1.29) пошук як у Google Maps
  search: I('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', 'stroke-width="2.4"'),
  heart: I('<path d="M12 20.3S3.6 15 3.6 9.1A4.6 4.6 0 0 1 12 6.6a4.6 4.6 0 0 1 8.4 2.5C20.4 15 12 20.3 12 20.3Z"/>'),
  home: I('<path d="M4 11.5 12 4.5l8 7"/><path d="M6.5 10v10h11V10"/><path d="M10 20v-5.5h4V20"/>'),
  work: I('<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5v-2h6v2M3.5 12.5h17"/>'),
  edit: I('<path d="M4.5 19.5h3.6L19 8.6 15.4 5 4.5 15.9v3.6Z"/><path d="m13.4 7 3.6 3.6"/>'),          // (1.1.36) олівець — «Змінити»
  clock: I('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  arrowL: I('<path d="M19 12H5M11 6l-6 6 6 6"/>', 'stroke-width="2.4"'),
  // трикутник «позначити подію» в нижній панелі: помаранчевий із білим знаком оклику
  // «Мітки» (1.1.22): кашкет поліції лінією, без кольору — нижня стрічка не «кричить»; зеленим загоряється, коли на маршруті є позначки
  repTab: I('<path d="M2.8 10.2C3.4 6.6 7.3 4.5 12 4.5s8.6 2.1 9.2 5.7c.1.6-.2 1.2-.8 1.5L19 12.800H5l-1.400-1.100c-.6-.3-.9-.9-.8-1.500z"/><path d="M5 12.800v3h14v-3"/><path d="M4.200 15.800c1.300 2.600 4.300 4 7.800 4s6.500-1.400 7.800-4z"/><path d="M12 6.900l1.300.7v1.300c0 .9-.6 1.600-1.300 1.900-.7-.3-1.300-1-1.300-1.900V7.600z" fill="currentColor" stroke="none"/>'),
  // «Калібрування телефона»: телефон і дві стрілки-дуги — «поверни ліворуч-праворуч»
  calTab: I('<rect x="8.600" y="3.500" width="6.800" height="17" rx="1.700"/><path d="M11 17.800h2"/><path d="M6 8.500C3.900 9.300 2.600 10.500 2.600 12c0 1.500 1.300 2.700 3.400 3.500"/><path d="M18 8.500c2.100.8 3.400 2 3.400 3.500 0 1.500-1.300 2.700-3.400 3.500"/><path d="M3.800 7.200 6 8.500 4.700 10.800"/><path d="M20.200 7.200 18 8.500l1.300 2.300"/>'),
  warnTri: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2 22 20.2H2z" fill="#fff" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><path d="M12 9.2v5.4" stroke="#e8890c" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="17.4" r="1.45" fill="#e8890c"/></svg>',
  cam: I('<rect x="3" y="8" width="13" height="9" rx="2"/><path d="m16 11 5-3v9l-5-3"/>')
};

/* Іконка маневру за типом Valhalla. Ліві варіанти — дзеркало правих. */
const M = {
  straight: '<path d="M24 42V10M12 22 24 10l12 12"/>',
  slight: '<path d="M18 42V29L33 12M20 12h13v13"/>',
  right: '<path d="M15 42V25q0-8 8-8h15M30 9l8 8-8 8"/>',
  sharp: '<path d="M15 42V13l19 19M34 19v13H21"/>',
  uturn: '<path d="M13 42V20a10.5 10.5 0 0 1 21 0v14M25.5 26l8.5 8.5 8.5-8.5"/>',
  merge: '<path d="M24 42V10M12 22 24 10l12 12M39 42q0-12-15-16"/>',
  round: '<circle cx="24" cy="23" r="8"/><path d="M24 42V31M30 17l8-8M30 8.5h8.5V17"/>',
  flag: '<path d="M14 43V7M14 9h23l-6 7.5 6 7.5H14"/>'
};
const MAP = { 9: 'slight', 23: 'slight', 18: 'slight', 20: 'slight', 37: 'slight', 10: 'right', 11: 'sharp', 12: 'uturn', 25: 'merge', 26: 'round', 27: 'round', 4: 'flag', 5: 'flag', 6: 'flag' };
const LEFT = { 16: 'slight', 24: 'slight', 19: 'slight', 21: 'slight', 38: 'slight', 15: 'right', 14: 'sharp', 13: 'uturn' };
/** (1.1.37) «Очікувач»: логотип, у якому стрілка стоїть, а розмітка біжить до неї — усюди, де програма щось робить. */
export const RL = '<i class="rl" aria-hidden="true"></i>';
export function manIcon(type) {
  const left = LEFT[type], shape = M[left || MAP[type] || 'straight'];
  return `<svg viewBox="0 0 48 48" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${left ? `<g transform="translate(48 0) scale(-1 1)">${shape}</g>` : shape}</svg>`;
}

/* ---------- спливаючі сповіщення ---------- */
// (1.1.25) Повідомлення-відповідь на дотик у відкритій панелі («Видалено. Торкніться — повернути», «Збережено») показуємо ПОВЕРХ панелі,
// під її заголовком: раніше воно лишалось під панеллю, і його ніхто не бачив. Повідомлення з дороги (події, позначки) панель,
// як і раніше, закриває — гортати не заважають; вони чекають на карті.
// (п. 16, 29.11) Чи це відповідь на дотик, каже сам виклик: toast(…, { reply: true }) — так (і після await), { reply: false } — ні
// (повідомлення з дороги). Не сказано — відповідь лише тоді, коли toast() викликано прямо з обробника дотику (браузер саме розносить
// дотик), а не «будь-що впродовж 1,5 с після дотику», як було: тривога, що прийшла одразу після відкриття «Рейсу», лягала поверх поля.
// { head: true } — перший рядок тексту стає жирним заголовком (коротке повідомлення в дорозі: заголовок і один рядок).
// (1.1.70) ПО ОДНОМУ (власник 08.12, знімок водія: три однакові «Не знаю, де ви» стосом закрили пів карти й не прибирались):
// на виду одне повідомлення, не довше TOAST.MS (з кнопками-відповідями — CHIPS_MS); наступні чекають черги в тому ж #toasts,
// приховані (.q), і показуються по черзі. Те саме (той самий текст чи той самий o.key — тоді новіше заміняє старіше) вдруге не
// ставимо; повідомлення з ключем — і не частіше ніж раз на AGAIN_MS тим самим текстом. Відповідь на дотик — одразу, поверх
// черги. У черзі — не більше QUEUE, що чекало понад STALE_MS — застаріло й викидається.
export const TOAST = { MS: 5000, CHIPS_MS: 8000, QUEUE: 3, STALE_MS: 20000, AGAIN_MS: 60000, BACK_MS: 2500 };
const inTap = () => { const e = window.event; return !!(e && e.isTrusted && /^(click|pointerup|mouseup|touchend|keydown|keyup|change|input|submit)$/.test(e.type)); };
let tCur = null, tTimer = 0, tSeq = 0, tFront = 0;      // tSeq — порядок черги; tFront — витіснені стають у неї першими
const tQueue = box => [...box.querySelectorAll('.toast.q')].sort((a, b) => a._seq - b._seq);
const tShown = new Map();                  // текст повідомлення з ключем → коли показали востаннє
function toastShow(el) {
  tCur = el; el.classList.remove('q'); el._on = Date.now();
  if (el.parentNode && el.nextSibling) el.parentNode.appendChild(el);     // на виду — завжди останнє в #toasts (найсвіжіше — внизу, як було)
  if (el._key) { tShown.set(el._txt, el._on); if (tShown.size > 60) tShown.delete(tShown.keys().next().value); }
  clearTimeout(tTimer); tTimer = setTimeout(() => { if (tCur === el) { el.remove(); toastNext(); } }, el._ms);
}
function toastNext() {
  const box = $('toasts'); tCur = null; clearTimeout(tTimer); if (!box) return;
  const now = Date.now();
  for (const el of tQueue(box)) { if (now - el._at > TOAST.STALE_MS) { el.remove(); continue; } toastShow(el); break; }
  toastSync();
}
const toastGone = el => { const was = tCur === el; el.remove(); if (was) toastNext(); else toastSync(); };
export function toast(text, level = '', ms = 7000, onTap, o = {}) {
  const box = $('toasts'); if (!box) return;
  if (tCur && !tCur.isConnected) { tCur = null; clearTimeout(tTimer); }
  const reply = o.reply != null ? !!o.reply : inTap();
  const txt = level + '|' + text;
  const same = [...box.querySelectorAll('.toast')].filter(x => (o.key && x._key === o.key) || x._txt === txt);
  if (!o.key && same.length) return;                                     // те саме вже на виду чи чекає — вдруге не ставимо
  if (o.key && !reply && same.every(x => x._txt === txt) && (same.length || Date.now() - (tShown.get(txt) || 0) < TOAST.AGAIN_MS)) return;
  const el = document.createElement('div'); el.className = 'toast ' + level;
  el._txt = txt; el._key = o.key || ''; el._at = Date.now(); el._seq = ++tSeq; el._ms = Math.min(ms, o.chips && o.chips.length ? TOAST.CHIPS_MS : TOAST.MS);
  const nl = o.head ? String(text).indexOf('\n') : -1;
  if (nl > 0) { const h = document.createElement('b'); h.className = 'toast-h'; h.textContent = text.slice(0, nl); el.append(h, document.createTextNode(text.slice(nl + 1))); }
  else el.textContent = text;
  // (1.1.51) кнопки-відповіді в самому повідомленні: [[надпис, дія], …] — дотик до кнопки робить дію й ховає повідомлення
  if (o.chips && o.chips.length) {
    const row = document.createElement('div'); row.className = 'toast-chips';
    for (const [lbl, fn] of o.chips) { const b = document.createElement('button'); b.type = 'button'; b.textContent = lbl;
      b.onclick = e => { e.stopPropagation(); toastGone(el); try { fn(); } catch (_) {} }; row.appendChild(b); }
    el.appendChild(row);
  }
  const P = $('panel'); if (reply && P && !P.hidden && P.classList.contains('full')) el.classList.add('over');
  el.onclick = () => { toastGone(el); if (onTap) onTap(); };
  // з тим самим ключем: новіше заміняє старіше (на виду — одразу на його місці)
  let swap = false;
  for (const x of same) { if (x === tCur) swap = true; x.remove(); }
  if (swap) tCur = null;
  if (reply || swap || !tCur) {
    const old = tCur;
    if (old) { if (Date.now() - old._on < TOAST.BACK_MS) { old.classList.add('q'); old._at = Date.now(); old._seq = --tFront; } else old.remove(); }
    box.appendChild(el);
    toastShow(el);
  } else {
    el.classList.add('q'); box.insertBefore(el, tCur && tCur.parentNode === box ? tCur : null);
    const q = tQueue(box); for (let i = 0; i < q.length - TOAST.QUEUE; i++) q[i].remove();
  }
  toastSync();
}
/** Де стоять повідомлення: є відповідь на дотик — поверх усього; відкрита панель на весь екран — під її заголовком, і лише відповіді. */
function toastSync() {
  const box = $('toasts'), P = $('panel'); if (!box) return;
  const over = !!box.querySelector('.toast.over');
  box.classList.toggle('over', over); box.classList.toggle('inpanel', over && !!P && !P.hidden && P.classList.contains('full'));
}

/* ---------- панелі ---------- */
const panels = {};          // name -> {title: () => string, render: (body) => void, half?: bool, back?: name, on?: [events]}
let current = null, rerenderTimer = null;
export function definePanel(name, def) { panels[name] = def; }
export const currentPanel = () => current;
/** Куди веде «назад» із відкритої панелі (картка місця → «Місця», екрани налаштувань → «Налаштування», архів → «Рейс»); null — просто закрити. */
export const panelParent = () => { const d = current && panels[current]; return d && d.back ? d.back : null; };
export function openPanel(name, arg) {
  const def = panels[name]; if (!def) return;
  current = name;
  // (1.1.24) Кожна панель — на весь екран: верхня плашка з маневром і нижня з кнопками тут нічого не дають, лише заважають гортати.
  // Закрити — ✕ угорі, «Готово»/«Назад» унизу чи системна «Назад». (Те, чому потрібна карта, — не панелі, а маленькі вікна поверх неї.)
  const p = $('panel'); p.hidden = false; p.classList.remove('half'); p.classList.toggle('full', def.full !== false);
  $('panelTitle').textContent = def.title();
  $('panelBack').hidden = !def.back;
  $('panelBack').onclick = () => openPanel(def.back);
  const body = $('panelBody'); body.innerHTML = ''; body.scrollTop = 0;
  def.render(body, arg);
  document.querySelectorAll('#tabs button[data-panel]').forEach(b => b.classList.toggle('act', b.dataset.panel === (def.tab || name)));
  bus.emit('panel', name);
  panelDodge(); panelDodgeSoon(); toastSync();
}
// Рядок списку, що саме проходить під галочкою «Готово», відсуває свій правий край — відстань чи кнопка в ньому лишається на видноті
let dodgeRaf = 0;
export function panelDodge() {
  dodgeRaf = 0;
  const ok = $('panelOk'), p = $('panel'); if (!ok || !p || p.hidden) return; const r = ok.getBoundingClientRect(); if (!r.width) return;
  for (const row of document.querySelectorAll('#panelBody :is(.pl-row,.vp-row,.tp-row,.item,.rep-row,.pl-all,.btns,.row,.seg,.field,.tg,.vp-menu > div,.kv > div,.arch .item,summary,.fv-cat,.fv-card:not(.fv-cat) > .fv-main,.fv-acts,.fv-wide)')) { const b = row.getBoundingClientRect(); row.classList.toggle('dodge', b.right > r.left - 4 && b.bottom > r.top + 1 && b.top < r.bottom - 1); }
}
export const panelDodgeSoon = () => { if (!dodgeRaf) dodgeRaf = requestAnimationFrame(panelDodge); };
export function closePanel() {
  if (!current) return;
  const def = panels[current]; current = null;
  $('panel').hidden = true; $('panelBody').innerHTML = '';
  document.querySelectorAll('#tabs button[data-panel]').forEach(b => b.classList.remove('act'));
  if (def && def.close) def.close();
  bus.emit('panel', null); toastSync();
}
// Перемалювати відкриту панель (не частіше ніж раз на 400 мс), якщо вона показує саме цей екран.
export function refresh(name) {
  if (current !== name) return;
  if (rerenderTimer) return;
  rerenderTimer = setTimeout(() => {
    rerenderTimer = null; if (current !== name) return;
    const def = panels[name], body = $('panelBody'), st = body.scrollTop;
    if (def.update) def.update(body); else { body.innerHTML = ''; def.render(body); }
    body.scrollTop = st; panelDodge();          // одразу, не в наступному кадрі: інакше оновлений рядок на мить опиняється під галочкою «Готово»
  }, 400);
}
export const html = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? (vals[i] == null ? '' : vals[i]) : ''), '');
export { esc };
export function toggleRow(key, title, desc, on, soon) {
  return `<div class="tg${soon ? ' soon' : ''}" ${soon ? '' : `data-tg="${key}"`}><div class="grow"><b>${esc(title)}</b><small>${esc(desc)}</small></div>${soon ? `<span class="soon-tag">${esc(soon)}</span>` : `<button class="sw${on ? ' on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(title)}"></button>`}</div>`;
}
// значки типу карти (схема / супутник): кнопка на головному екрані й перемикач «Супутник» у «Знайдіть себе на карті»
export const MT_PIC = {
  scheme: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M3.5 7.4 10.4 4.6l7.2 2.8 6.9-2.8v16L17.6 23.4l-7.2-2.8-6.9 2.8z" fill="#f7f3e6" stroke="#6b7280" stroke-width="1.5" stroke-linejoin="round"/><path d="M10.4 4.6v16M17.6 7.4v16" stroke="#b9bec7" stroke-width="1.2"/><path d="M5 16.8c2.6-.6 3.9-3.6 6.6-4.2 2.6-.6 3.4 1.9 6 1.2 2-.5 3.2-2.2 5.4-3.2" fill="none" stroke="#f5a300" stroke-width="2.2" stroke-linecap="round"/><circle cx="20.3" cy="17.8" r="1.7" fill="#2f6bff"/></svg>',
  sat: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M2.5 28a11.5 11.5 0 0 1 23 0z" fill="#2f7fd6"/><path d="M6.3 24.2c1.7-1.5 4-1.3 5 .2.8 1.3-.3 2.3.3 3.6H4.8c.1-1.5.6-2.8 1.5-3.8zM16.4 22.3c1.5-.9 3.6-.5 4.7.9.9 1.2 1.9 2.9 2.2 4.8h-5.4c-.8-1.8-2.9-3.8-1.5-5.7z" fill="#3fa650"/><g transform="rotate(-38 14 10)"><rect x="11.3" y="6.4" width="5.4" height="7.2" rx="1.1" fill="#e5e7eb" stroke="#374151" stroke-width="1.3"/><rect x="3.3" y="7.7" width="6.2" height="4.6" rx=".7" fill="#2f6bff" stroke="#1e3a8a" stroke-width="1.1"/><rect x="18.5" y="7.7" width="6.2" height="4.6" rx=".7" fill="#2f6bff" stroke="#1e3a8a" stroke-width="1.1"/><path d="M9.5 10h1.8M16.7 10h1.8M6.4 7.7v4.6M21.6 7.7v4.6" stroke="#1e3a8a" stroke-width="1"/><path d="M14 13.6v2.2" stroke="#374151" stroke-width="1.3" stroke-linecap="round"/></g></svg>'
};
