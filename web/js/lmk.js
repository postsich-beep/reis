// Орієнтири без мережі (1.1.59, прохання власника: «закачай базу кафе й магазинів в офлайн, якомога більше орієнтирів»).
// (1.1.60) Друга версія бази: не шість видів, а вісімнадцять груп — магазини, їжа, аптеки, пошта, церкви й хрести, авто, ЗУПИНКИ
// з назвами, залізниця (станції, переїзди), високе (вежі, труби, елеватори), установи, школи, лікарні, нічліг, пам'ятники,
// кладовища, дорога (кілометрові стовпи, знаки, розв'язки), хутори й мікрорайони, інше з вивіскою. Усе з OpenStreetMap — пачками
// (tools/build_lmk.py, робочий процес «Орієнтири», гілка lmk сховища, тека v2), як номери будинків (addr.js): застосунок сам
// кладе їх у телефон, щойно є мережа, і раз на місяць оновлює. Потрібні там, де людина шукає себе без GPS: «Знайдіть себе на
// карті» (перемикач «Орієнтири» і пошук за назвою орієнтира БЕЗ мережі) і список «Орієнтир» на «Перевірці місця» (landmarks.js).
// Пачка — квадрат масштабу 8 (≈100×100 км), двійкова RLM2 у gzip (формат — у tools/build_lmk.py): місце з кроком ≈6–10 м,
// номер виду, «масштаб показу» mz (з якого масштабу карти точку видно — щоб у місті карта не ставала плямою), назва зі словника.
import { bus, log } from './core.js';
import * as P from './platform.js';
import { cellular, dataSaver } from './addr.js';

// pz — масштаб пачки; idxMs — як часто перепитувати каталог; gapMs — пауза між спробами докачати; startMs — коли перша спроба
// після запуску; keep — скільки розібраних пачок тримати в пам'яті; minZoom — дрібніше цього на карті не малюємо;
// near — пошук за назвою спершу в стількох пачках довкола (1 → 3×3 ≈ 300 км); hits — скільки відповідей пошуку
export const LMK = { pz: 8, idxMs: 24 * 3600e3, gapMs: 5 * 60e3, startMs: 9000, keep: 14, minZoom: 11, near: 1, hits: 8 };
// група → вид у списку «Орієнтир» (landmarks.js), колір кружечка й смужки на плашці
export const GROUPS = {
  S: { ty: 'shop', color: '#7c3aed' },     // магазин — фіолетовий
  E: { ty: 'e', color: '#c2410c' },        // їжа — помаранчевий (у списку — той самий вид «кафе», що й із бази піт-стопів)
  A: { ty: 'pharm', color: '#15803d' },    // аптека — зелений
  P: { ty: 'post', color: '#1d4ed8' },     // пошта — синій (червоний лишаємо небезпеці)
  C: { ty: 'church', color: '#a16207' },   // церква, хрест — золотавий
  R: { ty: 'car', color: '#475569' },      // СТО, шини, мийка — сірий
  B: { ty: 'stop', color: '#0e7490' },     // зупинка, автостанція — морський
  T: { ty: 'rail', color: '#1f2937' },     // станція, переїзд — темний
  M: { ty: 'tall', color: '#7c2d12' },     // вежа, труба, елеватор — цегляний
  G: { ty: 'gov', color: '#4338ca' },      // сільрада, ринок, банк, будинок культури — індиго
  U: { ty: 'school', color: '#be185d' },   // школа, садок — малиновий
  H: { ty: 'med', color: '#0f766e' },      // лікарня, амбулаторія — бірюзовий
  L: { ty: 'lodge', color: '#b45309' },    // готель, музей, цікаве — бурштиновий
  N: { ty: 'memo', color: '#57534e' },     // пам'ятник, руїни — кам'яний
  K: { ty: 'cem', color: '#4d7c0f' },      // кладовище — оливковий
  D: { ty: 'road', color: '#1e40af' },     // кілометровий стовп, знак, розв'язка — як дорожній знак
  Q: { ty: 'place', color: '#6b7280' },    // хутір, мікрорайон — сірий
  O: { ty: 'other', color: '#6b7280' }     // інше з вивіскою
};
export const KINDS = GROUPS;               // стара назва (1.1.59)
// слова про ВИД орієнтира (у пошуку й у «сказати, що бачите»): звужують до групи, самі місця не називають
export const WORDS = {
  S: ['магазин', 'магазину', 'супермаркет', 'маркет', 'продукти', 'гастроном', 'крамниця'], E: ['кафе', 'їдальня', 'їдальню', 'ресторан', 'бар', 'піцерія'],
  A: ['аптека', 'аптеку', 'аптеки'], P: ['пошта', 'пошту', 'пошти', 'відділення', 'поштомат', 'почта'], C: ['церква', 'церкву', 'храм', 'собор', 'каплиця', 'хрест', 'церковь'],
  R: ['сто', 'шиномонтаж', 'мийка', 'мийку', 'автосервіс', 'автомийка'], B: ['зупинка', 'зупинку', 'зупинки', 'автостанція', 'остановка'],
  T: ['станція', 'станцію', 'вокзал', 'переїзд', 'платформа'], M: ['вежа', 'вежу', 'вишка', 'вишку', 'труба', 'трубу', 'елеватор', 'башта', 'вітряк'],
  G: ['сільрада', 'сільраду', 'ринок', 'базар', 'банк', 'клуб', 'бібліотека'], U: ['школа', 'школу', 'ліцей', 'гімназія', 'садок', 'дитсадок'],
  H: ['лікарня', 'лікарню', 'амбулаторія', 'поліклініка', 'больница'], L: ['готель', 'мотель', 'музей'], N: ['памʼятник', 'пам\'ятник', 'монумент', 'меморіал', 'обеліск'],
  K: ['кладовище', 'цвинтар', 'кладбище'], D: ['кілометр', 'стовп', 'розвʼязка'], Q: ['хутір', 'мікрорайон', 'район'], O: ['завод', 'стадіон', 'офіс']
};
const CACHE = 'reis-lmk-2', OLD_CACHES = ['reis-lmk-1'], IDX_KEY = 'reis.lmkIdx2', DIR = 'v2';
export const lmk = { index: null, indexAt: 0, busy: false, done: 0, total: 0, err: '', net: 0, ver: 0 };

const repo = () => { try { return (P.appInfo() || {}).repo || ''; } catch (_) { return ''; } };
const bases = () => { const r = repo(); return r ? ['https://raw.githubusercontent.com/' + r + '/lmk/' + DIR + '/', 'https://cdn.jsdelivr.net/gh/' + r + '@lmk/' + DIR + '/'] : []; };
async function get(name, asJson) {
  let last = new Error('невідомо, де лежать орієнтири');
  for (const b of bases()) {
    try { const r = await fetch(b + name, { cache: 'no-store' }); if (r.ok) return asJson ? await r.json() : new Uint8Array(await r.arrayBuffer()); last = new Error('HTTP ' + r.status); }
    catch (e) { last = e; }
  }
  throw last;
}
async function gunzip(b) {
  if (b.length < 3 || b[0] !== 0x1f || b[1] !== 0x8b) return b;
  if (typeof DecompressionStream === 'undefined') throw new Error('у цьому WebView немає розпаковування gzip');
  return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/* ---------- каталог: раз на добу з мережі, решту часу — з пам'яті телефона ---------- */
let idxBusy = null, idxTried = 0;
export function index(force = false) {
  if (lmk.index && !force && Date.now() - lmk.indexAt < LMK.idxMs) return Promise.resolve(lmk.index);
  if (idxBusy) return idxBusy;
  idxBusy = (async () => {
    let saved = null; try { saved = JSON.parse(localStorage.getItem(IDX_KEY) || 'null'); } catch (_) {}
    if (saved && saved.i && !force && Date.now() - saved.t < LMK.idxMs) { lmk.index = saved.i; lmk.indexAt = saved.t; return saved.i; }
    if (P.online() && bases().length && (force || Date.now() - idxTried > 60000)) {
      idxTried = Date.now();
      try {
        const i = await get('index.json', true);
        if (i && i.v === 2 && i.packs && Array.isArray(i.kinds)) { lmk.index = i; lmk.indexAt = Date.now(); lmk.err = ''; try { localStorage.setItem(IDX_KEY, JSON.stringify({ t: lmk.indexAt, i })); } catch (_) {} return i; }
      } catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); }
    }
    if (saved && saved.i) { lmk.index = saved.i; lmk.indexAt = Date.now() - LMK.idxMs + 600000; return saved.i; }
    return null;
  })().finally(() => { idxBusy = null; });
  return idxBusy;
}

/* ---------- пачки в телефоні (Cache Storage; без нього — у пам'яті до перезапуску) ---------- */
const mem = new Map();
const url = k => location.origin + '/__lmk2/' + k;
const store = async () => { try { return typeof caches !== 'undefined' ? await caches.open(CACHE) : null; } catch (_) { return null; } };
async function stored(k) {
  const c = await store(); if (!c) return mem.get(k) || null;
  try { const r = await c.match(url(k)); return r ? { gz: new Uint8Array(await r.arrayBuffer()), date: r.headers.get('x-reis-date') || '' } : null; } catch (_) { return null; }
}
async function put(k, gz, date) {
  const c = await store();
  if (c) { try { await c.put(url(k), new Response(gz, { headers: { 'content-type': 'application/octet-stream', 'x-reis-date': String(date || '') } })); return; } catch (_) {} }
  mem.set(k, { gz, date });
}
export async function have() {
  const out = new Map(), c = await store();
  if (!c) { for (const [k, v] of mem) out.set(k, v.date); return out; }
  try { for (const rq of await c.keys()) { const k = rq.url.slice(rq.url.lastIndexOf('/') + 1), r = await c.match(rq); out.set(k, r ? r.headers.get('x-reis-date') || '' : ''); } } catch (_) {}
  return out;
}
/** Розбір пачки RLM2 → стовпчики: lat, lon (градуси), kind (номер виду з каталогу), mz (масштаб показу), name (номер у names). */
export function readPack(buf, X, Y) {
  if (buf.length < 34 || buf[0] !== 0x52 || buf[1] !== 0x4c || buf[2] !== 0x4d || buf[3] !== 0x32) throw new Error('це не пачка орієнтирів');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 4; const n = dv.getUint32(o, true); o += 4; const nc = dv.getUint16(o, true); o += 2;
  const len = []; for (let i = 0; i < 6; i++) { len.push(dv.getUint32(o, true)); o += 4; }
  const [idx, xy, kd, rk, nm, dict] = len.map(l => { const s = buf.subarray(o, o + l); o += l; return s; });
  const lat = new Float32Array(n), lon = new Float32Array(n), kind = new Uint8Array(n), name = new Uint32Array(n), N = 1 << LMK.pz;
  const rv = (b, at) => { let v = 0, s = 0, x; do { x = b[at++]; v |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return [v, at]; };
  let a = 0, k = 0, m = 0, p = 0, prev = 0;
  for (let c = 0; c < nc; c++) {
    const cx = idx[a], cy = idx[a + 1]; let cnt; [cnt, a] = rv(idx, a + 2);
    for (let i = 0; i < cnt; i++, p++) {
      const fx = (X + (cx * 256 + xy[p * 2] + 0.5) / 16384) / N, fy = (Y + (cy * 256 + xy[p * 2 + 1] + 0.5) / 16384) / N;
      lon[p] = fx * 360 - 180; lat[p] = Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180 / Math.PI;
      let v; [v, k] = rv(kd, k); kind[p] = v; [v, m] = rv(nm, m); prev += (v >>> 1) ^ -(v & 1); name[p] = prev;
    }
  }
  return { n, lat, lon, kind, mz: rk.slice(), name, names: new TextDecoder().decode(dict).split('\n'), hay: null };
}
const parsed = new Map(), opening = new Map();
/** Розібрана пачка (стовпчики); null — немає (ще не зібрано, мережі немає). */
function open(k) {
  if (parsed.has(k)) { const v = parsed.get(k); parsed.delete(k); parsed.set(k, v); return Promise.resolve(v); }
  if (!opening.has(k)) opening.set(k, open1(k).finally(() => opening.delete(k)));
  return opening.get(k);
}
const EMPTY_PACK = { n: 0, lat: new Float32Array(0), lon: new Float32Array(0), kind: new Uint8Array(0), mz: new Uint8Array(0), name: new Uint32Array(0), names: [''], hay: null };
async function open1(k) {
  const idx = await index();
  let st = await stored(k);
  if (!st) {
    if (!idx) return null;
    if (!idx.packs[k]) return EMPTY_PACK;                             // у цьому квадраті орієнтирів немає зовсім
    if (!P.online()) return null;
    try { const gz = await get(k + '.bin.gz'); await put(k, gz, idx.date); st = { gz, date: idx.date }; lmk.net++; }
    catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); return null; }
  } else if (idx && idx.packs[k] && st.date !== idx.date && P.online()) {
    get(k + '.bin.gz').then(gz => put(k, gz, idx.date)).then(() => { parsed.delete(k); lmk.ver++; }).catch(() => {});   // є новіші — тихо оновимо
  }
  let pk;
  try { const [X, Y] = k.split('_').map(Number); pk = readPack(await gunzip(st.gz), X, Y); }
  catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); return null; }
  parsed.set(k, pk); while (parsed.size > LMK.keep) parsed.delete(parsed.keys().next().value);
  return pk;
}
const packX = lon => Math.floor((lon + 180) / 360 * (1 << LMK.pz));
const packY = lat => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * (1 << LMK.pz)); };
const keysFor = (w, s, e, n) => { const out = []; for (let x = packX(w); x <= packX(e); x++) for (let y = packY(n); y <= packY(s); y++) out.push(x + '_' + y); return out; };
const kindOf = k => (lmk.index && lmk.index.kinds[k]) || ['O', '', '', 15];
/** Підпис точки: назва, а без неї — підпис виду («Аптека», «Переїзд», «Водонапірна вежа»). */
const labelOf = (pk, i) => pk.names[pk.name[i]] || kindOf(pk.kind[i])[2] || '';

/** Орієнтири в прямокутнику (для карти): [[lat, lon, група, підпис, mz], ...]. groups — рядок чи масив літер груп (порожньо — усі);
 *  zoom — масштаб карти: беремо точки з mz ≤ zoom + 1 (решту видно, коли наблизити). */
export async function inBox(w, s, e, n, groups, zoom = 24) {
  const keys = keysFor(w, s, e, n); if (keys.length > 9) return [];          // дрібний масштаб — не малюємо (і не качаємо пів країни)
  const out = [], zmax = Math.floor(zoom) + 1, all = !groups || !groups.length;
  for (const k of keys) {
    const pk = await open(k); if (!pk) continue;
    for (let i = 0; i < pk.n; i++) {
      if (pk.mz[i] > zmax) continue;
      const la = pk.lat[i], lo = pk.lon[i]; if (la < s || la > n || lo < w || lo > e) continue;
      const kd = kindOf(pk.kind[i]); if (!all && !groups.includes(kd[0])) continue;
      out.push([la, lo, kd[0], pk.names[pk.name[i]] || kd[2] || '', pk.mz[i]]);
    }
  }
  return out;
}

/* ---------- пошук за назвою без мережі («закрывающая задача») ---------- */
// Назви пачки — одним рядком, шукаємо звичайним indexOf; зі слів запиту ті, що називають ВИД («аптека», «зупинка»), звужують до
// групи. Спершу пачки довкола якоря (≈300 км), далі, якщо просили (wide), — уся Україна, пачка за пачкою.
const norm = s => String(s || '').toLowerCase().replace(/[’ʼ`´']/g, '').replace(/ё/g, 'е').replace(/[«»"“”.,;:!?()\-–—/№#]+/g, ' ').replace(/\s+/g, ' ').trim();
function hayOf(pk) {
  if (pk.hay) return pk.hay;
  const offs = new Uint32Array(pk.names.length + 1), parts = []; let pos = 0;
  pk.names.forEach((nm, i) => { const s = ' ' + norm(nm) + '\n'; offs[i] = pos; pos += s.length; parts.push(s); }); offs[pk.names.length] = pos;
  const cnt = new Uint32Array(pk.names.length + 1); for (let i = 0; i < pk.n; i++) cnt[pk.name[i] + 1]++;
  for (let i = 0; i < pk.names.length; i++) cnt[i + 1] += cnt[i];
  const fill = cnt.slice(), by = new Uint32Array(pk.n); for (let i = 0; i < pk.n; i++) by[fill[pk.name[i]]++] = i;
  return (pk.hay = { text: parts.join(''), offs, start: cnt, by });
}
// Слово про вид, яке звужує групу до підвиду: «елеватор» — не будь-яка вежа (веж у базі в 17 разів більше), «переїзд» — не
// станція, «автостанція» — не зупинка. Слова без запису («магазин», «школа», «пошта») лишають усю групу.
const NARROW = Object.fromEntries(Object.entries({
  'елеватор': 'silo', 'труба': 'chimney', 'трубу': 'chimney', 'вітряк': 'windmill', 'вежа': ['tower', 'water'], 'вежу': ['tower', 'water'], 'башта': ['tower', 'water'], 'вишка': 'tower', 'вишку': 'tower',
  'переїзд': 'crossing', 'станція': 'rail', 'станцію': 'rail', 'вокзал': 'rail', 'платформа': 'rail',
  'хрест': 'cross', 'церква': 'church', 'церкву': 'church', 'храм': 'church', 'собор': 'church', 'каплиця': 'church', 'церковь': 'church',
  'поштомат': 'locker', 'шиномонтаж': 'tyres', 'мийка': 'wash', 'мийку': 'wash', 'автомийка': 'wash', 'сто': 'repair', 'автосервіс': 'repair',
  'автостанція': 'station', 'зупинка': 'stop', 'зупинку': 'stop', 'зупинки': 'stop', 'остановка': 'stop',
  'сільрада': 'townhall', 'сільраду': 'townhall', 'ринок': 'market', 'базар': 'market', 'банк': 'bank', 'клуб': 'culture', 'бібліотека': 'library',
  'садок': 'kinder', 'дитсадок': 'kinder', 'лікарня': 'hospital', 'лікарню': 'hospital', 'больница': 'hospital', 'амбулаторія': 'clinic', 'поліклініка': 'clinic',
  'готель': 'hotel', 'мотель': 'hotel', 'музей': 'sight', 'кілометр': 'km', 'стовп': 'km', 'розвʼязка': 'junction', 'завод': 'works', 'стадіон': 'stadium', 'супермаркет': 'super'
}).map(([k, v]) => [norm(k), [].concat(v)]));
/** Розбір запиту: слова про вид → групи (і підвиди, якщо слово звужує: only = { M: ['silo'] }); решта — слова назви. */
export function parseQuery(q) {
  const ws = norm(q).split(' ').filter(Boolean), groups = [], words = [], only = {}, kw = [];
  for (const w of ws) {
    const g = Object.keys(WORDS).find(k => WORDS[k].some(x => norm(x) === w));
    if (!g) { words.push(w); continue; }
    if (!groups.includes(g)) groups.push(g);
    kw.push(w);
    // кілька слів про ту саму групу: звужує лише тоді, коли звужують усі («вежа труба» — і вежі, і труби; «вишка труба» — уся група)
    if (NARROW[w]) { if (only[g] !== null) only[g] = (only[g] || []).concat(NARROW[w]); } else only[g] = null;
  }
  for (const g of Object.keys(only)) if (!only[g]) delete only[g];
  return { groups, words, only, kw, q: ws.join(' ') };
}
const IS_NUM = /^\d+$/, EX_W = [1.5, 0.75, 1 / 3];          // вага відстані за точністю збігу назви: початки слів / цілі слова / точно
function searchPack(pk, pq, at, out) {
  const kx = at ? Math.cos(at.lat * Math.PI / 180) : 1, dist = i => at ? Math.hypot((pk.lat[i] - at.lat) * 111320, (pk.lon[i] - at.lon) * 111320 * kx) : 0;
  const okG = i => { if (!pq.groups.length) return true; const k = kindOf(pk.kind[i]), on = pq.only && pq.only[k[0]]; return pq.groups.includes(k[0]) && (!on || on.includes(k[1])); };
  const h = hayOf(pk);
  if (!pq.words.length) {                                              // лише вид («аптека») — найближчі місця цього виду
    // слово виду буває й у назві («ліцей», «храм», «продукти»): такі місця важать як утричі ближчі — «Ліцей №3» за 3 км стає
    // вище за безіменну школу за 1,5 км, але не вище за школу за рогом
    const inName = new Set();
    for (const w of pq.kw || []) { let p = -1; while ((p = h.text.indexOf(' ' + w, p + 1)) >= 0) { let lo = 0, hi = pk.names.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (h.offs[mid + 1] <= p) lo = mid + 1; else hi = mid; } if (pk.names[lo]) inName.add(lo); } }
    for (let i = 0; i < pk.n; i++) if (okG(i)) { const d = dist(i), hit = inName.has(pk.name[i]); out.push({ lat: pk.lat[i], lon: pk.lon[i], g: kindOf(pk.kind[i])[0], label: labelOf(pk, i), d, w: hit ? d / 3 : d, ex: 0 }); }
    return;
  }
  // слово запиту — початок слова назви («атб» → «АТБ-Маркет»); число — лише ціле слово («12» — не «№126»)
  const ws = pq.words.slice().sort((a, b) => b.length - a.length), first = ' ' + ws[0], rest = ws.slice(1);
  const whole = (line, w) => line.includes(' ' + w + ' ') || line.endsWith(' ' + w + '\n'), has = (line, w) => IS_NUM.test(w) ? whole(line, w) : line.includes(' ' + w);
  let p = -1, last = -1;
  while ((p = h.text.indexOf(first, p + 1)) >= 0) {
    let lo = 0, hi = pk.names.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (h.offs[mid + 1] <= p) lo = mid + 1; else hi = mid; }
    if (lo === last) continue; last = lo;
    const line = h.text.slice(h.offs[lo], h.offs[lo + 1]);
    if (!has(line, ws[0]) || (rest.length && !rest.every(w => has(line, w)))) continue;
    // назва точно така, як запит (з видом чи без) — 2; усі слова запиту в назві цілі — 1; лише початки слів — 0
    const nm = line.slice(1, -1), ex = nm === pq.q || nm === pq.words.join(' ') ? 2 : pq.words.every(w => whole(line, w)) ? 1 : 0;
    // точніший збіг важить як ближчий, але відстань лишається головною: «АТБ-Маркет» за рогом — вище за «АТБ» за сто кілометрів
    for (let j = h.start[lo]; j < h.start[lo + 1]; j++) { const i = h.by[j]; if (okG(i)) { const d = dist(i); out.push({ lat: pk.lat[i], lon: pk.lon[i], g: kindOf(pk.kind[i])[0], label: labelOf(pk, i), d, w: d * EX_W[ex], ex }); } }
  }
}
/** Орієнтири за назвою: [{ lat, lon, g, label, d }] — найближчі до якоря at; o.wide — шукати по всій Україні (довше). */
export async function search(q, at, o = {}) {
  const idx = await index(); if (!idx) return [];
  const pq = parseQuery(q);
  pq.words = pq.words.filter(w => w.length >= 2 || IS_NUM.test(w));    // окрема літера нічого не шукає; число — так («школа 3»)
  if (!pq.words.length && !pq.groups.length) return [];
  if (!pq.groups.length && pq.words.every(w => IS_NUM.test(w))) return [];          // саме число без виду («12») — не запит про орієнтир
  const limit = o.limit || LMK.hits, out = [];
  let keys;
  if (o.wide || !at) keys = Object.keys(idx.packs);
  else { const x = packX(at.lon), y = packY(at.lat); keys = []; for (let dx = -LMK.near; dx <= LMK.near; dx++) for (let dy = -LMK.near; dy <= LMK.near; dy++) { const k = (x + dx) + '_' + (y + dy); if (idx.packs[k]) keys.push(k); } }
  for (const k of keys) { const pk = await open(k); if (pk && pk.n) searchPack(pk, pq, at, out); }
  // ближчі — вище (точніший збіг назви важить як ближчий); ту саму назву поруч (дві точки однієї мережі за 100 м) двічі не показуємо
  out.sort((a, b) => (a.w == null ? a.d : a.w) - (b.w == null ? b.d : b.w));
  const res = [];
  for (const r of out) { if (res.some(x => x.label === r.label && Math.hypot((x.lat - r.lat) * 111320, (x.lon - r.lon) * 71500) < 150)) continue; res.push(r); if (res.length >= limit) break; }
  return res;
}

/* ---------- уздовж рейсу (для «Орієнтир») ---------- */
// Рахується раз на рейс у фоні: пачки вздовж лінії, і в кожній — лише точки ближче maxOff (сітка 0,02°, як alongRoute у stopsdb.js).
// Рядок: { r: [lat, lon, група, підпис, чи є власна назва], d, off }
const route = { idx: null, rows: null, busy: false, retryAt: 0, part: null };
export function routeRows(idx) {
  if (!idx) return null;
  if (route.idx === idx) return route.rows;
  const part = route.part === idx ? route.rows : null;
  if (!route.busy && Date.now() >= route.retryAt) prepRoute(idx);
  return part;
}
async function prepRoute(idx, maxOff = 450) {
  route.busy = true; const my = idx;
  try {
    const cell = 0.02, grid = new Map(), keys = new Set(), key = (la, lo) => Math.floor(la / cell) + ':' + Math.floor(lo / cell);
    for (let d = 0; d <= idx.total; d += 250) {
      const p = idx.at(d), g = key(p.lat, p.lon); let a = grid.get(g); if (!a) grid.set(g, a = []); a.push([p.lat, p.lon, d]);
      keys.add(packX(p.lon) + '_' + packY(p.lat));
    }
    const out = []; let missing = false;
    for (const k of keys) {
      const pk = await open(k); if (!pk) { missing = true; continue; }
      for (let i = 0; i < pk.n; i++) {
        const la = pk.lat[i], lo = pk.lon[i], ci = Math.floor(la / cell), cj = Math.floor(lo / cell); let best = null, bd = maxOff;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
          const a = grid.get((ci + di) + ':' + (cj + dj)); if (!a) continue;
          for (const q of a) { const dd = Math.hypot((q[0] - la) * 111000, (q[1] - lo) * 71500); if (dd < bd) { bd = dd; best = q; } }
        }
        if (best) { const kd = kindOf(pk.kind[i]), nm = pk.names[pk.name[i]]; out.push({ r: [la, lo, kd[0], nm || kd[2] || '', !!nm], d: best[2], off: Math.round(bd) }); }
      }
    }
    // якоїсь пачки ще немає (мережі не було, дані ще не зібрані) — не запам'ятовуємо, спробуємо за хвилину
    if (missing) { route.retryAt = Date.now() + 60000; if (out.length) { route.rows = out.sort((a, b) => a.d - b.d); route.part = my; lmk.ver++; bus.emit('lmk', { route: out.length, part: true }); } }
    else { route.idx = my; route.rows = out.sort((a, b) => a.d - b.d); lmk.ver++; bus.emit('lmk', { route: out.length }); }
  } catch (e) { lmk.err = String(e && e.message || e).slice(0, 80); }
  route.busy = false;
}

/* ---------- сама, без дотиків: уся Україна в телефоні ---------- */
// Як номери будинків: щойно є мережа, кладемо в телефон усі пачки й раз на місяць оновлюємо; мобільна мережа з
// «Економією трафіку» — чекаємо на Wi-Fi (пачку свого району беремо однаково, коли вона потрібна).
let autoAt = 0, autoRun = null, fullFor = '';
export function auto(force = false) { if (!autoRun) autoRun = auto1(force).catch(() => 'fail').finally(() => { autoRun = null; }); return autoRun; }
async function auto1(force) {
  if (lmk.busy || !bases().length) return 'skip';
  if (!P.online()) return 'offline';
  if (!force && Date.now() - autoAt < LMK.gapMs) return 'later';
  if (cellular() && dataSaver()) return 'wifi';
  autoAt = Date.now();
  const idx = await index(force); if (!idx) return 'noindex';
  if (fullFor === idx.date) return 'full';
  const hv = await have(), todo = Object.keys(idx.packs).filter(k => hv.get(k) !== idx.date);
  if (!todo.length) { fullFor = idx.date; return 'full'; }
  lmk.busy = true; lmk.done = Object.keys(idx.packs).length - todo.length; lmk.total = Object.keys(idx.packs).length; lmk.err = '';
  log('info', 'орієнтири: кладу в телефон ' + todo.length + ' пачок (дані від ' + idx.date + ')');
  let i = 0, fail = null;
  const worker = async () => { while (i < todo.length && !fail) { const k = todo[i++]; try { const gz = await get(k + '.bin.gz'); await put(k, gz, idx.date); parsed.delete(k); lmk.done++; } catch (e) { fail = e; } } };
  await Promise.all([worker(), worker(), worker()]);
  lmk.busy = false;
  if (fail) { lmk.err = String(fail && fail.message || fail).slice(0, 80); log('warn', 'орієнтири: не все завантажено — ' + lmk.err + '; спробую згодом'); bus.emit('lmk', { auto: 'fail' }); return 'fail'; }
  const c = await store(); if (c) for (const [k] of hv) if (!idx.packs[k]) await c.delete(url(k));
  fullFor = idx.date; autoAt = 0; lmk.ver++; route.idx = null; route.retryAt = 0;      // тепер усе в телефоні — орієнтири рейсу перерахувати
  log('info', 'орієнтири: уся Україна в телефоні — ' + idx.total + ' місць');
  bus.emit('lmk', { auto: 'done', total: idx.total, first: hv.size === 0 });
  return 'done';
}
export async function info() {
  const idx = await index(), hv = await have(), all = idx ? Object.keys(idx.packs) : [];
  let n = 0, bytes = 0; if (idx) for (const k of all) if (hv.get(k) === idx.date) { n += idx.packs[k][0]; bytes += idx.packs[k][1]; }
  return { index: idx ? { date: idx.date, total: idx.total, bytes: idx.bytes, packs: all.length, groups: idx.groups } : null, have: hv.size, n, bytes, busy: lmk.busy, err: lmk.err };
}
export function init() {
  setTimeout(() => { auto().catch(() => {}); }, LMK.startMs);
  setInterval(() => { auto().catch(() => {}); }, 10 * 60e3);
  addEventListener('online', () => setTimeout(() => { auto().catch(() => {}); }, 4000));
  // пачки старого формату (1.1.59) більше не потрібні
  setTimeout(() => { try { if (typeof caches !== 'undefined') for (const c of OLD_CACHES) caches.delete(c).catch(() => {}); localStorage.removeItem('reis.lmkIdx'); } catch (_) {} }, 20000);
}
export const _test = { route, parsed, keysFor, packX, packY, open, reset: () => { parsed.clear(); mem.clear(); route.idx = null; route.rows = null; route.part = null; lmk.index = null; lmk.indexAt = 0; fullFor = ''; autoAt = 0; idxTried = 0; } };
