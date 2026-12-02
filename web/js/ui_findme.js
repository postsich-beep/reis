// «Знайдіть себе на карті» (1.1.57, прохання власника 02.12) — що відкриває кнопка «Де я?» без GPS.
// Не інформаційний екран, а чиста карта на весь екран: зверху — заголовок, «Деталі» (екран «Перевірка місця», як і був) і пошук
// адреси; праворуч — перемикачі того, що видно з дороги (АЗС, «Орієнтири»; спершу вимкнено), «Супутник» і «Ніч»; посередині —
// приціл; ліворуч унизу — «Де зник GPS»; унизу — «Назад» і «Я тут». Водій посуває карту (або торкається місця — воно стає під
// приціл) і тисне «Я тут». (1.1.58, власник) «Я тут» режим не закриває: позначка стає туди, рейс перебудовується, на екрані
// написано, що зроблено; уточнити — посунути ще раз, вийти — «Назад».
// (1.1.60, власник: «ставиш початок маршруту, вибираєш рейс… вказати місце на карті можна саме з цього режиму») Це «кімната», з якої
// починається рейс: без рейсу після «Я тут» головна кнопка стає «Куди їдемо?» (пошук фінішу → рейс звідси); а коли рейс прокладають
// без справжнього GPS, програма сама відкриває її з питанням «Звідки їдемо?» (openFindMe({ ret: 'build' })) і після «Я тут» —
// «Прокласти маршрут» повертає туди, звідки прийшли. Пошук тут знаходить і орієнтири без мережі; є кнопки масштабу.
// Позначка — туди: біля лінії рейсу — на рейс, осторонь — точно сюди (рейс перебудується звідти, як із «Я тут» у меню точки).
// Для протоколу «Де я?» це слово водія — один ключ із двох. Далі, ніж фура могла доїхати, — «Я тут» жовтіє й просить ще дотик.
// На карті підсвічено ділянку рейсу, куди фура могла доїхати від останньої точної точки (nav.reachCorridor) — це межа, а не здогадка.
// Версій «Штурмана» й точок вишок тут навмисно не показуємо: інакше слово людини перестане бути незалежним.
// Шари й супутник, які тут вмикають, — тимчасові: при виході повертається, як було (і після перезапуску посеред режиму — теж).
import { bus, S, hav, fmtDur, fmtClock } from './core.js';
import { pos, placeAtD, setManual, reachCorridor, reachFromGps, locEvidence, lastGps } from './nav.js';
import { townAt } from './limits.js';
import { roadRef } from './here.js';
import { g } from './guide.js';
import * as mapM from './map.js';
import { $, ICON, toast, closePanel, currentPanel, esc, MT_PIC } from './ui_base.js';
import { openSearch } from './ui_search.js';
import { setFindAnchor, homeArea } from './searchctx.js';
import { openWhere } from './ui_where.js';
import * as LK from './lmk.js';
import { loc } from './locate.js';
import * as P from './platform.js';
import { t } from './i18n.js';

// шари-перемикачі (як у «Місцях»): що з дороги впізнається за вивіскою. Камер, душу, подій тут немає — з дороги їх не впізнати.
// (1.1.59, власник) «Орієнтири» — одна кнопка на все, до чого можна прив'язатися. (1.1.60) З офлайн-бази (lmk.js) — усі її групи:
// магазини, їжа, аптеки, пошта, церкви, авто, зупинки, залізниця, вежі й елеватори, установи, школи, лікарні, нічліг, пам'ятники,
// кладовища, кілометрові стовпи, хутори. Поки бази в телефоні немає — кафе й мотелі з бази піт-стопів і магазини з самої карти
// (map.showShops); коли є — лише вона (кафе й готелі в ній теж є: без подвійних кружечків).
// «Стоянки» прибрано (власник: у пошуку себе не потрібні). [ключ, види бази піт-стопів, надпис, колір, чи це офлайн-орієнтири]
export const FM_LAYERS = [['fuel', ['fuel'], 'fmFuel', '#0e6f8a', false], ['lmk', ['food', 'motel'], 'fmLmk', '#7c3aed', true]];
// zoom — з яким масштабом відкриваємо; here — куди наблизити знайдене пошуком; snapPx/snapMin — «біля лінії рейсу» (пікселів / метрів);
// zoneFit — коридор до стількох метрів показуємо цілком; undoMs — скільки можна скасувати «Я тут»
export const FM = { zoom: 13.5, here: 15.5, snapPx: 70, snapMin: 150, zoneFit: 15000, undoMs: 30000, corPad: 3000 };
const SAVE_KEY = 'reis.fmSave';
const fm = { open: false, on: {}, moved: false, sure: false, x: 0, y: 0, saved: null, done: null, doneT: 0, ret: '', laysTop: 0 };
const save = () => ({ mapStops: S.mapStops, mapStopTypes: { ...(S.mapStopTypes || {}) }, mapType: S.mapType, theme: S.theme });
function restore(v) { if (!v) return; S.mapStopTypes = v.mapStopTypes; S.mapStops = v.mapStops; if (v.mapType && S.mapType !== v.mapType) S.mapType = v.mapType; if (v.theme && S.theme !== v.theme) S.theme = v.theme; mapM.showShops(false); mapM.showLmk(null); }
function applyLayers() {
  const m = { ...(S.mapStopTypes || {}) };
  for (const k of ['fuel', 'food', 'park', 'motel', 'shower', 'cam']) m[k] = false;
  for (const [k, keys, , , isLmk] of FM_LAYERS) if (fm.on[k] && !(isLmk && LK.lmk.index)) for (const kk of keys) m[kk] = true;
  S.mapStopTypes = m; if (S.mapStops === false) S.mapStops = true;
  lmkSync();
}
// офлайн-орієнтири в межах екрана (після кожного зсуву карти); без бази в телефоні — магазини й кафе з самої карти
const lmkOn = () => FM_LAYERS.some(l => l[4] && fm.on[l[0]]);
let lmkTm = null, lmkSeq = 0;
function lmkSync() {
  clearTimeout(lmkTm);
  const on = lmkOn();
  mapM.showShops(on && !LK.lmk.index);
  if (!on) { mapM.showLmk(null); return; }
  lmkTm = setTimeout(async () => {
    const map = mapM.map; if (!fm.open || !map) return;
    const had = !!LK.lmk.index;
    if (map.getZoom() < LK.LMK.minZoom) { mapM.showLmk(null); return; }
    const b = map.getBounds(), my = ++lmkSeq;
    const rows = await LK.inBox(b.getWest(), b.getSouth(), b.getEast(), b.getNorth(), null, map.getZoom());
    if (my !== lmkSeq || !fm.open) return;
    mapM.showLmk(rows, crossGeo()); mapM.showShops(!LK.lmk.index);
    if (!had && LK.lmk.index) applyLayers();                          // база щойно з'явилась — кафе з бази піт-стопів більше не дублюємо
  }, 200);
}
export const isOpen = () => fm.open;

const PIC = {
  fuel: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 20V5.6A1.6 1.6 0 0 1 7.1 4h4.8a1.6 1.6 0 0 1 1.6 1.6V20"/><path d="M4 20h11"/><path d="M7.6 7.4h3.8v3.2H7.6z" fill="#fff" stroke="none"/><path d="M13.5 11.2h1.3a1.5 1.5 0 0 1 1.5 1.5v3.8a1.5 1.5 0 0 0 3 0V8.6L17 6.2"/></svg>',
  food: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2.2l2.1 10.2a1.6 1.6 0 0 0 1.6 1.3h8.4a1.6 1.6 0 0 0 1.6-1.2L20.5 8H6.2"/><circle cx="9.5" cy="19.6" r="1.4" fill="#fff" stroke="none"/><circle cx="17" cy="19.6" r="1.4" fill="#fff" stroke="none"/></svg>',
  lmk: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4.5h14v8.2H5z"/><path d="M12 12.7V20"/><path d="M8.5 20h7"/><path d="M8.3 8.6h7.4"/></svg>',
  night: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z" fill="#fff" stroke="none"/></svg>',
  gps: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-10.6a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z"/><path d="M12 7.6v3l1.9 1.3"/></svg>',
  park: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.2 20.2V4h4.9a4.6 4.6 0 0 1 0 9.2H8.2"/></svg>'
};
const ZOUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
const satNow = () => mapM.satOn();
function satHtml() {
  const on = satNow(), off = !P.online();
  return `<button class="fm-ly fm-sat${on ? ' on' : ''}${off ? ' nonet' : ''}" data-fm="sat" role="switch" aria-checked="${on}" aria-label="${esc(t('fmSatAria'))}"><i>${MT_PIC.sat}</i><span>${t('fmSat')}</span></button>`;
}
const clock = ts => fmtClock(new Date(ts));
const ago = ts => fmtDur(Math.max(60, (Date.now() - ts) / 1000));
// (1.1.59, власник) «Ніч» — день / ніч карти просто тут; тимчасово, як і решта перемикачів
const nightHtml = () => { const on = !!mapM.view.night; return `<button class="fm-ly fm-night${on ? ' on' : ''}" data-fm="night" role="switch" aria-checked="${on}" aria-label="${esc(t('fmNightAria'))}"><i style="background:#334155">${PIC.night}</i><span>${t('fmNight')}</span></button>`; };
function html() {
  const lay = FM_LAYERS.map(([k, , lbl, col]) => `<button class="fm-ly${fm.on[k] ? ' on' : ''}" data-fm="ly:${k}" role="switch" aria-checked="${!!fm.on[k]}" aria-label="${esc(k === 'lmk' ? t('fmLmkAria') : t('fmLyAria', t(lbl)))}"><i style="background:${col}">${PIC[k]}</i><span>${t(lbl)}</span></button>`).join('') + satHtml() + nightHtml();
  const lg = lastGps();
  return `<div class="fm-top"><div class="fm-head"><b>${t(fm.ret === 'build' ? 'fmTitleFrom' : 'fmTitle')}</b><button class="fm-det" data-fm="info">${t('fmInfo')}</button></div>
    <div class="fm-sr"><button class="fm-sr-in" data-fm="search">${ICON.search}<span>${t('fmSearch')}</span></button>${P.canListen() ? `<button class="fm-mic" data-fm="mic" aria-label="${esc(t('srMicAria'))}">${ICON.mic}</button>` : ''}</div>
    <div class="fm-note" hidden>${t('fmMoving')}</div><div class="fm-done" hidden><span aria-live="polite"></span><button class="fm-undo" data-fm="undo">${t('fmUndo')}</button></div></div>
    <div class="fm-lays" role="group" aria-label="${esc(t('fmLays'))}">${lay}</div>
    <div class="fm-ret" aria-hidden="true"><i class="d"></i><i class="n"></i><i class="s"></i><i class="w"></i><i class="e"></i></div><div class="fm-tip">${t('fmTip')}</div>
    ${lg ? `<button class="fm-ly fm-gps" data-fm="lastgps" aria-label="${esc(t('fmGpsLastAria'))}"><i style="background:#475569">${PIC.gps}</i><span>${t('fmGpsLast')}</span></button>` : ''}
    <div class="fm-side"><button class="rb fm-zm" data-fm="zin" aria-label="${esc(t('fmZoomIn'))}">${ICON.plus}</button><button class="rb fm-zm" data-fm="zout" aria-label="${esc(t('fmZoomOut'))}">${ZOUT}</button><button class="rb fm-me" data-fm="me" aria-label="${esc(t('fmMe'))}">${ICON.center}</button></div>
    <div class="fm-bot"><button class="btn fm-back" data-fm="back">${ICON.arrowL}<span>${t('fmBack')}</span></button>
      <button class="btn pri fm-here" data-fm="here" disabled><b>${t('fmHere')}</b><small>${t('fmHereMove')}</small></button></div>`;
}
// перемикачі — під верхньою плашкою, коли стоять під нею (на вузькому екрані), інакше — від верху; приціл від них не залежить
function placeLays() {
  const box = $('findme'), lb = box.querySelector('.fm-lays'); if (!lb) return;
  const br = box.getBoundingClientRect(), tr = box.querySelector('.fm-top').getBoundingClientRect(), lr = lb.getBoundingClientRect();
  const under = lr.left < tr.right && lr.right > tr.left;
  // (1.1.60) стовпчик не стрибає туди-сюди, коли згори з'являється й зникає рядок: за час режиму зсувається лише вниз
  fm.laysTop = Math.max(fm.laysTop, Math.round((under ? tr.bottom + 10 : tr.top) - br.top));
  lb.style.top = fm.laysTop + 'px';
  // низький екран: стовпчик перемикачів дістає до «Моє місце» — тоді воно ліворуч, над «Де зник GPS»
  const sd = box.querySelector('.fm-side'); if (!sd) return;
  sd.classList.remove('left'); sd.style.bottom = '';
  const sr = sd.getBoundingClientRect(), l2 = lb.getBoundingClientRect();
  if (l2.bottom > sr.top - 6 && l2.left < sr.right && l2.right > sr.left) {
    sd.classList.add('left'); const gp = box.querySelector('.fm-gps');
    if (gp) sd.style.bottom = Math.round(br.bottom - gp.getBoundingClientRect().top + 8) + 'px';
  }
}
const noteSync = () => { const n = $('findme').querySelector('.fm-note'), v = !locEvidence().moving; if (n && n.hidden !== v) { n.hidden = v; placeLays(); placeTip(); } };
// (1.1.58, власник: «приціл має бути по центру екрана») приціл — посередині екрана по ширині й посередині вільної карти по висоті
// (між верхньою плашкою й нижньою панеллю); ставимо при відкритті й повороті екрана — далі він не стрибає (під ним — вибране місце)
function placeCross() {
  const box = $('findme'), c = box.querySelector('.fm-ret'); if (!c) return;
  placeLays();
  const mc = $('map').getBoundingClientRect(), top = box.querySelector('.fm-top').getBoundingClientRect(), bot = box.querySelector('.fm-bot').getBoundingClientRect();
  const y0 = Math.max(mc.top, top.bottom), y1 = Math.min(mc.bottom, bot.top);
  fm.x = Math.round(mc.left + mc.width / 2); fm.y = Math.round((y0 + y1) / 2);
  c.style.left = fm.x + 'px'; c.style.top = fm.y + 'px';
  placeTip();
}
// підказка — над прицілом, а де не вміщається (низький екран набік) — під ним чи збоку; ширина — щоб не налізти на перемикачі
function placeTip() {
  const box = $('findme'), tip = box && box.querySelector('.fm-tip'); if (!tip || tip.hidden) return;
  const mc = $('map').getBoundingClientRect(), top = box.querySelector('.fm-top').getBoundingClientRect(), bot = box.querySelector('.fm-bot').getBoundingClientRect();
  const lays = box.querySelector('.fm-lays').getBoundingClientRect(), y0 = Math.max(mc.top, top.bottom), y1 = Math.min(mc.bottom, bot.top);
  const xr = Math.min(mc.right, lays.left) - 8, R = 30;
  tip.style.visibility = ''; tip.style.maxWidth = Math.max(120, Math.min(innerWidth * 0.72, 2 * Math.min(fm.x - mc.left - 8, xr - fm.x))) + 'px';
  const h = tip.offsetHeight;
  if (fm.y - R - h >= y0 + 4) { tip.style.transform = 'translate(-50%,-100%)'; tip.style.left = fm.x + 'px'; tip.style.top = (fm.y - R) + 'px'; }
  else if (fm.y + R + h <= y1 - 4) { tip.style.transform = 'translate(-50%,0)'; tip.style.left = fm.x + 'px'; tip.style.top = (fm.y + R) + 'px'; }
  else {
    const room = Math.round(xr - fm.x - R - 4);
    tip.style.transform = 'translate(0,-50%)'; tip.style.left = (fm.x + R) + 'px'; tip.style.top = fm.y + 'px'; tip.style.maxWidth = room + 'px';
    if (room < 140) tip.style.visibility = 'hidden';
  }
}
const crossGeo = () => { const mc = $('map').getBoundingClientRect(); return mapM.screenToGeo(fm.x - mc.left, fm.y - mc.top); };
// зсунути карту так, щоб точка p стала під приціл
export function lookAt(p, zoom) {
  const map = mapM.map; if (!map || !p) return;
  const mc = $('map').getBoundingClientRect(), z = zoom || Math.max(map.getZoom(), FM.zoom);
  const off = [fm.x - (mc.left + mc.width / 2), fm.y - (mc.top + mc.height / 2)];
  mapM.flyTo(p, z);
  try { map.stop(); map.jumpTo({ center: [p.lon, p.lat], zoom: z }); map.panBy([-off[0], -off[1]], { duration: 0 }); } catch (_) {}
  status();
}
function cor() { return g.active && g.idx ? reachCorridor() : null; }
function zone() {
  const c = cor();
  if (!c || c.hi - c.lo < 500) { mapM.showZone(null); return null; }
  const pts = [], step = Math.max(50, (c.hi - c.lo) / 600);
  for (let d = c.lo; d <= c.hi; d += step) { const a = g.idx.at(d); pts.push([a.lon, a.lat]); }
  mapM.showZone(pts); return c;
}
// що буде, якщо натиснути «Я тут» зараз: на рейс / далі, ніж могли доїхати / не на рейсі
function judge() {
  const p = crossGeo(); if (!p) return null;
  let snapD = null;
  if (g.active && g.idx && pos.mode !== 'gps') {
    const l = g.idx.locate(p, null), z = mapM.map ? mapM.map.getZoom() : 12, mpp = 156543 * Math.cos(p.lat * Math.PI / 180) / Math.pow(2, z);
    if (l && l.off <= Math.max(FM.snapMin, mpp * FM.snapPx)) snapD = l.d;
  }
  const c = cor();
  let far = snapD != null && c ? snapD < c.lo - FM.corPad || snapD > c.hi + FM.corPad : false;
  // (1.1.60) і не на рейсі чи без рейсу: далі, ніж фура могла від'їхати від місця, де востаннє був справжній GPS, — перепитуємо
  if (snapD == null) { const r = reachFromGps(); if (r && hav(r, p) > r.r + FM.corPad) far = true; }
  return { p, snapD, far, off: !!(g.active && snapD == null) };
}
// що під прицілом: населений пункт (за довідником) і номер дороги (з плиток карти) — щоб не «ткнути не туди»
function under(p) {
  let town = '', road = '';
  try { const tw = townAt(p); town = tw ? tw[3] : ''; } catch (_) {}
  try { const r = roadRef(mapM.roadAt(p, 40)); road = r ? r.text : ''; } catch (_) {}
  return [town, road].filter(Boolean).join(', ');
}
// після «Я тут» без рейсу головна кнопка веде далі: «Куди їдемо?» (чи «Прокласти маршрут», коли прийшли з прокладання рейсу)
const goMode = () => fm.placed && !fm.moved && !g.active;
function status() {
  const box = $('findme'); if (!box || !fm.open) return;
  const b = box.querySelector('.fm-here'), sm = b.querySelector('small'), j = fm.moved ? judge() : null, go = goMode();
  b.disabled = !fm.moved && !go;
  b.classList.toggle('far', !!(j && j.far)); b.classList.toggle('go', go);
  b.querySelector('b').textContent = t(go ? (fm.ret === 'build' ? 'fmGoBuild' : 'fmGoWhere') : 'fmHere');
  const base = !fm.moved ? t(fm.placed ? 'fmHereDone' : 'fmHereMove') : j && j.far ? t(fm.sure ? 'fmHereSure' : 'fmHereFar') : j && j.snapD != null ? t('fmHereRoute') : j && j.off ? t(S.offMode !== 'ask' ? 'fmHereOffRe' : 'fmHereOff') : t('fmHereHere');
  const wh = j && !j.far ? under(j.p) : '';
  sm.textContent = wh ? (j.snapD != null || j.off ? base + ' · ' + wh : wh) : base;
  noteSync();
}
function moved() { if (!fm.open) return; fm.placed = false; if (!fm.moved) { fm.moved = true; const tip = $('findme').querySelector('.fm-tip'); if (tip) tip.hidden = true; } fm.sure = false; status(); }
let mapHooked = false;
function hookMap() {
  const map = mapM.map; if (!map || mapHooked) return; mapHooked = true;
  const ret = on => { const c = fm.open && $('findme').querySelector('.fm-ret'); if (c) c.classList.toggle('mv', on); };
  map.on('movestart', e => { if (fm.open && e && e.originalEvent) { moved(); ret(true); } });
  map.on('moveend', () => { if (fm.open) { ret(false); status(); if (lmkOn()) lmkSync(); } });
}
/** Довге натискання карти в цьому режимі — те саме, що дотик: місце стає під приціл (меню точки тут не відкриваємо). */
export function pickAt(p) { if (!fm.open) return false; lookAt(p); moved(); return true; }
export function openFindMe(o = {}) {
  if (fm.open) return;
  if (currentPanel()) closePanel();
  fm.ret = o.ret || ''; fm.laysTop = 0;
  bus.emit('fmOpen', { ret: fm.ret });                                                        // ui.js закриває швидкі налаштування, меню точки, приціл
  fm.open = true; fm.on = {}; fm.moved = false; fm.sure = false; fm.done = null; fm.placed = false;
  const keep = save(); try { localStorage.setItem(SAVE_KEY, JSON.stringify(keep)); } catch (_) {}
  fm.saved = keep; applyLayers();
  const box = $('findme'); box.innerHTML = html(); box.hidden = false; document.body.classList.add('fm-on');
  box.setAttribute('aria-label', t(fm.ret === 'build' ? 'fmTitleFrom' : 'fmTitle'));
  box.onclick = onClick;
  hookMap(); status(); placeCross();
  mapM.setFollow(false); mapM.setTapHook(p => { lookAt(p); moved(); });
  const c = zone(), lg = lastGps();
  if (lg) mapM.showFmGps(lg, t('fmGpsMk', clock(lg.t)));
  // (1.1.58) і без рейсу, і зовсім без місця: позначка → де зник GPS → домашній район → карта, як є
  if (c && c.hi - c.lo <= FM.zoneFit) { const a = g.idx.at((c.lo + c.hi) / 2); lookAt(a, FM.zoom); }
  else if (pos.lat != null) lookAt(pos, FM.zoom);
  else if (lg) lookAt(lg, FM.zoom);
  else { const h = homeArea(); if (h) lookAt(h, 11); }
  // «Звідки їдемо?»: приціл уже на позначці (чи там, де зник GPS, — тоді згори написано, коли це було) — «Я тут» активна одразу:
  // один дотик свідомо підтверджує старе місце; не там — посунути карту чи знайти пошуком
  if (fm.ret === 'build' && !(c && c.hi - c.lo <= FM.zoneFit) && (pos.lat != null || lg)) {
    fm.moved = true; const tip = box.querySelector('.fm-tip'); if (tip) tip.hidden = true;
    if (pos.lat == null) gpsWas(lg);
  }
  LK.index().catch(() => {});
  status();
  bus.emit('fmState', { open: true, ret: fm.ret });
}
export function closeFindMe(why = 'back') {
  if (!fm.open) return;
  fm.open = false;
  restore(fm.saved); fm.saved = null; try { localStorage.removeItem(SAVE_KEY); } catch (_) {}
  const box = $('findme'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('fm-on');
  mapM.setTapHook(null); mapM.showZone(null); mapM.showFmGps(null); setFindAnchor(null); clearTimeout(fm.doneTm); fm.done = null;
  if (why !== 'info') mapM.setFollow(true);
  const ret = fm.ret; fm.ret = '';
  bus.emit('fmState', { open: false, why, ret });
}
// «Я тут» під прицілом: біля лінії рейсу (без GPS) — на рейс (влучити прицілом точно в лінію незручно), інакше — точно сюди.
// (1.1.58, власник) Режим лишається відкритим: позначка вже тут, рейс перебудовується, згори написано, що зроблено (і «Скасувати»);
// уточнити — посунути карту ще раз; вийти — «Назад». Сповіщення внизу в цьому режимі сховані, тож усе — на самому екрані.
export function hereAtCross() {
  const j = judge(); if (!j) return null;
  if (j.far && !fm.sure) { fm.sure = true; status(); return { ask: true }; }          // далі, ніж могли доїхати, — ще дотик
  const prev = { rd: pos.onRoute ? pos.rd : null, lat: pos.lat, lon: pos.lon, acc: pos.acc };
  bus.emit('fmHere', { snap: j.snapD != null, d: j.snapD == null ? null : Math.round(j.snapD), far: j.far, jump: prev.lat != null ? Math.round(hav(prev, j.p)) : null });
  let res, msg;
  if (j.snapD != null) { placeAtD(j.snapD); msg = t('fmDoneRoute'); res = { snapD: j.snapD }; }
  else {
    setManual(j.p); res = { p: j.p };
    msg = g.active && !pos.onRoute && S.offMode !== 'ask' ? t(P.online() ? 'fmDoneRe' : 'fmDoneLater') : t('fmDone');
  }
  const undo = (prev.rd != null && g.active) || prev.lat != null
    ? () => { if (prev.rd != null && g.active) placeAtD(prev.rd, Math.max(prev.acc || 0, 150)); else setManual({ lat: prev.lat, lon: prev.lon }); } : null;
  fm.moved = false; fm.sure = false; fm.placed = true;
  done(msg, undo);
  zone(); status();
  return res;
}
// рядок «що зроблено» згори з «Скасувати» (FM.undoMs), потім — лише текст, ще трохи
function done(msg, undo) {
  const box = $('findme'), el = box && box.querySelector('.fm-done'); if (!el) return;
  fm.done = undo; fm.doneT = Date.now(); clearTimeout(fm.doneTm);
  el.querySelector('span').textContent = msg; el.querySelector('.fm-undo').hidden = !undo; el.hidden = false; placeLays(); placeTip();
  fm.doneTm = setTimeout(() => { if (!fm.open) return; const u = el.querySelector('.fm-undo'); if (u) u.hidden = true; fm.doneTm = setTimeout(() => { if (fm.open) { el.hidden = true; placeLays(); placeTip(); } }, 8000); }, FM.undoMs);
}
function undoDone() {
  const f = fm.done; if (!f) return;
  f(); fm.done = null; fm.placed = false; clearTimeout(fm.doneTm);
  const el = $('findme').querySelector('.fm-done'); el.querySelector('span').textContent = t('fmUndone'); el.querySelector('.fm-undo').hidden = true;
  fm.doneTm = setTimeout(() => { if (fm.open) { el.hidden = true; placeLays(); placeTip(); } }, 4000);
  zone(); status();
}
// «Супутник»: як кнопка типу карти на головному екрані (без інтернету — пояснюємо, карту не чіпаємо); при виході — як було
function satTap(b) {
  if (!satNow() && !P.online()) { const el = $('findme').querySelector('.fm-done'); if (el) { el.querySelector('span').textContent = t('mtSatOffline'); el.querySelector('.fm-undo').hidden = true; el.hidden = false; placeLays(); placeTip(); } return; }
  S.mapType = satNow() ? 'scheme' : 'sat';
  setTimeout(() => { if (!fm.open) return; const on = satNow(); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }, 60);
}
// (1.1.60) далі з «кімнати»: без рейсу — «Куди їдемо?» (звичайний пошук: Дім, Робота, недавні, «Їхати сюди» — рейс від поставленого
// місця); прийшли з прокладання рейсу — назад туди (ui.js слухає fmState і прокладає)
function goOn() {
  const ret = fm.ret;
  closeFindMe('go');
  if (ret !== 'build') openSearch();
}
// рядок згори «GPS був тут о 14:05 (… тому)»
function gpsWas(lg) {
  const el = $('findme').querySelector('.fm-done'); if (!el || fm.done) return;
  el.querySelector('span').textContent = t('fmGpsWas', clock(lg.t), ago(lg.t)); el.querySelector('.fm-undo').hidden = true; el.hidden = false; placeLays(); placeTip();
}
function search(listen) {
  setFindAnchor(crossGeo());
  // знайдене стає під приціл з масштабом за видом знахідки (село — ширше, орієнтир чи будинок — ближче); відстані в списку — від прицілу
  openSearch(null, { ph: t('fmSearch'), hint: t(LK.lmk.index ? 'fmSrHintLmk' : 'fmSrHint'), from: crossGeo(), done: (p, me, z) => { setTimeout(() => { if (fm.open) { lookAt(p, z ? Math.min(z, 16.5) : FM.here); moved(); } }, 80); }, back: () => {} }, { listen });
}
function onClick(e) {
  const b = e.target.closest('[data-fm]'); if (!b) return;
  const k = b.dataset.fm;
  if (k === 'back') { closeFindMe('back'); return; }
  if (k === 'here') { P.vibrate(40); if (goMode()) goOn(); else hereAtCross(); return; }
  if (k === 'zin' || k === 'zout') { const m = mapM.map; if (m) { const z = m.getZoom() + (k === 'zin' ? 1 : -1), c = crossGeo(); if (c) lookAt(c, Math.max(5, Math.min(18, z))); } return; }
  if (k === 'me') { if (pos.lat != null) { lookAt(pos, Math.max(mapM.map ? mapM.map.getZoom() : 0, FM.zoom)); moved(); } return; }
  if (k === 'lastgps') { const lg = lastGps(); if (lg) { lookAt(lg, Math.max(mapM.map ? mapM.map.getZoom() : 0, FM.zoom)); gpsWas(lg); moved(); } return; }
  if (k === 'undo') { undoDone(); return; }
  if (k === 'sat') { satTap(b); return; }
  if (k === 'night') { S.theme = mapM.view.night ? 'day' : 'night'; setTimeout(() => { if (!fm.open) return; const on = !!mapM.view.night; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }, 80); return; }
  if (k === 'info') { closeFindMe('info'); openWhere(loc.st !== 'ok'); return; }          // як раніше відкривала сама кнопка «Де я?»
  if (k === 'search') { search(false); return; }
  if (k === 'mic') { search(true); return; }
  if (k.startsWith('ly:')) {
    const ly = k.slice(3); fm.on[ly] = !fm.on[ly]; applyLayers();
    b.classList.toggle('on', fm.on[ly]); b.setAttribute('aria-checked', String(fm.on[ly]));
  }
}
export function initFindMe() {
  // перезапуск посеред режиму — шари, як були до нього
  try { const v = localStorage.getItem(SAVE_KEY); if (v) { restore(JSON.parse(v)); localStorage.removeItem(SAVE_KEY); } } catch (_) {}
  // повернувся справжній GPS — шукати вже не треба
  bus.on('pos', () => { if (!fm.open) return; if (pos.mode === 'gps' && !pos.pending) { closeFindMe('gps'); toast(t('fmGps'), 'green', 6000); return; } noteSync(); });
  addEventListener('resize', () => { if (fm.open) { fm.laysTop = 0; placeCross(); status(); } });
  // системна «Назад»: спершу пошук (якщо відкритий поверх — його обробник стоїть зовні), потім цей режим
  const prev = window.__reisBack;
  window.__reisBack = () => { if (fm.open && !document.body.classList.contains('sr-on')) { closeFindMe('back'); return true; } return prev ? prev() : false; };
}
export const _test = { fm, placeCross, judge, crossGeo };
