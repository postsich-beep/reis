// «Орієнтир» (1.1.55) — те, що водій бачить за вікном і що вже є в телефоні без мережі: АЗС (за назвою мережі), кафе й мотелі з
// назвою, зони відпочинку й стоянки, камери швидкості, «Перевірені» місця, населені пункти, якими йде рейс, і з'їзди на дорогу
// з номером. Список — для екрана «Перевірка місця»: водій тисне те, що проїжджає, — позначка стає туди.
// Слово людини лишається одним ключем із двох (locate.js): позначка стає, а підтвердити мають вишки, повороти чи GPS.
// Тому список НЕ впорядковується за версіями «Штурмана»: інакше відповідь людини перестала б бути незалежною від нього.
// Без DOM і без подій: будує ui_where.js. Чого в даних немає й тут не з'явиться: кілометрові стовпи, назви розв'язок,
// точне місце знака населеного пункту (є лише центр і радіус за кількістю жителів — limits.js).
import { bearing, angDiff, clamp } from './core.js';
import { sdb, alongRoute, brandOf } from './stopsdb.js';
import { vp, txt as vpTxt, onMap as vpOnMap } from './vplaces.js';
import { townAt } from './limits.js';
import { pl } from './places.js';
import { roadRef } from './here.js';
import { routeRows, GROUPS as LMK_GROUPS, WORDS as LMK_WORDS, lmk } from './lmk.js';

export const LM = {
  off: { f: 150, e: 150, m: 150, s: 400, p: 400, c: 60, vp: 600, shop: 150, pharm: 150, post: 150, church: 400, car: 150,
    stop: 60, rail: 300, tall: 450, gov: 150, school: 200, med: 200, lodge: 150, memo: 100, cem: 300, road: 40, place: 450, other: 150 },     // як далеко від лінії рейсу точка ще «при дорозі», м (церкву з банями видно здалеку)
  sig: { f: 250, e: 250, m: 250, s: 350, p: 350, c: 150, vp: 250, turn: 200, shop: 250, pharm: 250, post: 250, church: 400, car: 250,
    stop: 150, rail: 250, tall: 500, gov: 250, school: 300, med: 300, lodge: 250, memo: 200, cem: 400, road: 150, place: 600, other: 250 },   // похибка позначки після вибору, м
  townSig: [500, 5000],    // населений пункт: 0,3 довжини відрізка рейсу в ньому (рівномірно «десь у місті»), але в цих межах
  pair: 250,               // та сама назва ближче — одна стрічка («по обидва боки»)
  step: 250,               // крок пошуку в'їзду й виїзду з населеного пункту, м
  fwd: 3000, back: 1000,   // водій бачить те, що попереду, і пам'ятає щойно проїхане: масштаби ваги, м
  n: 12, perType: 6, all: 60,
  pad: 3000, noCorBack: 5000, noCorFwd: 15000
};
let cache = { idx: null, mans: null, stamp: '', all: [] };

/** Усі орієнтири вздовж рейсу, за порядком шляху: [{ k, ty, name, d, sig, side, lat, lon }]. Рахується раз на рейс. */
export function buildLandmarks(idx, mans) {
  if (!idx || !idx.total) return [];
  const stamp = sdb.count + ':' + vp.list.length + ':' + pl.rows.length + ':' + lmk.ver;      // дані довантажились — перерахувати
  if (cache.idx === idx && cache.mans === mans && cache.stamp === stamp) return cache.all;
  const out = [];
  const sideOf = (l, p) => l.off < 15 ? '' : angDiff(bearing({ lat: l.lat, lon: l.lon }, p), l.brg) > 0 ? 'r' : 'l';
  // 1) база піт-стопів: спершу грубо (крок 250 м), потім точна проєкція на лінію рейсу
  for (const s of alongRoute(idx, ['f', 'e', 'm', 's', 'p', 'c'], 600)) {
    const r = s.r, ty = r[2], p = { lat: r[0], lon: r[1] }, l = idx.locate(p, s.d, 500, 500, 700);      // лише у вікні: пошук по всьому рейсу для кожної точки — секунди на телефоні
    if (!l || l.off > LM.off[ty]) continue;
    const raw = String(r[4] || '').trim();
    if ((ty === 'e' || ty === 'm') && !raw) continue;                 // кафе без назви з дороги не впізнати
    out.push({ k: 's' + s.i, ty, name: ty === 'f' ? brandOf(raw) : raw, d: l.d, sig: LM.sig[ty], side: sideOf(l, p), lat: p.lat, lon: p.lon });
  }
  // 1б) (1.1.59–1.1.60) офлайн-орієнтири всієї України (lmk.js): магазини, їжа, аптеки, пошта, церкви, авто, зупинки, залізниця,
  // вежі й елеватори, установи, школи, лікарні, пам'ятники, кладовища, кілометрові стовпи, хутори. Рахуються у фоні раз на рейс —
  // з'являються в списку, щойно готові (подія lmk). Зупинку без назви з дороги не впізнати серед інших — не беремо.
  for (const s of routeRows(idx) || []) {
    const r = s.r, kd = LMK_GROUPS[r[2]]; if (!kd) continue;
    const ty = kd.ty; if (ty === 'stop' && !r[4]) continue;
    const p = { lat: r[0], lon: r[1] }, l = idx.locate(p, s.d, 500, 500, 700);
    if (!l || l.off > LM.off[ty]) continue;
    out.push({ k: 'o' + Math.round(r[0] * 1e5) + '_' + Math.round(r[1] * 1e5), ty, name: r[3], d: l.d, sig: LM.sig[ty], side: sideOf(l, p), lat: p.lat, lon: p.lon });
  }
  // 2) «Перевірені» місця
  for (const v of vp.list) {
    if (!vpOnMap(v)) continue;
    const p = { lat: v.lat, lon: v.lon }, l = idx.locate(p, null); if (!l || l.off > LM.off.vp) continue;
    out.push({ k: 'v' + v.id, ty: 'vp', name: vpTxt(v.name) || '', d: l.d, sig: LM.sig.vp, side: sideOf(l, p), lat: p.lat, lon: p.lon });
  }
  // 3) населені пункти, якими йде рейс: від в'їзду до виїзду (за довідником — центр і радіус); позначка — посередині
  let cur = null;
  const close = () => { if (cur) { out.push({ k: 't' + Math.round(cur.d0), ty: 'town', name: cur.name, d: (cur.d0 + cur.d1) / 2, d0: cur.d0, d1: cur.d1, sig: clamp((cur.d1 - cur.d0) * 0.3, LM.townSig[0], LM.townSig[1]), side: '' }); cur = null; } };
  for (let d = 0; d <= idx.total; d += LM.step) {
    const tw = townAt(idx.at(d)), nm = tw ? tw[3] : '';
    if (cur && cur.name === nm) { cur.d1 = d; continue; }
    close(); if (nm) cur = { name: nm, d0: d, d1: d };
  }
  close();
  // 4) з'їзд на дорогу з іншим номером (на вказівниках номер видно здалеку)
  let ref = '';
  for (const m of mans || []) {
    const r = roadRef(m.streets); if (!r) continue;
    if (r.text !== ref && m.d0 > 200) out.push({ k: 'r' + Math.round(m.d0), ty: 'turn', name: r.text, d: m.d0, sig: LM.sig.turn, side: '' });
    ref = r.text;
  }
  out.sort((a, b) => a.d - b.d);
  // та сама назва поруч (АЗС однієї мережі через дорогу) — одна стрічка
  const all = [];
  for (const x of out) {
    const y = all.length ? all[all.length - 1] : null;
    if (y && y.ty === x.ty && y.name === x.name && x.ty !== 'town' && x.d - y.d < LM.pair) { if (x.side && y.side && x.side !== y.side) y.side = 'b'; continue; }
    all.push(x);
  }
  cache = { idx, mans, stamp, all };
  return all;
}

/** Що показати зараз. ctx: { rd, unconf, cor: {lo, hi, d}, net: {d}, more, full }.
 *  → { rows: [{ ...орієнтир, rel, wt, inCor }], more } — rel: метрів від позначки (плюс — попереду), null, якщо позначці не вірити. */
export function landmarkList(all, ctx = {}) {
  const cor = ctx.cor || null, rd = ctx.rd != null && !ctx.unconf ? ctx.rd : null;
  const lo = cor ? cor.lo - LM.pad : rd != null ? rd - LM.noCorBack : -Infinity, hi = cor ? cor.hi + LM.pad : rd != null ? rd + LM.noCorFwd : Infinity;
  // від чого міряємо «поруч»: позначка; точка вишок; якщо позначці не вірити — її місце за планом (слабше) і остання точна точка
  const anchors = [];
  if (rd != null) anchors.push([rd, 1]);
  if (ctx.net && ctx.net.d != null) anchors.push([ctx.net.d, 0.8]);
  if (rd == null && ctx.rd != null) anchors.push([ctx.rd, 0.5]);
  if (rd == null && cor && cor.d != null) anchors.push([cor.d, 0.3]);
  const dist = (x, a) => x.d0 != null ? (a < x.d0 ? x.d0 - a : a > x.d1 ? x.d1 - a : 0) : x.d - a;       // населений пункт — відрізок
  const w = x => { let b = 0; for (const [a, k] of anchors) { const dd = dist(x, a); b = Math.max(b, k * Math.exp(-Math.abs(dd) / (dd >= 0 ? LM.fwd : LM.back))); } return b; };
  const inC = x => !cor || ((x.d1 != null ? x.d1 : x.d) >= cor.lo - LM.pad && (x.d0 != null ? x.d0 : x.d) <= cor.hi + LM.pad);
  const inWin = all.filter(x => (x.d1 != null ? x.d1 : x.d) >= lo && (x.d0 != null ? x.d0 : x.d) <= hi);
  let pick, more;
  if (ctx.full) { pick = inWin; more = false; }                          // для звіряння зі сказаним — усе вікно досяжності
  else if (ctx.more) {
    // «показати всі»: найближчі до якоря з УСЬОГО рейсу (за межами досяжності — сірі й перепитують), по LM.all за раз
    const a0 = anchors.length ? anchors[0][0] : cor ? cor.lo : 0, n = ctx.more > 1 ? ctx.more : LM.all;
    pick = all.slice().sort((x, y) => Math.abs(dist(x, a0)) - Math.abs(dist(y, a0))).slice(0, n).sort((x, y) => x.d - y.d); more = all.length > pick.length;
  } else {
    const per = {}; pick = [];
    for (const x of inWin.map(x => [x, w(x)]).sort((a, b) => b[1] - a[1])) { const n = per[x[0].ty] || 0; if (n >= LM.perType) continue; per[x[0].ty] = n + 1; pick.push(x[0]); if (pick.length >= LM.n) break; }
    pick.sort((a, b) => a.d - b.d); more = all.length > pick.length;
  }
  const ref = rd != null ? rd : null;
  // населений пункт — відрізок рейсу: «я в ньому» ставить позначку в найближчу до теперішньої оцінки точку цього відрізка
  const est = anchors.length ? anchors[0][0] : null;
  const row = x => x.d0 == null ? { ...x, rel: ref == null ? null : x.d - ref, wt: w(x), inCor: inC(x) }
    : { ...x, d: est == null ? x.d : clamp(est, x.d0, x.d1), rel: ref == null ? null : dist(x, ref), wt: w(x), inCor: inC(x) };
  return { rows: pick.map(row), more, ref, total: inWin.length };
}

/* ---------- «сказати, що бачите»: текст (голос, згодом — напис із фото) → орієнтири ---------- */
// як ті самі мережі звучать і пишуться: розпізнавання мови віддає кирилицю, вивіска — латиницю
const ALIAS = { okko: ['окко', 'око'], wog: ['вог', 'вок'], upg: ['юпіджі', 'юпг', 'юпиджи'], socar: ['сокар'], shell: ['шелл', 'шел'], klo: ['кло'], amic: ['амік', 'амик'],
  'брсм': ['brsm', 'бересем'], 'укрнафта': ['ukrnafta'], motto: ['мотто', 'мото'], marshal: ['маршал'], glusco: ['глуско'], chipo: ['чіпо', 'чипо'], atan: ['атан'], tes: ['тес', 'тэс'] };
// слова про ВИД орієнтира: «заправка», «кафе», «село» — звужують список, але самі місця не називають
const KIND = { f: ['азс', 'заправка', 'заправку', 'заправки', 'автозаправка'], e: ['кафе', 'їдальня', 'їдальню', 'ресторан'], m: ['мотель', 'готель'], p: ['стоянка', 'стоянку', 'паркінг'], s: ['зона', 'зону'],
  c: ['камера', 'камеру'], town: ['село', 'селище', 'місто', 'смт', 'город'], turn: ['поворот', 'зʼїзд', 'розвʼязка', 'розвʼязку'], vp: [],
  ...Object.fromEntries(Object.entries(LMK_GROUPS).filter(([, v]) => v.ty !== 'e').map(([g, v]) => [v.ty, LMK_WORDS[g] || []])) };
const FILLER = new Set(['я', 'ми', 'бачу', 'бачимо', 'проїжджаю', 'проїжджаємо', 'проїздимо', 'проїхав', 'проїхали', 'їду', 'їдемо', 'повз', 'біля', 'коло', 'на', 'у', 'в', 'до', 'це', 'тут', 'зараз', 'знак',
  'і', 'та', 'з', 'праворуч', 'ліворуч', 'справа', 'зліва', 'попереду', 'вижу', 'проезжаю', 'еду', 'мимо', 'возле', 'около', 'слева']);
const GEN = new Set(Object.values(KIND).flat());      // слово про вид («азс», «кафе») місця не називає, навіть коли воно є в назві
const norm = s => String(s || '').toLowerCase().replace(/[’ʼ`´']/g, 'ʼ').replace(/[«»"“”.,;:!?()\-–—/]+/g, ' ').replace(/\s+/g, ' ').trim();
const stem = w => w.length < 4 ? w : w.replace(/(ою|ею|єю|[аеиіоуюяї])$/, '');      // «калинівку» = «калинівка»; «Сокаль» ≠ «сокар», «Бучач» ≠ «Буча»
function keysOf(x) {
  const ks = norm(x.name).split(' ').filter(Boolean);
  for (const [k, al] of Object.entries(ALIAS)) if (ks.includes(k)) ks.push(...al);
  return ks;
}
/** Сказане чи прочитане → орієнтири з того самого вікна. → { heard, words, cands: [...], pick } — pick, лише якщо збіг один.
 *  Кожне сказане слово має пояснюватись орієнтиром: або його назвою, або словом про його вид («заправка окко», «село Калинівка»). */
export function matchLandmark(text, rows) {
  const words = norm(text).split(' ').filter(w => w && !FILLER.has(w));
  if (!words.length) return { heard: String(text || ''), words, cands: [], pick: null };
  const hitName = (ks, w) => w.length >= 2 && ks.some(k => k === w || (w.length >= 4 && k.length >= 4 && stem(k) === stem(w)));
  const full = [];
  for (const x of rows) {
    const ks = keysOf(x), kind = KIND[x.ty] || [];
    let named = 0, miss = 0;
    if (x.ty === 'turn') {                                             // номер дороги розпізнавач віддає по-різному («м 06», «м06») — звіряємо злитно
      const cyr = t => t.replace(/[mhpteoc]/g, ch => ({ m: 'м', h: 'н', p: 'р', t: 'т', e: 'е', o: 'о', c: 'с' })[ch]);
      const said = cyr(words.filter(w => !kind.includes(w)).join('')), name = cyr(ks.join(''));
      if (said) { if (said === name) named = 1; else miss = 1; }
    } else for (const w of words) { const h = hitName(ks, w); if (h && !GEN.has(w)) named++; else if (!h && !kind.includes(w)) miss++; }
    if (!miss) full.push({ x, named });
  }
  const best = full.reduce((m, c) => Math.max(m, c.named), 0);
  const top = full.filter(c => c.named === best).map(c => c.x).sort((a, b) => Math.abs(a.rel == null ? 0 : a.rel) - Math.abs(b.rel == null ? 0 : b.rel));
  // сам вид («бачу заправку») місця не називає: список на вибір, а не позначка
  return { heard: String(text || ''), words, cands: top, pick: top.length === 1 && best > 0 ? top[0] : null };
}
