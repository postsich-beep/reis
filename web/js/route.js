// Рейси: пошук адрес, маршрут для фури (Valhalla), регіони на шляху, збереження.
import { bus, log, S, db, hav, decodePolyline6, RouteIndex, uid, sleep, TRUCK_MAX_T } from './core.js';
import { getJson, http } from './platform.js';
import { t } from './i18n.js';
import { withGates, warmGates, scoreRoutes, applyEstimate } from './gates.js';
import { hz, hazardsAlong, load as loadHazards, indexOf as routeIdx } from './roads.js';

const PHOTON = 'https://photon.komoot.io';
const UA_BBOX = '22.0,44.0,40.5,52.7';

/* ---------- пошук місця ---------- */
// (1.1.40) opts.box — спершу шукаємо «біля мене»: рамка ±0,6° навколо якоря (near). Прийшло менше трьох відповідей — другий запит
// на всю Україну. Раніше був один запит на всю країну, 20 відповідей: вулиць Шевченка тисячі, і своя могла не потрапити в ці 20.
// opts.addr — запит схожий на адресу: у рамці просимо лише будинки й вулиці (layer=house, layer=street), без магазинів і сіл.
export const NEAR_BOX = 0.6;
export async function geocode(q, near, opts = {}) {
  q = q.trim(); if (!q) return [];
  const m = q.match(/^\s*(-?\d{1,2}[.,]\d+)\s*[,; ]\s*(-?\d{1,3}[.,]\d+)\s*$/);     // «49.99, 36.23»
  if (m) { const lat = +m[1].replace(',', '.'), lon = +m[2].replace(',', '.'); return [{ lat, lon, label: lat.toFixed(5) + ', ' + lon.toFixed(5), sub: '' }]; }
  const has = near && near.lat != null;
  const one = async (bbox, layers) => {
    let url = PHOTON + '/api/?q=' + encodeURIComponent(q) + '&limit=20&bbox=' + bbox;
    if (has) url += '&lat=' + near.lat.toFixed(4) + '&lon=' + near.lon.toFixed(4);
    return photonParse(await photon(url, layers), q, near);
  };
  let first = [];
  if (opts.box && has) {
    const b = [near.lon - NEAR_BOX, near.lat - NEAR_BOX, near.lon + NEAR_BOX, near.lat + NEAR_BOX].map(v => v.toFixed(3)).join(',');
    first = await one(b, opts.addr ? ['house', 'street'] : null);
    if (first.length >= 3) return rankPlaces(first.slice(0, 12), q, near, { mode: opts.mode });
  }
  const all = await one(UA_BBOX, null);
  const same = (a, b) => Math.abs(a.lat - b.lat) < 2e-4 && Math.abs(a.lon - b.lon) < 3e-4 && a.label === b.label;
  return rankPlaces(first.concat(all.filter(r => !first.some(f => same(f, r)))).slice(0, 16), q, near, { mode: opts.mode });
}
function photonParse(j, q, near) {
  const nq = normName(q);
  const out = (j.features || []).map((f, i) => {
    const p = clean(f.properties || {}), c = f.geometry.coordinates;
    const name = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || p.city || '';
    const sub = [p.street && p.name ? [p.street, p.housenumber].filter(Boolean).join(' ') : '', p.city !== name ? p.city : '', p.county, p.state].filter(Boolean).join(', ');
    // лише Україна: у прямокутник пошуку потрапляють і шматки Росії та Білорусі
    const ua = p.countrycode ? p.countrycode === 'UA' : /укра|ukrain|украин/i.test(p.country || '');
    // великі міста — вище за однойменні села поблизу («Львов» = Львів, а не село під Бєлгородом)
    const kind = p.osm_key === 'place' ? ({ city: 50, town: 38, village: 22, suburb: 16, hamlet: 10 }[p.osm_value] || 12) : 6;
    const nn = normName(name), exact = nn === nq ? 30 : nn.startsWith(nq) ? 10 : 0;
    const close = near && near.lat != null && Math.hypot((c[1] - near.lat) * 111, (c[0] - near.lon) * 71) < 40 ? 6 : 0;
    // (1.1.29) вулиця без номера — у пошуку під нею кнопка «Вказати номер будинку»; місто — щоб шукати номер саме там
    const street = (p.osm_key === 'highway' || p.type === 'street') && !p.housenumber, city = p.city || p.town || p.village || p.locality || '';
    const place = p.osm_key === 'place' ? p.osm_value || '' : '';
    // (1.1.40) номер будинку й назва вулиці окремо — щоб порядок знав, чи збігся саме номер
    return { lat: c[1], lon: c[0], label: name, sub, ua, street, city, place, house: p.housenumber || '', road: p.street || (street ? name : ''), score: kind + exact + close + (20 - i) * 0.5 };
  }).filter(x => x.label && x.ua);
  return out.sort((a, b) => b.score - a.score).slice(0, 12).map(({ lat, lon, label, sub, street, city, place, house, road }) => ({ lat, lon, label, sub, street, city, place, house, road }));
}
/* ---------- (1.1.40) порядок результатів «від людини» ----------
   Раніше (1.1.30): міста з такою назвою — від більшого; решта — суто від ближнього до «точки відліку», а без GPS точкою була середина
   карти. Програма сама переносила карту в Довжанськ на перших літерах «Довженка» — і першим ставав адрес у Донецьку.
   Тепер бал кожного результату:
     текст: 30 — збіглися вулиця й номер; 0 — лише вулиця (номера не набрано або в результата його немає); −40 — збіг частковий;
     + 100 × вага якоря × близькість до якоря (якір — де людина: GPS 1; останнє місце 0,8 / 0,5; домашній район 0,6);
     + 40 × частка дому × близькість до дому;
     + історія: це місце вже вибирали — +40…60; місто з недавніх — +15.
   близькість(d) = max(0; 1 − log2(1 + d / 5 км) / 8): 0 км → 1; 5 → 0,88; 35 → 0,63; 155 → 0,38; 635 → 0,13; від 1275 км → 0.
   Далеке місце першим — коли в запиті назване місто (якір переноситься туди) або поблизу нічого немає. Без якоря — порядок сервера.
   (1.1.62) Цим балом тепер упорядковано все, КРІМ населених пунктів у звичайному пошуку: вони — згори й за помітністю (див.
   rankPlaces нижче); із позначкою «Поруч» — усе за цим балом. */
export const nearK = km => Math.max(0, 1 - Math.log2(1 + Math.max(0, km) / 5) / 8);
export const HOUSE_RE = /^№?\d{1,4}[\p{L}]?(?:[\/-]\d{1,4}[\p{L}]?)?$/u;
export const STREET_W = /^(вул|вулиця|вулиці|просп|проспект|пров|провулок|пл|площа|бульв|бульвар|шосе|ул|улица|пр|пр-т|майдан|узвіз|тупик|проїзд|набережна|street|st)\.?$/i;
const houseNorm = s => String(s || '').toLowerCase().replace(/^№/, '').replace(/[\s-]/g, '').replace(/[«»"']/g, '');
/** Запит → слова вулиці (без «вул.», «просп.») і номер будинку. */
export function queryParts(q) {
  const words = String(q || '').split(/[\s,]+/).filter(Boolean);
  let house = '', hi = -9;
  const st = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (HOUSE_RE.test(w)) { if (!house) { house = w; hi = i; } continue; }
    if (i === hi + 1 && /^[\p{L}]$/u.test(w)) { house += w; continue; }   // «6 а» → «6а»
    if (STREET_W.test(w)) continue;
    st.push(w);
  }
  return { words: st.map(normName).join(' ').split(' ').filter(Boolean), house: houseNorm(house), text: st.join(' ') };
}
function textScore(x, qp) {
  if (!qp.words.length && !qp.house) return 0;
  if (x.local) return qp.house ? -40 : 0;                     // населений пункт на запит з номером будинку — збігся лише збоку
  const ws = normName([x.label, x.road].filter(Boolean).join(' ')).split(' ');
  if (!qp.words.every(t => ws.some(w => w.startsWith(t)))) return -40;
  if (!qp.house) return 0;
  if (!x.house) return 0;
  return houseNorm(x.house) === qp.house ? 30 : -40;
}
const kmOf = (a, b) => hav(a, b) / 1000;
/** Оцінювач: q — запит (без назви міста, якщо місто назване), ref — якір { lat, lon, c } (c — вага, без неї 1);
    o.home — { lat, lon, s } (s — частка дому); o.hist — [{ lat, lon, n, city }]. Повертає { score, settle, prom, text } для результату. */
export function scorer(q, ref, o = {}) {
  const qp = queryParts(q);
  const nq = normName(qp.text || String(q || '').split(',')[0]);
  const has = ref && ref.lat != null, c = has ? (ref.c == null ? 1 : ref.c) : 0, home = o.home && o.home.lat != null ? o.home : null, hist = o.hist || [];
  const score = x => {
    let s = textScore(x, qp) + (x.adj || 0);                  // adj — поправка джерела (без мережі: будинок далі від лінії вулиці — нижче)
    if (has) s += 100 * c * nearK(kmOf(ref, x));
    if (home) s += 40 * (home.s == null ? 1 : home.s) * nearK(kmOf(home, x));
    const h = hist.find(y => hav(y, x) < 150);
    if (h) s += 30 + 10 * Math.min(3, h.n || 1);
    else if (x.city && hist.some(y => y.city && normName(y.city) === normName(x.city))) s += 15;
    return Math.round(s * 10) / 10;
  };
  // (1.1.62) населений пункт, що підходить до набраного (і запит — не адреса з номером): у звичайному пошуку такі — згори
  const settle = x => {
    if (!settleKind(x) || qp.house) return 0;
    return x.local ? 1 : nq && normName(x.label).startsWith(nq) ? 1 : 0;
  };
  const prom = x => {
    const k = settleKind(x), pop = Math.max(x.pop || 0, PROM.floor[k] || PROM.floor.v), same = normName(x.label) === nq || (!!x.alt && normName(x.alt) === nq);
    return Math.round((PROM.pop * Math.log10(pop) + (isCenter(x) ? PROM.center : 0) + (has ? PROM.near * c * nearK(kmOf(ref, x)) : 0)
      + (same || x.m === 3 ? PROM.exact : x.local && x.m === 1 ? PROM.inner : 0)) * 10) / 10;
  };
  return { qp, score, settle, prom, text: x => textScore(x, qp) };
}
/* ---------- (1.1.62) два порядки: «як Google» і «Поруч» ----------
   Слова власника 03.12 (з Первомайська шукав Миколаїв — у списку вулиці Первомайська): «спершу хай перевіряє обласні центри, міста,
   потім міста менші, потім вулиці… якщо позначки немає — звичайний пошук, як у Google: набираю "Львів" — це Львів. Ставиш
   позначку "поруч" — шукає Київську вулицю чи ще щось поруч».
   • Звичайний (без позначки): населені пункти, що підходять до набраного, — згори, за ПОМІТНІСТЮ; усе решта (вулиці, адреси,
     заклади) — під ними, від ближчого. Помітність = 20 × lg(населення) + 15 обласному центру + до 30 за близькість (між рівними
     за розміром вище ближчий) + 100, коли назву набрано цілком (а не перші літери), − 40, коли набране — лише слово всередині
     назви. Запит з номером будинку — адреса: там населені пункти вперед не виходять, усе від ближчого, як і було.
   • «Поруч» (o.mode === 'near'): усе — від ближчого до якоря; великі далекі міста вперед не виходять.
   Це змінює 1.1.30 / 1.1.40 («за першими літерами вперед виходять лише міста від 100 тисяч, решта — від ближчого»). */
export const PROM = { pop: 20, center: 15, near: 30, exact: 100, inner: -40, floor: { c: 50000, t: 3000, v: 300 } };
const settleKind = x => x.kind || ({ city: 'c', town: 't', village: 'v', hamlet: 'v', suburb: 'v' }[x.place] || '');
const isCenter = x => settleKind(x) === 'c' && Object.values(OBLAST_CENTER).some(c => Math.abs(c[0] - x.lat) < 0.09 && Math.abs(c[1] - x.lon) < 0.14);
export function rankPlaces(list, q, ref, o = {}) {
  const S1 = scorer(q, ref, o), near = o.mode === 'near';
  return list.map((x, i) => { const g = near ? 0 : S1.settle(x); return { x, i, g, p: g ? S1.prom(x) : 0, s: S1.score(x) }; })
    .sort((a, b) => (b.g - a.g) || (a.g ? b.p - a.p : b.s - a.s) || (a.i - b.i)).map(o => o.x);
}
// (1.1.29) Назви — мовою місцевості (в Україні — українською), а не мовою телефона: без lang сервер брав мову з налаштувань телефона й
// віддавав «Lviv», «Chukarina». Якщо сервер колись не прийме lang=default — питаємо без нього.
// (1.1.40) layer (лише будинки й вулиці) — так само: сервер не прийняв (400) — питаємо без layer і більше його не шлемо.
let layerOk = true;
async function photon(url, layers) {
  const L = layers && layers.length && layerOk ? layers.map(l => '&layer=' + l).join('') : '';
  try { return await getJson(url + L + '&lang=default', { timeout: 12000 }); }
  catch (e) {
    if (e.status !== 400) throw e;
    if (L) { try { const j = await getJson(url + '&lang=default', { timeout: 12000 }); layerOk = false; log('warn', 'пошук: сервер не приймає layer — питаю без нього'); return j; } catch (e2) { if (e2.status !== 400) throw e2; } }
    return getJson(url, { timeout: 12000 });
  }
}
// У даних OSM буває кілька значень через «;» («Chukarina;School») — беремо перше
const CLEAN = ['name', 'street', 'city', 'town', 'village', 'locality', 'county', 'state', 'district'];
function clean(p) { const o = { ...p }; for (const k of CLEAN) if (typeof o[k] === 'string') o[k] = o[k].split(';')[0].trim(); return o; }
// Порівняння назв без різниці між українським і російським написанням (Львів/Львов, Київ/Киев).
export function normName(s) {
  return String(s || '').toLowerCase().replace(/[ʼ'’`\-ьъ]/g, '')
    .replace(/їв(?=\s|$)/g, 'ев').replace(/ів(?=\s|$)/g, 'ов')
    .replace(/[іїиый]/g, 'и').replace(/[еєэё]/g, 'е').replace(/ґ/g, 'г')
    .replace(/(.)\1+/g, '$1').replace(/\s+/g, ' ').trim();
}

export async function reverse(lat, lon) {
  const j = await photon(PHOTON + '/reverse?lat=' + lat.toFixed(5) + '&lon=' + lon.toFixed(5));
  const p = j.features && j.features[0] && clean(j.features[0].properties || {});
  return p ? { name: p.name || '', city: p.city || p.town || p.village || p.name || '', county: p.county || '', state: p.state || '', cc: p.countrycode || '' } : null;
}

/* ---------- області України ---------- */
export const OBLASTS = [
  ['vinnytsia', 'Вінницька', 'Винницкая', 'вінни|винниц|vinny|вінничч'], ['volyn', 'Волинська', 'Волынская', 'волин|волын|volyn'],
  ['dnipro', 'Дніпропетровська', 'Днепропетровская', 'дніпроп|днепроп|dnipro|дніпровщ|дніпр(о|і|а)(\\s|,|\\.|$)'], ['donetsk', 'Донецька', 'Донецкая', 'донец|донеч|donet'],
  ['zhytomyr', 'Житомирська', 'Житомирская', 'житомир|zhytomyr'], ['zakarpattia', 'Закарпатська', 'Закарпатская', 'закарпат|zakarpat'],
  ['zaporizhzhia', 'Запорізька', 'Запорожская', 'запоріз|запоріж|запорож|zapori'], ['ivano-frankivsk', 'Івано-Франківська', 'Ивано-Франковская', 'франків|франков|frankiv|прикарпат'],
  ['kyiv', 'Київська', 'Киевская', 'київ|киев|kyiv|kiev'], ['kirovohrad', 'Кіровоградська', 'Кировоградская', 'кіровоград|кировоград|kirovo|кропивниц'],
  ['luhansk', 'Луганська', 'Луганская', 'луган|luhan'], ['lviv', 'Львівська', 'Львовская', 'львів|львов|lviv'],
  ['mykolaiv', 'Миколаївська', 'Николаевская', 'миколаїв|николаев|mykola'], ['odesa', 'Одеська', 'Одесская', 'одес|odes'],
  ['poltava', 'Полтавська', 'Полтавская', 'полтав|poltav'], ['rivne', 'Рівненська', 'Ровенская', 'рівнен|ровен|rivne|рівне|рівного'],
  ['sumy', 'Сумська', 'Сумская', 'сумськ|сумск|sumy|sumsk|сумщ|суми|сумах'], ['ternopil', 'Тернопільська', 'Тернопольская', 'терноп|ternop'],
  ['kharkiv', 'Харківська', 'Харьковская', 'харків|харьков|khark'], ['kherson', 'Херсонська', 'Херсонская', 'херсон|kherson'],
  ['khmelnytskyi', 'Хмельницька', 'Хмельницкая', 'хмельн|khmel'], ['cherkasy', 'Черкаська', 'Черкасская', 'черкас|черкащ|cherkas'],
  ['chernivtsi', 'Чернівецька', 'Черновицкая', 'чернівец|черновиц|chernivts|буковин'], ['chernihiv', 'Чернігівська', 'Черниговская', 'чернігів|чернигов|chernihiv'],
  ['crimea', 'АР Крим', 'АР Крым', 'крим|крым|crimea']
].map(([id, uk, ru, re]) => ({ id, uk, ru, re: new RegExp(re, 'i') }));
// Обласні центри: куди ставити позначку, якщо подія стосується всієї області.
export const OBLAST_CENTER = {
  vinnytsia: [49.233, 28.468], volyn: [50.747, 25.325], dnipro: [48.464, 35.046], donetsk: [48.723, 37.556], zhytomyr: [50.254, 28.658],
  zakarpattia: [48.621, 22.288], zaporizhzhia: [47.838, 35.139], 'ivano-frankivsk': [48.922, 24.711], kyiv: [50.45, 30.523], kirovohrad: [48.508, 32.262],
  luhansk: [48.948, 38.49], lviv: [49.839, 24.029], mykolaiv: [46.975, 31.994], odesa: [46.482, 30.723], poltava: [49.588, 34.551], rivne: [50.619, 26.252],
  sumy: [50.907, 34.798], ternopil: [49.553, 25.594], kharkiv: [49.993, 36.23], kherson: [46.635, 32.616], khmelnytskyi: [49.422, 26.996],
  cherkasy: [49.444, 32.059], chernivtsi: [48.292, 25.935], chernihiv: [51.498, 31.289], crimea: [44.952, 34.102]
};
// Пошук населеного пункту (не вулиці, не магазину) в межах України.
export async function placeSearch(q) {
  const url = PHOTON + '/api/?q=' + encodeURIComponent(q) + '&limit=4&bbox=' + UA_BBOX +
    '&osm_tag=place:city&osm_tag=place:town&osm_tag=place:village&osm_tag=place:hamlet&osm_tag=place:suburb';
  const j = await photon(url);
  return (j.features || []).map(f => ({ name: (f.properties || {}).name || '', state: (f.properties || {}).state || '', lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] })).filter(x => x.name);
}
export const townName = x => typeof x === 'string' ? x : (x && x.name) || '';
export const oblastOf = s => { if (!s) return null; const o = OBLASTS.find(o => o.re.test(s)); return o ? o.id : null; };
export const oblastName = id => { const o = OBLASTS.find(o => o.id === id); return o ? (S.lang === 'ru' ? o.ru : o.uk) : id; };

/* ---------- маршрут ---------- */
// Дороги зі знаком «рух вантажівок заборонено» (hgv=no в OpenStreetMap). Буває, що знак є, а іншої дороги немає — і всі фури
// їздять саме нею (Івано-Франківськ). «М'який» рейс (1.1.12): такі дороги дозволені, але кожен в'їзд на них «коштує» кілька хвилин,
// тож сервер веде ними лише тоді, коли об'їзд справді довгий. Висота, маса, довжина й небезпечний вантаж перевіряються, як і завжди.
export const HGV_SOFT = { ask: 600, go: 120 };            // «ціна» в'їзду під знак, секунд: варіант на вибір / «їхати завжди»
// (1.1.31) Дороги «як у Google»: траси М і Е — у пріоритеті (use_highways 1; за замовчуванням сервер їм переваги не дає),
// польові дороги (track), житлові зони (living street) і проїзди дворами/до заправок (service) — лише коли інакше ніяк,
// ґрунт і щебінь — лише на початку чи в кінці шляху, коли без них не під'їхати. (1.1.66) Заборону exclude_unpaved шлемо вже не
// завжди, а лише другим запитом, коли в першій відповіді справді є ґрунт посередині шляху, — див. «ґрунт посередині шляху» нижче.
export const ROAD_PREF = { use_highways: 1, use_tracks: 0, use_living_streets: 0, service_penalty: 30, exclude_unpaved: true };
// (1.1.39) ЧОМУ ШЛЯХ БУВ НЕ ТАКИЙ, ЯК У GOOGLE. Обмежувач швидкості фури (90) ми передавали серверу як top_speed — щоб час у дорозі
// був для фури. Але сервер (Valhalla) цим параметром ще й ВИБИРАЄ дороги: кожній дорозі, де їздять швидше за top_speed, він
// додає до «ціни» 5 % за кожен км/год понад нього (SpeedPenalty у sif/dynamiccost.h: (швидкість − top_speed) × 0,05).
// Дорога 110 км/год при обмежувачі 90 ставала вдвічі «дорожчою», автомагістраль 130 — утричі. Тобто найкращі траси (М-05, М-06,
// об'їзні з розділювачем) програма обминала старими дорогами через села — «гіршими й довшими», як і писав водій. Google так
// не робить: він веде найшвидшим шляхом для легковика, головними трасами.
// Тепер top_speed серверу не передаємо взагалі: дороги він вибирає, як для звичайної машини, — так само, як Google.
// А час у дорозі для фури з обмежувачем рахуємо самі (truckTime нижче).
export function truckOptions(soft = 0) {
  const t = S.truck, o = { height: +t.height, width: +t.width, length: +t.length, weight: Math.min(+t.weight, TRUCK_MAX_T), axle_load: +t.axle, hazmat: !!t.hazmat };
  if (soft > 0) o.hgv_no_access_penalty = soft;            // менше 43200 — сервер дозволяє дороги без доступу для фур, із цим штрафом
  return { ...ROAD_PREF, ...o };
}
// (1.1.28) «Як Google» (було «на свій розсуд»): фура їде дорогами загального користування — обмежень для фур сервер не враховує
// (costing auto). (1.1.39) Дороги вибираються точно як для легковика — без top_speed; час для фури рахуємо самі.
// (п. 28, 29.11) dims — рейс «як Google» для ФУРИ: серверу йдуть ще й габарити (висота, ширина, довжина). Valhalla перевіряє їх і для
// легковика (autocost.cc, ModeSpecificAllowed: maxheight / maxwidth / maxlength) — низький міст чи вузький проїзд він обмине, а
// дороги вибирає так само, як для легковика. Масу (weight) не шлемо: міські знаки 3,5 т повернули б об'їзди, як у «суворо».
// Чи приймає це публічний сервер — перевіряється лише на телефоні; для «Легкової» нічого не міняється.
function autoOptions(dims = false) {
  const t = S.truck || {}, o = { ...ROAD_PREF };
  if (dims) { if (+t.height > 0) o.height = +t.height; if (+t.width > 0) o.width = +t.width; if (+t.length > 0) o.length = +t.length; }
  return { auto: o };
}
// Обмежувач фури, км/год (0 — легковик або вимкнено)
export const limiterKmh = () => { if (S.vehicle === 'auto') return 0; const v = +((S.truck || {}).vmax); return v > 0 ? v : 0; };
/* (1.1.39) Час у дорозі для фури з обмежувачем — на маршруті, вибраному «як для легковика».
   Сервер дає для кожного відрізка (маневру) довжину й час, тобто середню швидкість легковика v. Фура їде не швидше за обмежувач L.
   Просто обрізати середню не можна: на відрізку «80 км трасою 110 + 20 км селами 50» середня 89 — нібито нижча за 90, а фура
   насправді їде його на 14 % довше. Тому «м'який мінімум»: vф = (v⁻⁶ + L⁻⁶)^(−1/6). Він дає 88 замість 90 на чистій магістралі
   (130), 80 на мішаному відрізку із середньою 89 і майже не чіпає повільні (50 → 49,8). Похибка проти точного розрахунку — кілька %. */
export function truckTime(r, kmh = limiterKmh()) {
  if (!r || !(kmh > 0) || r.timeSrv != null) return r;
  const L = kmh / 3.6; let add = 0;
  for (const m of r.mans || []) {
    if (!(m.len > 0) || !(m.time > 0)) continue;
    const v = m.len / m.time, vt = Math.pow(Math.pow(v, -6) + Math.pow(L, -6), -1 / 6), t2 = m.len / vt;
    add += t2 - m.time; m.timeSrv = m.time; m.time = t2;
  }
  r.timeSrv = r.time; r.time = Math.round(r.time + add);
  return r;
}
/* ---------- (1.1.66) ґрунт посередині шляху: вирішуємо самі, а не забороною на сервері ----------
   Було (1.1.31): серверу завжди йшло exclude_unpaved — «жодного ґрунту посередині шляху». Але «ґрунтом» сервер (Valhalla) вважає й
   асфальт, про який в OpenStreetMap записано лише «погане покриття»: smoothness=bad без surface він читає як Surface::kCompacted
   (pbfgraphparser.cc), а це вже unpaved. Таку ділянку державної дороги він забороняв НАСКРІЗЬ: рейс обминав пряму трасу селами й
   місцевими дорогами (у журналі водія 03.12 — 41 км замість 20), а точку на ній «підвозив» з іншого боку, з розворотом на межі ділянки.
   Позначок якості покриття на дорогах М, Н, Р, Т — тисячі кілометрів (web/data/hazards.json, вид «s»).
   Тепер: питаємо БЕЗ заборони. Сервер сам позначає маневри, де є ґрунт чи погане покриття (rough). Якщо посередині шляху таких
   немає або вони на державній дорозі (М, Н, Е, Р, Т) і про справжній ґрунт там у довіднику нічого (вид «u») — беремо цей шлях.
   Інакше — другий запит, уже із забороною (як було). Початок і кінець шляху ґрунтом — можна, як і раніше. */
export const DIRT = { edge: 10000 };       // «початок» і «кінець» шляху, де ґрунт дозволено: не довше стількох метрів кожен
/** Скільки метрів справжнього ґрунту посередині шляху (0 — немає). Державна дорога з позначкою лише про якість покриття — не ґрунт. */
export function dirtMid(r) {
  const ms = ((r && r.mans) || []).filter(m => m.len > 0);
  if (!ms.some(m => m.rough)) return 0;
  let a = 0, b = ms.length - 1, la = 0, lb = 0;
  while (a <= b && ms[a].rough && la + ms[a].len <= DIRT.edge) la += ms[a++].len;
  while (b >= a && ms[b].rough && lb + ms[b].len <= DIRT.edge) lb += ms[b--].len;
  let dirt = 0, cum = null, hzs = null;
  for (let i = a; i <= b; i++) {
    const m = ms[i]; if (!m.rough) continue;
    if (roadCat(m.streets) === 'c') { dirt += m.len; continue; }             // місцева дорога чи вулиця без номера траси
    if (!hz.ready) continue;                                                // довідника ще немає — державній дорозі віримо
    if (!cum) { const ix = routeIdx(r); cum = ix && ix.cum; hzs = hazardsAlong(r); }
    if (!cum) continue;
    const d0 = cum[m.i0] || 0, d1 = cum[Math.min(m.i1, cum.length - 1)] || d0;
    if (hzs.some(h => h.kind === 'u' && h.d1 > d0 && h.d0 < d1)) dirt += m.len;   // у OSM прямо записано: ґрунт, щебінь
  }
  return dirt;
}
const hasRough = r => (r.mans || []).some(m => m.rough);
// pts: [{lat,lon,type}], перший і останній — зупинки, проміжні — «through» (маршрут проходить крізь точку)
// snap — «чіпляти» точки лише за дороги не нижче цього класу ('unclassified' — без дворів, заправок, житлових вуличок;
// 'tertiary' — лише траси й проспекти) і лише за добре з'єднані ділянки
// paved — стежити, щоб посередині шляху не було ґрунту (див. вище); false — брати шлях, який дав сервер (у глушині буває лише ґрунт)
// dims — рейс «як Google» для фури: габарити в запиті auto (див. autoOptions)
export async function requestRoute(pts, heading, costing = 'truck', alternates = 0, snap = null, soft = 0, paved = true, dims = false) {
  const locations = pts.map((p, i) => {
    const l = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), type: (i === 0 || i === pts.length - 1) ? 'break' : 'through' };
    if (snap) { l.search_filter = { min_road_class: snap }; l.minimum_reachability = 300; }
    if (i === 0 && heading != null) { l.heading = Math.round(heading); l.heading_tolerance = 60; }
    // точка на вибраному маршруті: з напрямком руху, щоб на трасі з розділювачем не «прилипла» до зустрічної смуги
    else if (p.brg != null) { l.heading = Math.round(p.brg); l.heading_tolerance = 45; }
    if (p.rad) l.radius = p.rad;                            // «ворота»: дороги в цьому радіусі — на вибір сервера (потрібну смугу визначить курс)
    // (п. 30) «ворота»: чіпляти лише до дороги класу воріт (траса, магістральна вулиця), а не до дублера чи бічної вулиці поруч
    if (p.cls) { l.search_filter = { ...(l.search_filter || {}), min_road_class: p.cls }; }
    return l;
  });
  const opts = costing === 'truck' ? { truck: truckOptions(soft) } : costing === 'auto' ? autoOptions(dims) : {};
  const ask = async noDirt => {
    const body = { locations, costing, costing_options: {}, units: 'kilometers', language: S.lang === 'ru' ? 'ru-RU' : 'uk-UA', directions_type: 'instructions' };
    for (const k in opts) { body.costing_options[k] = { ...opts[k] }; if (!noDirt) delete body.costing_options[k].exclude_unpaved; }
    if (alternates > 0 && pts.length === 2) body.alternates = alternates;      // запасні варіанти — лише для А → Б без проміжних
    // GET із параметром json — «простий» запит, сервер відповідає сторінкам без попередньої перевірки CORS.
    // (1.1.68) кожен запит до сервера маршрутів — у журнал розробника: скільки чекали й чим закінчилось (журнал 05.12: після «Я тут»
    // новий рейс прийшов за 5,5 хв, а чому — не видно; поганий зв'язок чи сервер — тепер буде видно)
    const t0 = Date.now(), done = (ok, x = {}) => bus.emit('routeReq', { ok: ok ? 1 : 0, ms: Date.now() - t0, costing, noDirt: noDirt ? 1 : 0, ...x });
    let r; try { r = await http(S.routeUrl.replace(/\/+$/, '') + '/route?json=' + encodeURIComponent(JSON.stringify(body)), { timeout: 45000 }); }
    catch (e) { done(false, { err: String(e && e.message || e).slice(0, 60) }); throw e; }
    let j; try { j = JSON.parse(r.text); } catch (_) { done(false, { code: r.status }); throw new Error('HTTP ' + r.status); }
    if (r.status !== 200 || !j.trip) { done(false, { code: j.error_code || r.status }); const e = new Error(j.error || ('HTTP ' + r.status)); e.code = j.error_code; throw e; }
    done(true);
    const main = truckTime(parseTrip(j.trip));
    main.alts = [];
    for (const a of j.alternates || []) { try { if (a && a.trip) main.alts.push(truckTime(parseTrip(a.trip))); } catch (_) {} }
    return main;
  };
  const free = await ask(false);
  if (!paved || !(costing === 'truck' || costing === 'auto')) return free;
  // (1.1.66) ґрунт посередині шляху — дивимось самі. Довідник проблемних місць потрібен, лише коли сервер позначив щось як «rough».
  if (!hz.ready && (hasRough(free) || free.alts.some(hasRough))) { try { await Promise.race([loadHazards(), sleep(1500)]); } catch (_) {} }
  const bad = dirtMid(free);
  if (!bad) {
    const n = free.alts.length; free.alts = free.alts.filter(a => !dirtMid(a));
    if (hasRough(free)) log('info', 'рейс: сервер позначив погане покриття чи ґрунт, але посередині шляху це лише державна дорога (або початок і кінець) — їдемо нею');
    if (free.alts.length < n) log('info', `рейс: запасних варіантів із ґрунтом посередині шляху відкинуто — ${n - free.alts.length}`);
    return free;
  }
  log('info', `рейс: посередині шляху ґрунт (${Math.round(bad / 100) / 10} км) — питаю сервер ще раз, без ґрунту`);
  await sleep(1100);                                         // публічний сервер — не частіше запиту на секунду
  try { return await ask(true); }
  catch (e) { log('warn', `рейс: без ґрунту посередині проїзду немає (${e.code || e.message}) — лишаю шлях із ґрунтом`); free.dirt = bad; return free; }
}
// Головні дороги маршруту для картки варіанта: «М-06, Н-01» — за довжиною
export function mainRoads(r, n = 3) {
  const m = new Map();
  for (const x of r.mans || []) for (const s of x.streets || []) {
    const ref = String(s).match(/^\s*([МНРТEМHPTE])\s*-?\s*(\d{1,3}(?:-\d{2})?)\s*$/i);
    if (ref) { const k = ref[1].toUpperCase().replace('M', 'М').replace('H', 'Н').replace('P', 'Р').replace('T', 'Т') + '-' + ref[2].padStart(2, '0'); m.set(k, (m.get(k) || 0) + (x.len || 0)); }
  }
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(x => x[0]);
}
/* ---------- (1.1.31) котрий варіант показати першим ----------
   Сервер рахує час за типовими швидкостями доріг і не знає, що дорога через села — це ями, «лежачі поліцейські», трактори й люди
   на узбіччі. Тому путівець через села в нього буває «швидшим» за трасу, хоча Google (і водій) знає, що трасою швидше.
   Перед показом перераховуємо: час на місцевих дорогах (без номера М/Н/Е/Р/Т) — на третину довший, на Р і Т — на десяту.
   Показуємо й далі час сервера; цей «реальний» — лише щоб вибрати, котрий варіант першим (вибраним). */
export const ROAD_SLOW = { a: 1, b: 1.1, c: 1.35 };
export function roadCat(names) {
  const n = (names || []).map(x => String(x).trim());
  if (n.some(x => /^(?:[МM]|[НH]|[ЕE])\s?-?\s?\d/.test(x))) return 'a';
  if (n.some(x => /^(?:[РP]|[ТT])\s?-?\s?\d/.test(x))) return 'b';
  return 'c';
}
// частки довжини маршруту за категоріями доріг: a — М, Н, Е; b — Р, Т; c — місцеві дороги й вулиці
export function roadShare(r) {
  const len = { a: 0, b: 0, c: 0 };
  for (const m of (r && r.mans) || []) len[roadCat(m.streets)] += m.len || 0;
  const tot = len.a + len.b + len.c;
  return tot > 0 ? { a: len.a / tot, b: len.b / tot, c: len.c / tot } : null;
}
// (1.1.39) Порядок варіантів рахуємо за часом СЕРВЕРА (timeSrv — як для легковика): Google теж ставить першим найшвидший для
// легковика. Час для фури з обмежувачем (time) — те, що показуємо на картці; на порядок він не впливає.
const srvT = x => x.timeSrv != null ? x.timeSrv : x.time;
export function realTime(r) {
  let t = 0, w = 0;
  for (const m of (r && r.mans) || []) { const mt = srvT(m); if (mt > 0) { t += mt; w += mt * ROAD_SLOW[roadCat(m.streets)]; } }
  return t > 0 ? srvT(r) * w / t : srvT(r);
}
// Перший — найменший «реальний» час; але не той, що за сервером набагато (на чверть і більше) повільніший за найшвидший.
export function rankRoutes(list) {
  const fast = Math.min(...list.map(srvT)), cap = fast * 1.25 + 120;
  return list.map((r, i) => ({ r, i, far: srvT(r) > cap ? 1 : 0, e: realTime(r) }))
    .sort((x, y) => (x.far - y.far) || (x.e - y.e) || (x.i - y.i)).map(o => o.r);
}
/* ---------- (п. 26, 29.11) журнал порядку варіантів: чому варіанти стоять саме так ----------
   Кожна побудова з варіантами (план рейсу, «Новий маршрут» у дорозі) пише сюди всі варіанти — і показані, і відкинутий четвертий:
   звідки (сервер чи ворота), км, час сервера, оцінка за класом доріг, частка головних, покриття квадратами, різкі повороти, червоні
   місця, головні дороги, місце в списку. П'ять останніх побудов лежать у телефоні (reis.routeLog) і в журналі «Лабораторії»;
   у «Деталях» — рядок «сервер 34 · клас 22 · 36 % · 5 пов.» на кожен варіант. */
const RLOG_KEY = 'reis.routeLog', RLOG_MAX = 5;
let rlog = null;
export function routeLog() {
  if (!rlog) { try { rlog = JSON.parse(localStorage.getItem(RLOG_KEY) || '[]'); } catch (_) { rlog = null; } if (!Array.isArray(rlog)) rlog = []; }
  return rlog;
}
// Червоні місця для фури на варіанті (null — довідник проблемних місць ще не завантажився)
export const redCount = x => hz.ready ? hazardsAlong(x).filter(h => h.level === 'red').length : null;
// Головні дороги варіанта; без номерних трас — назви найдовших вулиць
function roadsOf(x) {
  const m = mainRoads(x); if (m.length) return m.join(', ');
  const L = new Map(); for (const k of x.mans || []) if (k.street) L.set(k.street, (L.get(k.street) || 0) + (k.len || 0));
  return [...L].sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => e[0]).join(', ');
}
const min1 = v => v == null ? null : Math.round(v / 6) / 10;
function noteOrder(list, nShown, o) {
  const rows = list.map((x, i) => { const G = x.gate || {}; x.orderN = i + 1;
    return { n: i + 1, shown: i < nShown, src: G.cls ? 'ворота ' + G.cls + (G.end === 'a' ? ' біля старту' : ' біля фінішу') : 'сервер', km: Math.round(x.dist / 100) / 10, srv: min1(srvT(x)), truck: min1(x.timeTruck != null ? x.timeTruck : x.time),
      cls: min1(G.t), score: min1(G.score), major: G.major != null ? Math.round(G.major * 100) : null, cov: G.cov != null ? G.cov : null, turns: G.turns != null ? G.turns : null, red: x.red != null ? x.red : null, roads: roadsOf(x),
      card: x.est ? min1(x.time) : null }; });                                   // (п. 27) час на картці — оцінка за класом доріг і поворотами
  const meta = o.meta || {};
  const e = { at: Date.now(), kind: o.kind, from: o.from, km: o.km, tiles: meta.src ? `${meta.src}${meta.z ? ' z' + meta.z : ''}${meta.tiles != null ? ', квадратів ' + meta.tiles : ''}${meta.fails ? ', збоїв ' + meta.fails + (meta.last ? ' (' + meta.last + ')' : '') : ''}` : '', gates: meta.found ? meta.found.join(', ') : '', asked: meta.asked || 0, tried: (meta.tried || []).join('; '), info: o.info || '', est: !!o.est, rows };
  const l = routeLog(); l.push(e); while (l.length > RLOG_MAX) l.shift();
  try { localStorage.setItem(RLOG_KEY, JSON.stringify(l)); } catch (_) {}
  log('info', `порядок варіантів (${e.kind}${e.from ? ', у дорозі' : ''}, ${e.km} км по прямій${e.tiles ? '; карта ' + e.tiles : ''}${e.gates ? '; ворота ' + e.gates + ', запитів ' + e.asked : ''}; на картках — ${e.est ? 'оцінка за класом доріг і поворотами' : 'час сервера'}):`);
  for (const w of rows) log('info', `  ${w.n}${w.shown ? '' : ' (не показано)'}. ${w.src} · ${w.km} км · ${orderText(w).replace(/\u00a0/g, ' ')}${w.score != null ? ' · оцінка ' + w.score : ''}${w.cov != null ? ' · покриття ' + Math.round(w.cov * 100) + ' %' : ''}${w.card != null ? ' · на картці ' + Math.round(w.card) : ''} · ${w.roads || '—'}`);
  return e;
}
/** Рядок для «Деталей»: «сервер 34 · клас 22 · 36 % · 5 пов.» (+ червоні місця, якщо є). */
export function orderText(w) {
  const p = [t('whySrv', Math.round(w.srv))];
  if (w.cls != null) p.push(t('whyCls', Math.round(w.cls), w.major, w.turns));
  if (w.red) p.push(t('whyRed', w.red));
  return p.join(' · ');
}
// Варіант помітно більше йде місцевими дорогами, ніж рекомендований, — «через села»
export const viaVillages = (r, rec) => { if (!r || !rec || r === rec) return false; const a = roadShare(r), b = roadShare(rec); return !!(a && b && a.c - b.c >= 0.15); };
export function parseTrip(trip) {
  const coords = [], mans = [];
  let dist = 0, time = 0;
  for (const leg of trip.legs || []) {
    const shape = decodePolyline6(leg.shape), base = coords.length ? coords.length - 1 : 0;
    if (coords.length) shape.shift();                       // стик ділянок: без дубля точки
    for (const c of shape) coords.push(c);
    for (const m of leg.maneuvers || []) {
      mans.push({
        type: m.type, ins: m.instruction || '', alert: m.verbal_transition_alert_instruction || '',
        pre: m.verbal_pre_transition_instruction || m.instruction || '', post: m.verbal_post_transition_instruction || '',
        street: (m.street_names || [])[0] || '', streets: m.street_names || [], len: (m.length || 0) * 1000, time: m.time || 0,
        i0: base + m.begin_shape_index, i1: base + m.end_shape_index, exits: m.roundabout_exit_count || 0,
        ...(m.rough ? { rough: true } : {})                 // (1.1.66) на маневрі є ґрунт або погане покриття (за даними сервера)
      });
    }
    dist += (leg.summary && leg.summary.length || 0) * 1000; time += (leg.summary && leg.summary.time || 0);
  }
  if (coords.length < 2) throw new Error('empty route');
  return { coords, mans, dist, time };
}

/* ---------- регіони вздовж маршруту (для аналізу наперед) ---------- */
export async function regionsAlong(idx, onStep) {
  const regions = [], towns = [], foreign = [];
  const stepM = Math.max(15000, Math.min(30000, idx.total / 12)), n = Math.floor(idx.total / stepM);
  let last = null, prevD = null;
  for (let i = 0; i <= n; i++) {
    const d = Math.min(idx.total, i * stepM), p = idx.at(d);
    try {
      const r = await reverse(p.lat, p.lon);
      const id = r && oblastOf(r.state);
      if (r && r.city && !towns.some(x => x.name === r.city)) towns.push({ name: r.city, lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), d: Math.round(d) });
      if (id && id !== last) { regions.push(prevD == null ? { id, d } : { id, d, d0: prevD }); last = id; }   // d0 — попередня точка: межа десь між ними
      if (r && r.cc && r.cc !== 'UA' && !foreign.includes(r.cc)) foreign.push(r.cc);     // маршрут виходить за кордон
    } catch (e) { log('warn', 'reverse: ' + e.message); }
    prevD = d;
    if (onStep) onStep(i, n);
    await sleep(350);
  }
  return { regions, towns, foreign };
}

/* ---------- сховище рейсів ---------- */
let trips = [];
export const getTrips = () => trips;
export async function loadTrips() {
  const t = await db.get('kv', 'trips');
  trips = Array.isArray(t) ? t : [];
  return trips;
}
const persist = () => db.set('kv', 'trips', trips);
export function saveTrip(trip) {
  const i = trips.findIndex(t => t.id === trip.id);
  if (i >= 0) trips[i] = trip; else trips.push(trip);
  persist(); bus.emit('trips');
}
export function deleteTrip(id) { trips = trips.filter(t => t.id !== id); persist(); bus.emit('trips'); }
export function newTrip(a, v, b) {   // costing: 'truck' — фура, 'auto' — легковик (вибір на екрані маршруту)
  const tr = { id: uid(), created: Date.now(), a, v: null, vs: [], b, route: null, regions: [], towns: [], cams: [], stops: [], tiles: 0 };
  setVias(tr, Array.isArray(v) ? v : v ? [v] : []);
  return tr;
}
/* ---------- (1.1.32) контрольні точки: їх може бути кілька ----------
   trip.vs — усі контрольні точки по порядку; trip.v — перша з них (для старих збережених рейсів і для місць, де видно лише одну). */
export const VIA_MAX = 5;
export const viasOf = t => !t ? [] : Array.isArray(t.vs) ? t.vs.filter(Boolean) : t.v ? [t.v] : [];
export function setVias(t, list) { t.vs = (list || []).filter(Boolean).slice(0, VIA_MAX); t.v = t.vs[0] || null; return t.vs; }
// Куди вставити нову точку, щоб шлях вийшов найкоротшим (по прямій): між сусідами, де вона дає найменший гак.
// from — звідки шлях (старт чи поточне місце), min — раніше якого місця не вставляти (уже пройдені точки).
export function viaSlot(from, list, to, p, min = 0) {
  const seq = [from, ...list, to]; let best = min, bestAdd = Infinity;
  for (let i = min; i <= list.length; i++) {
    const a = seq[i], b = seq[i + 1]; if (!b) continue;
    const add = (a ? hav(a, p) : 0) + hav(p, b) - (a ? hav(a, b) : 0);
    if (add < bestAdd - 1) { bestAdd = add; best = i; }
  }
  return best;
}
export const tripTitle = t => (t.a.label || '?') + ' → ' + viasOf(t).map(v => v.label + ' → ').join('') + (t.b.label || '?');

// Сервер не знайшов проїзду для фури: 442 — шляху немає, 170 — точки в не з'єднаних частинах дороги, 171 — біля точки немає дороги для фури.
// Найчастіше точка «прилипла» до двору, заправки, стоянки чи центру міста із забороною або обмеженням мосту для фур.
export const NO_PATH = new Set([170, 171, 442]);
async function truckRoute(pts, heading, alternates, soft = 0) {
  let first;
  try { return await requestRoute(pts, heading, 'truck', alternates, null, soft); } catch (e) { if (!NO_PATH.has(e.code)) throw e; first = e; }
  for (const snap of ['unclassified', 'tertiary']) {
    await sleep(1100);                                   // публічний сервер — не частіше запиту на секунду
    try { const r = await requestRoute(pts, heading, 'truck', alternates, snap, soft, false); r.snapped = snap; log('info', 'рейс для фури знайдено, точки — на дорогах від «' + snap + '»'); return r; }
    catch (e) { if (!NO_PATH.has(e.code)) throw e; }
  }
  throw first;
}
/* (1.1.71) ЗАБОРОНА ДЛЯ ФУР ПОСЕРЕДИНІ ШЛЯХУ — «Фура: як Google» (журнал водія 08.12, велике місто: «така сама ситуація»). Сервер для
   легковика (costing auto) знаків для вантажівок не знає: шлях через місто він вів центральними проспектами, де в OSM стоїть
   hgv=destination («вантажівкам — лише під'їзд») чи hgv=no; водій їхав об'їзною й трасою (шлях на ~40 % довший), не повертав на
   жодну з підказок, і за 28 хв маршрут перебудувався 10 разів — щоразу знову в центр. Червоні місця (п. 28) раніше лише ставили
   нижче серед варіантів, а «лише під'їзд» (жовте) і перебудову в дорозі не чіпали.
   Тепер: шлях легковика має знак заборони для фур посередині (далі BAN.START_M від початку й раніше BAN.END_M до кінця — у кінці й на
   початку «лише під'їзд» — це якраз під'їзд) — питаємо ще шлях для ФУРИ (costing truck: сервер сам дотримується hgv=no і «лише
   під'їзд») і ставимо його першим, якщо в ньому таких знаків посередині немає і він не довший за BAN.MAX_X × шлях легковика + BAN.ADD_M.
   Вид рейсу лишається «як Google» (trip.costing не міняємо) — це лише один шлях, узятий для фури. */
export const BAN = { START_M: 150, END_M: 2500, MAX_X: 2, ADD_M: 3000 };
export function bansMid(r) {
  if (!hz.ready || !r || !r.coords) return [];
  const tot = r.dist || 0;
  return hazardsAlong(r).filter(h => h.kind === 'g' && h.d0 > BAN.START_M && h.d0 < tot - BAN.END_M);
}
// Будує маршрут рейсу. from — поточна позиція; skipA/skipVia — точки, які вже пройдено (skipVia — скільки контрольних точок: true — усі).
// altsFrom — просити запасні варіанти й тоді, коли маршрут будується від поточного місця (1.1.28: «новий маршрут» у дорозі — на вибір)
export async function buildRoute(trip, { from = null, heading = null, skipA = false, skipVia = false, through = null, alternates = 0, altsFrom = false } = {}) {
  const nAlt = from && !altsFrom ? 0 : alternates;
  const pts = [from || trip.a];
  if (through && through.length) pts.push(...through);              // повернення на вибраний маршрут: точки вздовж нього (проміжна — серед них)
  const vAll = viasOf(trip), nSkip = skipVia === true ? vAll.length : Math.max(0, Math.min(vAll.length, +skipVia || 0)), vLeft = vAll.slice(nSkip);
  if (!(through && through.length)) {
    if (from && !skipA) pts.push(trip.a);
    pts.push(...vLeft);
  }
  pts.push(trip.b);
  const costing = trip.costing || 'truck';
  // (п. 28) «Фура: як Google» — та сама фура, лише дорогами загального користування: габарити — серверу, червоні місця — рахуємо самі
  const free = costing === 'auto' && !!trip.free && S.vehicle !== 'auto';
  // Знак «фурам заборонено»: водій уже вибрав варіант через таку дорогу (trip.soft) або дозволив їх у налаштуваннях («Їхати»)
  const soft0 = costing !== 'truck' ? 0 : trip.soft ? HGV_SOFT.ask : S.hgvBan === 'go' ? HGV_SOFT.go : 0;
  // «ворота»: карту читаємо, поки сервер рахує рейс. (п. 27) Квадрати біля обох кінців потрібні й для оцінки часу на картці — тож читаємо
  // їх і в дорозі, і без варіантів (здебільшого вони вже в пам'яті); самих воріт у дорозі шукаємо лише біля фінішу (п. 30, див. нижче)
  warmGates(pts[0], pts[pts.length - 1], 'ab');
  let r;
  if (costing === 'truck') {
    try { r = await truckRoute(pts, heading, nAlt, soft0); r.costing = 'truck'; if (soft0) r.soft = trip.soft ? (trip.soft === 'only' ? 'only' : 'chosen') : 'go'; }
    catch (e) {
      if (!NO_PATH.has(e.code)) throw e;
      // 1.1.12: суворого шляху для фури немає — спершу пробуємо дорогами зі знаком «фурам заборонено» (висота, маса, довжина — дотримані).
      // Це краще за звичайний маршрут для легковика, який не знає про фуру нічого.
      if (!soft0) {
        await sleep(1100);
        try { r = await requestRoute(pts, heading, 'truck', nAlt, null, HGV_SOFT.ask, false); r.costing = 'truck'; r.soft = 'only'; trip.soft = 'only'; log('warn', 'для фури шлях є лише дорогою зі знаком «фурам заборонено» — показую його з попередженням'); }
        catch (e2) { if (!NO_PATH.has(e2.code)) throw e2; }
      }
      if (!r) {
        // для фури проїзду немає навіть так — даємо звичайний маршрут із червоним попередженням, водій вирішує сам;
        // у дорозі (уже з GPS) наступна перебудова знову спробує для фури
        log('warn', 'для фури шляху немає (' + e.code + '), показую без обмежень для фур');
        await sleep(1100);
        r = await requestRoute(pts, heading, 'auto', nAlt); r.costing = 'auto'; r.truckFail = e.code;
      }
    }
  } else { r = await requestRoute(pts, heading, costing, nAlt, null, 0, true, free); r.costing = costing; }
  const dress = a => { a.costing = r.costing; a.aD = null; a.viaD = null; a.viaDs = []; a.viaBase = 0; a.detour = 1; if (r.soft) a.soft = r.soft; if (r.truckFail) a.truckFail = r.truckFail; if (r.snapped) a.snapped = r.snapped; };
  for (const a of r.alts) dress(a);
  // (1.1.39) «Ворота»: сервер у місто заходить об'їзною й дворами, а головною вулицею — ні (здорожчує забудову й перехрестя).
  // Коли рейс планують (А → Б, просять варіанти), додаємо варіанти «проїдь головною дорогою» біля фінішу й старту і самі
  // вибираємо перший за класом доріг. (п. 30) У «Новому маршруті» в дорозі (від поточного місця) — лише біля фінішу.
  let gated = null, ginfo = '', gmeta = null, gix = null;
  if (nAlt > 0 && pts.length === 2 && !r.truckFail) {
    const cs = r.costing, softG = r.soft ? HGV_SOFT.ask : soft0, snapG = r.snapped || null, base = [r, ...r.alts];
    try {
      const g = await withGates(pts[0], pts[1], base, G => requestRoute([pts[0], G, pts[1]], heading, cs, 0, snapG, softG, true, free), { pause: () => sleep(1100), ends: from ? 'b' : 'ab' });
      ginfo = g.info || ''; gmeta = g.meta || null; gix = g.ix || null;
      if (g.list && g.list.length) { gated = g.list; for (const x of gated) if (!base.includes(x)) dress(x); }
      else log('info', 'ворота: ' + g.info);
    } catch (e) { ginfo = 'збій: ' + (e && e.message || e); log('warn', 'ворота: ' + (e && e.message || e)); }
  }
  // (1.1.31) першим — варіант, що насправді швидший (місцеві дороги сервер рахує заоптимістично), а не той, що «швидший» за типовими швидкостями
  let list = gated || (r.alts.length ? rankRoutes([r, ...r.alts]) : [r]);
  for (const x of list) x.alts = [];
  // (п. 28) «Фура: як Google»: червоні місця (вісь, маса, висота, заборона для вантажівок) рахуємо й тут — варіанти з ними стоять нижче
  // (менше червоних — вище; серед рівних порядок той самий). Для «суворо» лише пишемо в журнал (обмеження там перевіряє сервер).
  if (S.vehicle !== 'auto' && (free || costing === 'truck')) {
    try { await Promise.race([loadHazards(), sleep(3000)]); } catch (_) {}            // довідник місць — у самій програмі; не чекаємо довше 3 с
    for (const x of list) x.red = redCount(x);
    if (free && list.length > 1 && list.some(x => x.red)) list = list.map((x, i) => ({ x, i })).sort((p, q) => ((p.x.red || 0) - (q.x.red || 0)) || (p.i - q.i)).map(o => o.x);
  }
  // (1.1.71) знак «вантажівкам заборонено / лише під'їзд» посередині шляху легковика — питаємо шлях для фури (див. BAN вище)
  if (free && S.vehicle !== 'auto' && !(through && through.length) && hz.ready) {
    const b0 = bansMid(list[0]);
    if (b0.length) {
      const what = b0.slice(0, 3).map(h => (h.value === 0 ? 'заборона' : 'лише під\'їзд') + (h.name ? ' (' + h.name + ')' : '') + ' на ' + (h.d0 / 1000).toFixed(1) + ' км').join(', ');
      await sleep(1100);                                                  // публічний сервер — не частіше запиту на секунду
      let T = null; try { T = await requestRoute(pts, heading, 'truck', 0, null, 0); } catch (e) { log('warn', 'шлях для фури в обхід заборони: ' + (e.code || e.message)); }
      if (T) {
        const bT = bansMid(T), okLen = T.dist <= list[0].dist * BAN.MAX_X + BAN.ADD_M;
        log('info', `заборона для фур посередині шляху: ${what}; шлях для фури ${(T.dist / 1000).toFixed(1)} км проти ${(list[0].dist / 1000).toFixed(1)} км${bT.length ? ', і в ньому заборона' : ''} — ${!bT.length && okLen ? 'беру шлях для фури' : 'лишаю шлях легковика'}`);
        if (!bT.length && okLen) { dress(T); T.costing = r.costing; T.hgvOk = b0.length; T.red = redCount(T); list = [T, ...list]; }
      }
    }
  }
  const shown = list.slice(0, 3);                                       // (1.1.31) до трьох варіантів, як у Google
  // (п. 27) Час на картці й до кожного маневру — та сама оцінка, за якою стоїть порядок (клас доріг + 20 с за різкий поворот), якщо карта
  // покриває квадратами 0,9 шляху й більше в кожного показаного варіанта. Інакше — як і раніше, час сервера (для фури — з обмежувачем).
  // Без воріт (перебудова в дорозі, рейс із точками «через») — квадрати з пам'яті чи з офлайн-карти, не довше 1,5 с.
  let est = false;
  try { const ix = gix || await scoreRoutes(shown, pts[0], pts[pts.length - 1], { ms: 1500 }); if (ix) est = applyEstimate(shown, ix, limiterKmh()); }
  catch (e) { log('warn', 'оцінка часу за класом доріг: ' + (e && e.message || e)); }
  r = shown[0]; r.alts = shown.slice(1);
  if (gated) r.gateInfo = ginfo;
  if (nAlt > 0) r.orderLog = noteOrder(list, shown.length, { from: !!from, kind: free ? 'free' : costing === 'truck' ? 'strict' : 'car', info: ginfo, meta: gmeta, est, km: Math.round(hav(pts[0], pts[pts.length - 1]) / 100) / 10 });
  // Маршрут для фури набагато довший за пряму: швидше за все, мости чи дороги з обмеженням маси.
  // Рахуємо й варіант без обмежень для фур, щоб водій вирішив сам.
  const straight = hav(pts[0], pts[pts.length - 1]);
  r.detour = straight > 30000 ? r.dist / (straight * 1.3) : 1;
  if (r.costing === 'truck' && !from && r.detour > 1.4) {
    try { const alt = await requestRoute(pts, heading, 'auto'); if (alt.dist < r.dist * 0.75) { alt.costing = 'auto'; r.alt = alt; } }
    catch (e) { log('warn', 'запасний маршрут: ' + e.message); }
  }
  const idx = new RouteIndex(r.coords);
  const at = p => { const loc = idx.locate(p, null); return loc && loc.off < 400 ? loc.d : null; };
  r.aD = from && !skipA ? at(trip.a) : null;            // де на маршруті точка А і проміжна
  r.viaBase = nSkip; r.viaDs = vLeft.map(at);           // де на маршруті кожна ще не пройдена контрольна точка (null — не на лінії)
  r.viaD = r.viaDs.find(d => d != null) ?? null;
  return r;
}
/** Варіант «дорогою зі знаком "фурам заборонено"» до вже побудованого рейсу для фури.
 *  Повертає маршрут, лише якщо він помітно коротший (об'їзд справді великий); інакше null — це той самий рейс. */
export async function softVariant(trip, strict) {
  if ((trip.costing || 'truck') !== 'truck' || !strict || strict.costing !== 'truck' || strict.soft || (S.hgvBan || 'ask') !== 'ask') return null;
  const vs = viasOf(trip), pts = [trip.a, ...vs, trip.b];
  const r = await requestRoute(pts, null, 'truck', 0, strict.snapped || null, HGV_SOFT.ask);
  // (п. 27) виграш рахуємо годинником сервера в обох (оцінка за класом доріг могла стояти лише на суворому); на картку — та сама оцінка, що й там
  const km = (strict.dist - r.dist) / 1000, min = ((strict.timeTruck != null ? strict.timeTruck : strict.time) - r.time) / 60;
  if (strict.est) { try { const ix = await scoreRoutes([r], trip.a, trip.b, { ms: 1500 }); if (ix) applyEstimate([r], ix, limiterKmh()); } catch (_) {} }
  if (!((km >= 3 && r.dist <= strict.dist * 0.9) || min >= 8)) return null;
  const idx = new RouteIndex(r.coords), at = p => { const l = idx.locate(p, null); return l && l.off < 400 ? l.d : null; };
  r.costing = 'truck'; r.soft = 'alt'; r.alts = []; r.aD = null; r.viaBase = 0; r.viaDs = vs.map(at); r.viaD = r.viaDs.find(d => d != null) ?? null; r.detour = 1;
  r.saves = { km: Math.max(0, Math.round(km)), min: Math.max(0, Math.round(min)) };
  if (strict.snapped) r.snapped = strict.snapped;
  return r;
}
export const distToStart = (trip, p) => hav(p, trip.a);
