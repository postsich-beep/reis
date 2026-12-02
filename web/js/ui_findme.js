// «Знайдіть себе на карті» (1.1.57, прохання власника 02.12) — що відкриває кнопка «Де я?» без GPS.
// Не інформаційний екран, а чиста карта на весь екран: зверху — заголовок, «Деталі» (екран «Перевірка місця», як і був) і пошук
// адреси; праворуч — перемикачі того, що видно з дороги (АЗС, кафе й мотелі, стоянки; спершу вимкнено); посередині — хрестик;
// унизу — «Назад» і «Я тут». Водій посуває карту (або торкається місця — воно стає під хрестик) і тисне «Я тут».
// Позначка — туди: біля лінії рейсу — на рейс, осторонь — точно сюди (рейс перебудується звідти, як із «Я тут» у меню точки).
// Для протоколу «Де я?» це слово водія — один ключ із двох. Далі, ніж фура могла доїхати, — «Я тут» жовтіє й просить ще дотик.
// На карті підсвічено ділянку рейсу, куди фура могла доїхати від останньої точної точки (nav.reachCorridor) — це межа, а не здогадка.
// Версій «Штурмана» й точок вишок тут навмисно не показуємо: інакше слово людини перестане бути незалежним.
// Шари, які тут вмикають, — тимчасові: при виході повертається, як було (і після перезапуску посеред режиму — теж).
import { bus, S, hav, fmtDist } from './core.js';
import { pos, placeAtD, setManual, reachCorridor, locEvidence } from './nav.js';
import { g } from './guide.js';
import * as mapM from './map.js';
import { $, ICON, toast, closePanel, currentPanel, esc } from './ui_base.js';
import { openSearch } from './ui_search.js';
import { setFindAnchor } from './searchctx.js';
import { openWhere } from './ui_where.js';
import { loc } from './locate.js';
import * as P from './platform.js';
import { t } from './i18n.js';

// шари-перемикачі (як у «Місцях»): що з дороги впізнається за вивіскою. Камер, душу, подій тут немає — з дороги їх не впізнати.
export const FM_LAYERS = [['fuel', ['fuel'], 'fmFuel', '#0e6f8a'], ['food', ['food', 'motel'], 'fmFood', '#c2410c'], ['park', ['park'], 'fmPark', '#1d4ed8']];
// zoom — з яким масштабом відкриваємо; here — куди наблизити знайдене пошуком; snapPx/snapMin — «біля лінії рейсу» (пікселів / метрів);
// zoneFit — коридор до стількох метрів показуємо цілком; undoMs — скільки можна скасувати «Я тут»
export const FM = { zoom: 13.5, here: 15.5, snapPx: 70, snapMin: 150, zoneFit: 15000, undoMs: 10000, corPad: 3000 };
const SAVE_KEY = 'reis.fmSave';
const fm = { open: false, on: {}, moved: false, sure: false, x: 0, y: 0, saved: null };
const save = () => ({ mapStops: S.mapStops, mapStopTypes: { ...(S.mapStopTypes || {}) } });
function restore(v) { if (!v) return; S.mapStopTypes = v.mapStopTypes; S.mapStops = v.mapStops; }
function applyLayers() {
  const m = { ...(S.mapStopTypes || {}) };
  for (const k of ['fuel', 'food', 'park', 'motel', 'shower', 'cam']) m[k] = false;
  for (const [k, keys] of FM_LAYERS) if (fm.on[k]) for (const kk of keys) m[kk] = true;
  S.mapStopTypes = m; if (S.mapStops === false) S.mapStops = true;
}
export const isOpen = () => fm.open;

const PIC = {
  fuel: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 20V5.6A1.6 1.6 0 0 1 7.1 4h4.8a1.6 1.6 0 0 1 1.6 1.6V20"/><path d="M4 20h11"/><path d="M7.6 7.4h3.8v3.2H7.6z" fill="#fff" stroke="none"/><path d="M13.5 11.2h1.3a1.5 1.5 0 0 1 1.5 1.5v3.8a1.5 1.5 0 0 0 3 0V8.6L17 6.2"/></svg>',
  food: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v5.8a2.5 2.5 0 0 0 5 0V3"/><path d="M8.5 3v18"/><path d="M17.2 21v-8.6h-2c-.9 0-1.4-.6-1.3-1.5.3-3.2 1.3-5.7 3.3-7.9z"/></svg>',
  park: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.2 20.2V4h4.9a4.6 4.6 0 0 1 0 9.2H8.2"/></svg>'
};
function html() {
  const lay = FM_LAYERS.map(([k, , lbl, col]) => `<button class="fm-ly${fm.on[k] ? ' on' : ''}" data-fm="ly:${k}" role="switch" aria-checked="${!!fm.on[k]}" aria-label="${esc(t('fmLyAria', t(lbl)))}"><i style="background:${col}">${PIC[k]}</i><span>${t(lbl)}</span></button>`).join('');
  return `<div class="fm-top"><div class="fm-head"><b>${t('fmTitle')}</b><button class="fm-det" data-fm="info">${t('fmInfo')}</button></div>
    <div class="fm-sr"><button class="fm-sr-in" data-fm="search">${ICON.search}<span>${t('fmSearch')}</span></button>${P.canListen() ? `<button class="fm-mic" data-fm="mic" aria-label="${esc(t('srMicAria'))}">${ICON.mic}</button>` : ''}</div>
    <div class="fm-note" hidden>${t('fmMoving')}</div></div>
    <div class="fm-lays" role="group" aria-label="${esc(t('fmLays'))}">${lay}</div>
    <div class="aim-cross fm-cross" aria-hidden="true"></div><div class="fm-tip">${t('fmTip')}</div>
    <div class="fm-side"><button class="rb fm-me" data-fm="me" aria-label="${esc(t('fmMe'))}">${ICON.center}</button></div>
    <div class="fm-bot"><button class="btn fm-back" data-fm="back">${ICON.arrowL}<span>${t('fmBack')}</span></button>
      <button class="btn pri fm-here" data-fm="here" disabled><b>${t('fmHere')}</b><small>${t('fmHereMove')}</small></button></div>`;
}
// перемикачі — під верхньою плашкою, коли стоять під нею (на вузькому екрані), інакше — від верху; хрестик його не рухає
function placeLays() {
  const box = $('findme'), lb = box.querySelector('.fm-lays'); if (!lb) return;
  const br = box.getBoundingClientRect(), tr = box.querySelector('.fm-top').getBoundingClientRect(), lr = lb.getBoundingClientRect();
  const under = lr.left < tr.right && lr.right > tr.left;
  lb.style.top = Math.round((under ? tr.bottom + 10 : tr.top) - br.top) + 'px';
}
const noteSync = () => { const n = $('findme').querySelector('.fm-note'), v = !locEvidence().moving; if (n && n.hidden !== v) { n.hidden = v; if (fm.moved) placeLays(); else placeCross(); } };
// хрестик — посередині вільної карти: між верхньою плашкою й нижньою панеллю, лівіше перемикачів; підказка — над ним,
// а де над ним не вміщається (низький екран набік) — під ним чи збоку
function placeCross() {
  const box = $('findme'), c = box.querySelector('.fm-cross'); if (!c) return;
  placeLays();
  const mc = $('map').getBoundingClientRect(), top = box.querySelector('.fm-top').getBoundingClientRect(), bot = box.querySelector('.fm-bot').getBoundingClientRect();
  const lays = box.querySelector('.fm-lays').getBoundingClientRect(), y0 = Math.max(mc.top, top.bottom), y1 = Math.min(mc.bottom, bot.top);
  const xr = lays.top < y1 && lays.bottom > y0 ? Math.min(mc.right, lays.left) : mc.right;
  fm.x = Math.round((mc.left + xr) / 2); fm.y = Math.round((y0 + y1) / 2);
  c.style.left = fm.x + 'px'; c.style.top = fm.y + 'px';
  const tip = box.querySelector('.fm-tip'); if (!tip || tip.hidden) return;
  tip.style.visibility = ''; tip.style.maxWidth = '';
  const h = tip.offsetHeight, R = 52;
  if (fm.y - R - h >= y0 + 4) { tip.style.transform = 'translate(-50%,-100%)'; tip.style.left = fm.x + 'px'; tip.style.top = (fm.y - R) + 'px'; }
  else if (fm.y + R + h <= y1 - 4) { tip.style.transform = 'translate(-50%,0)'; tip.style.left = fm.x + 'px'; tip.style.top = (fm.y + R) + 'px'; }
  else {
    const room = Math.round(xr - fm.x - R - 12);
    tip.style.transform = 'translate(0,-50%)'; tip.style.left = (fm.x + R) + 'px'; tip.style.top = fm.y + 'px'; tip.style.maxWidth = room + 'px';
    if (room < 140) tip.style.visibility = 'hidden';
  }
}
const crossGeo = () => { const mc = $('map').getBoundingClientRect(); return mapM.screenToGeo(fm.x - mc.left, fm.y - mc.top); };
// зсунути карту так, щоб точка p стала під хрестик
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
  const c = cor(), far = snapD != null && c ? snapD < c.lo - FM.corPad || snapD > c.hi + FM.corPad : false;
  return { p, snapD, far, off: !!(g.active && snapD == null) };
}
function status() {
  const box = $('findme'); if (!box || !fm.open) return;
  const b = box.querySelector('.fm-here'), sm = b.querySelector('small'), j = fm.moved ? judge() : null;
  b.disabled = !fm.moved;
  b.classList.toggle('far', !!(j && j.far));
  sm.textContent = !fm.moved ? t('fmHereMove') : j && j.far ? t(fm.sure ? 'fmHereSure' : 'fmHereFar') : j && j.snapD != null ? t('fmHereRoute') : j && j.off ? t(S.offMode !== 'ask' ? 'fmHereOffRe' : 'fmHereOff') : t('fmHereHere');
  noteSync();
}
function moved() { if (!fm.open) return; if (!fm.moved) { fm.moved = true; const tip = $('findme').querySelector('.fm-tip'); if (tip) tip.hidden = true; } fm.sure = false; status(); }
let mapHooked = false;
function hookMap() {
  const map = mapM.map; if (!map || mapHooked) return; mapHooked = true;
  map.on('movestart', e => { if (fm.open && e && e.originalEvent) moved(); });
  map.on('moveend', () => { if (fm.open) status(); });
}
/** Довге натискання карти в цьому режимі — те саме, що дотик: місце стає під хрестик (меню точки тут не відкриваємо). */
export function pickAt(p) { if (!fm.open) return false; lookAt(p); moved(); return true; }
export function openFindMe() {
  if (fm.open) return;
  if (currentPanel()) closePanel();
  bus.emit('fmOpen');                                                        // ui.js закриває швидкі налаштування, меню точки, приціл
  fm.open = true; fm.on = {}; fm.moved = false; fm.sure = false;
  const keep = save(); try { localStorage.setItem(SAVE_KEY, JSON.stringify(keep)); } catch (_) {}
  fm.saved = keep; applyLayers();
  const box = $('findme'); box.innerHTML = html(); box.hidden = false; document.body.classList.add('fm-on');
  box.onclick = onClick;
  hookMap(); status(); placeCross();
  mapM.setFollow(false); mapM.setTapHook(p => { lookAt(p); moved(); });
  const c = zone();
  if (c && c.hi - c.lo <= FM.zoneFit) { const a = g.idx.at((c.lo + c.hi) / 2); lookAt(a, FM.zoom); }
  else if (pos.lat != null) lookAt(pos, FM.zoom);
  status();
  bus.emit('fmState', { open: true });
}
export function closeFindMe(why = 'back') {
  if (!fm.open) return;
  fm.open = false;
  restore(fm.saved); fm.saved = null; try { localStorage.removeItem(SAVE_KEY); } catch (_) {}
  const box = $('findme'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('fm-on');
  mapM.setTapHook(null); mapM.showZone(null); setFindAnchor(null);
  if (why !== 'info') mapM.setFollow(true);
  bus.emit('fmState', { open: false, why });
}
// «Я тут» у хрестику: біля лінії рейсу (без GPS) — на рейс (влучити хрестиком точно в лінію незручно), інакше — точно сюди
export function hereAtCross() {
  const j = judge(); if (!j) return null;
  if (j.far && !fm.sure) { fm.sure = true; status(); return { ask: true }; }          // далі, ніж могли доїхати, — ще дотик
  const prev = { rd: pos.onRoute ? pos.rd : null, lat: pos.lat, lon: pos.lon, acc: pos.acc };
  bus.emit('fmHere', { snap: j.snapD != null, d: j.snapD == null ? null : Math.round(j.snapD), far: j.far, jump: prev.lat != null ? Math.round(hav(prev, j.p)) : null });
  closeFindMe('here');
  const undo = () => { if (prev.rd != null && g.active) placeAtD(prev.rd, Math.max(prev.acc || 0, 150)); else if (prev.lat != null) setManual({ lat: prev.lat, lon: prev.lon }); toast(t('turnUndone'), '', 4000); };
  if (j.snapD != null) { placeAtD(j.snapD); toast(t('fmPlacedRoute'), 'green', FM.undoMs, undo); return { snapD: j.snapD }; }
  setManual(j.p);
  if (g.active && !pos.onRoute && S.offMode !== 'ask') toast(t(P.online() ? 'hereReroute' : 'hereSet'), 'green', 7000);
  else toast(t('fmPlaced'), 'green', FM.undoMs, undo);
  return { p: j.p };
}
function search(listen) {
  setFindAnchor(crossGeo());
  openSearch(null, { ph: t('fmSearch'), hint: '', done: p => { setTimeout(() => { if (fm.open) { lookAt(p, FM.here); moved(); } }, 80); }, back: () => {} }, { listen });
}
function onClick(e) {
  const b = e.target.closest('[data-fm]'); if (!b) return;
  const k = b.dataset.fm;
  if (k === 'back') { closeFindMe('back'); return; }
  if (k === 'here') { P.vibrate(40); hereAtCross(); return; }
  if (k === 'me') { if (pos.lat != null) lookAt(pos, FM.zoom); return; }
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
  addEventListener('resize', () => { if (fm.open) { placeCross(); status(); } });
  // системна «Назад»: спершу пошук (якщо відкритий поверх — його обробник стоїть зовні), потім цей режим
  const prev = window.__reisBack;
  window.__reisBack = () => { if (fm.open && !document.body.classList.contains('sr-on')) { closeFindMe('back'); return true; } return prev ? prev() : false; };
}
export const _test = { fm, placeCross, judge, crossGeo };
