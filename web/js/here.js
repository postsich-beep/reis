// «Де їдемо» — маленька табличка вгорі екрана мовою дорожніх знаків: у населеному пункті — його назва (знак 5.45 «Початок
// населеного пункту»), щойно виїхали — та сама назва перекреслена (знак 5.46), далі — номер дороги (знак 5.61.1 «Номер
// маршруту»; тло за ДСТУ 4100:2014: Е — зелене, М і Н — червоне, Р і Т — жовте, О і С — синє).
// Населений пункт — з довідника в телефоні (limits.js): той самий, за яким з'являється знак «50», тож табличка й знак
// з'являються разом. Номер дороги: у рейсі — з поточного маневру (назви від сервера маршрутів); без рейсу чи коли маневр
// без номера — з плиток карти під позначкою (лише з GPS: без нього «найближча лінія» — не доказ).
// Коли програма не певна, де фура (немає місця, «перевіряю», «не знаю, де ви», велика похибка), таблички немає.
import { bus } from './core.js';
import { pos } from './nav.js';
import { g } from './guide.js';
import { loc } from './locate.js';
import { townNow } from './limits.js';
import { roadAt } from './map.js';

// tick — як часто перевіряємо, мс; accMax — без GPS показуємо лише з похибкою до стількох метрів; gone — скільки висить
// перекреслена назва після виїзду, мс; roadN — стільки перевірок поспіль має триматись новий номер; roadGap — стільки перевірок
// без чинного номера терпимо (міст, розв'язка, плитка ще не завантажилась); snap — як далеко від позначки шукаємо лінію дороги, м;
// outN — стільки перевірок поспіль поза населеним пунктом, щоб вважати, що виїхали (на межі кола табличка не блимає)
export const HERE = { tick: 2500, accMax: 350, gone: 5000, roadN: 2, roadGap: 8, snap: 35, outN: 2 };
export const here = { kind: '', text: '', cls: '' };          // kind: '' | 'town' | 'out' | 'road'; cls — колір знака номера

const CYR = { M: 'М', H: 'Н', P: 'Р', T: 'Т', O: 'О', C: 'С', E: 'Е' }, RANK = 'МНРТОСЕ';
const COLOR = { 'М': 'red', 'Н': 'red', 'Р': 'yellow', 'Т': 'yellow', 'О': 'blue', 'С': 'blue', 'Е': 'green' };
const REF = /^\s*([МНРТОСЕMHPTOCE])\s*-?\s*(\d{1,3})(?:-?(\d{2}))?(?:-?(\d{2}))?\s*$/i;
/** Номер дороги з назв маневру чи з плитки карти («М-06;E 40», ['Київ — Чоп', 'М 06']) → { text: 'М-06', cls: 'red' } або null.
 *  Національний номер важливіший за європейський; серед національних — старший клас дороги. */
export function roadRef(names) {
  let best = null, bk = 99;
  for (const raw of [].concat(names || [])) for (const s of String(raw).split(/[;,/]/)) {
    const m = s.match(REF); if (!m) continue;
    const up = m[1].toUpperCase(), L = CYR[up] || up, k = RANK.indexOf(L);
    if (k < 0 || k >= bk) continue;
    const text = L === 'Е' ? 'E ' + (+m[2]) : L + '-' + [m[2].padStart(2, '0'), m[3], m[4]].filter(Boolean).join('-');
    bk = k; best = { text, cls: COLOR[L] };
  }
  return best;
}

const st = { town: '', goneT: 0, outN: 0, road: null, cand: '', candN: 0, miss: 0, last: 0 };
// чи можна вірити позначці настільки, щоб називати село: GPS або ведення без GPS у стані «впевнено» з малою похибкою
const sure = () => pos.lat != null && (pos.mode === 'gps' || (pos.mode === 'dr' && loc.st === 'ok' && !pos.unconf && (pos.acc || 0) <= HERE.accMax));
function roadNow() {
  // номер із маневру — лише поки позначка на рейсі (з'їхали — маневр уже не про цю дорогу)
  if (g.active && g.route && !g.offRoute && pos.onRoute !== false) { const m = (g.route.mans || [])[g.manI], r = m && roadRef(m.streets); if (r) return r; }
  return pos.mode === 'gps' ? roadRef(roadAt(pos, HERE.snap)) : null;
}
// номер на екрані не блимає: новий — коли той самий прийшов roadN разів (порожні перевірки між ними не заважають);
// чинний зникає, коли його не видно roadGap перевірок (хоч би що приходило замість нього)
function roadSteady(r) {
  const key = r ? r.text : '', cur = st.road ? st.road.text : '';
  if (key && key === cur) { st.miss = 0; st.cand = ''; st.candN = 0; return st.road; }
  if (cur) st.miss++;
  if (key) {
    if (key === st.cand) st.candN++; else { st.cand = key; st.candN = 1; }
    if (st.candN >= HERE.roadN) { st.road = r; st.miss = 0; st.cand = ''; st.candN = 0; return st.road; }
  }
  if (cur && st.miss >= HERE.roadGap) { st.road = null; st.miss = 0; }
  return st.road;
}
const roadReset = () => { st.road = null; st.cand = ''; st.candN = 0; st.miss = 0; };
export function tick(now = Date.now()) {
  let kind = '', text = '', cls = '';
  if (sure()) {
    const tw = townNow();
    if (tw) { st.town = tw[3]; st.goneT = 0; st.outN = 0; kind = 'town'; text = st.town; roadReset(); }
    else {
      const r = roadSteady(roadNow());
      if (st.town && !st.goneT && ++st.outN < HERE.outN) { kind = 'town'; text = st.town; }      // одна перевірка «поза» на межі — ще не виїзд
      else {
        if (st.town && !st.goneT) st.goneT = now;                     // виїхали
        if (st.town && now - st.goneT < HERE.gone) { kind = 'out'; text = st.town; }
        else { st.town = ''; st.outN = 0; if (r) { kind = 'road'; text = r.text; cls = r.cls; } }
      }
    }
  } else { st.town = ''; st.goneT = 0; st.outN = 0; roadReset(); }
  if (kind === here.kind && text === here.text) return;
  const from = here.kind;
  here.kind = kind; here.text = text; here.cls = cls;
  bus.emit('here', { kind, text, cls, from });
}
export function init() {
  bus.on('pos', () => { const now = Date.now(); if (now - st.last < HERE.tick) return; st.last = now; tick(now); });
}
export const _test = { st, sure, roadNow };
