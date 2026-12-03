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
// (1.1.63) дотик до карти — крок масштабу довкола прицілу: zMin…zMax — межі, tapStep — крок (1 = удвічі), tapMs — плавність,
// tapPause — перепочили стільки — дотик знову наближає; tapSlop — на скільки точок палець може здригнутись і лишитись «дотиком»;
// tapWait — скільки чекаємо «клік» після відпущеного пальця, перш ніж рушити самим
export const FM = { zoom: 13.5, here: 15.5, snapPx: 70, snapMin: 150, zoneFit: 15000, undoMs: 30000, corPad: 3000,
  zMin: 5, zMax: 18, tapStep: 1, tapMs: 300, tapPause: 2500, tapSlop: 12, tapWait: 140, tipMs: 2600,
  toMin: 200 };                // (1.1.64) «Сюди»: приціл ближче стількох метрів до мого місця — їхати нікуди
const SAVE_KEY = 'reis.fmSave';
const fm = { open: false, on: {}, moved: false, sure: false, x: 0, y: 0, saved: null, done: null, doneT: 0, ret: '', laysTop: 0, tapDir: 1, tapT: 0, zT: null, zTt: 0, touchT: 0, pend: 0, tipTm: 0,
  plan: false, start: null };   // (1.1.65) plan — режим відкрито зі справжнім GPS (місце відоме: тут планують рейс); start — старт рейсу, поставлений тут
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
// (1.1.65) справжній GPS: місце відоме, шукати себе не треба — режим стає картою для планування рейсу
const gpsReal = () => pos.mode === 'gps' && !pos.pending && !pos.sim;
const titleKey = () => fm.ret === 'build' ? 'fmTitleFrom' : fm.plan ? 'fmTitlePlan' : 'fmTitle';
const askKey = () => fm.ret === 'build' ? 'fmAskFrom' : fm.plan ? 'fmAskTo' : 'fmAskMe';
const INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.5v.2"/></svg>';
function html() {
  const lay = FM_LAYERS.map(([k, , lbl, col]) => `<button class="fm-ly${fm.on[k] ? ' on' : ''}" data-fm="ly:${k}" role="switch" aria-checked="${!!fm.on[k]}" aria-label="${esc(k === 'lmk' ? t('fmLmkAria') : t('fmLyAria', t(lbl)))}"><i style="background:${col}">${PIC[k]}</i><span>${t(lbl)}</span></button>`).join('') + satHtml() + nightHtml();
  const lg = lastGps();
  // (1.1.65, власник: верхня плашка «дуже багато місця займає й неінформативна») один рядок: пошук, мікрофон, «Деталі» значком.
  // Назви режиму на екрані немає (лишилась для читача екрана) — про що режим, каже саме поле пошуку: «Де ви?…», «Звідки їдемо?…»,
  // «Куди їдемо?…». Рядка «На ходу — краще голосом або на зупинці» більше немає
  return `<div class="fm-top"><div class="fm-head"><b>${t(titleKey())}</b></div>
    <div class="fm-sr"><button class="fm-sr-in" data-fm="search">${ICON.search}<span data-k="${askKey()}">${t(askKey())}</span></button>${P.canListen() ? `<button class="fm-mic" data-fm="mic" aria-label="${esc(t('srMicAria'))}">${ICON.mic}</button>` : ''}<button class="fm-det" data-fm="info" aria-label="${esc(t('fmInfoAria'))}">${INFO}<span>${t('fmInfo')}</span></button></div>
    <div class="fm-done" hidden><span aria-live="polite"></span><button class="fm-undo" data-fm="undo">${t('fmUndo')}</button></div></div>
    <div class="fm-lays" role="group" aria-label="${esc(t('fmLays'))}">${lay}</div>
    <div class="fm-ret" aria-hidden="true"><i class="d"></i><i class="n"></i><i class="s"></i><i class="w"></i><i class="e"></i></div><div class="fm-tip">${t(fm.plan ? 'fmTipPlan' : 'fmTip')}<small>${t('fmTipTap')}</small></div>
    ${lg && !fm.plan ? `<button class="fm-ly fm-gps" data-fm="lastgps" aria-label="${esc(t('fmGpsLastAria'))}"><i style="background:#475569">${PIC.gps}</i><span>${t('fmGpsLast')}</span></button>` : ''}
    <div class="fm-side"><button class="rb fm-zm" data-fm="zin" aria-label="${esc(t('fmZoomIn'))}">${ICON.plus}</button><button class="rb fm-zm" data-fm="zout" aria-label="${esc(t('fmZoomOut'))}">${ZOUT}</button><button class="rb fm-me" data-fm="me" aria-label="${esc(t('fmMe'))}">${ICON.center}</button></div>
    <div class="fm-bot"><button class="btn fm-back" data-fm="back">${ICON.arrowL}<span>${t('fmBack')}</span></button>
      <button class="btn pri fm-here" data-fm="here" disabled><b>${t('fmHere')}</b><small>${t('fmHereMove')}</small></button>
      <button class="btn fm-to" data-fm="to" hidden aria-label="${esc(t('fmToAria'))}"><b>${t('fmTo')}</b><small>${t('fmToSub')}</small></button></div>`;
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
// напис у полі пошуку — про що режим (міняється, коли GPS зникає чи з'являється). Рядка «На ходу — краще голосом…» більше немає:
// ознака «на ходу» спрацьовувала й на місці, а рядок лише займав місце (власник, 1.1.65)
const noteSync = () => { const sp = $('findme').querySelector('.fm-sr-in span'); if (!sp) return; const k = askKey(); if (sp.dataset.k !== k) { sp.dataset.k = k; sp.textContent = t(k); } };
// (1.1.58, власник: «приціл має бути по центру екрана») приціл — посередині екрана по ширині й посередині вільної карти по висоті
// (між верхньою плашкою й нижньою панеллю); ставимо при відкритті й повороті екрана — далі він не стрибає (під ним — вибране місце)
function placeCross() {
  const box = $('findme'), c = box.querySelector('.fm-ret'); if (!c) return;
  placeLays();
  const mc = $('map').getBoundingClientRect(), top = box.querySelector('.fm-top').getBoundingClientRect(), bot = box.querySelector('.fm-bot').getBoundingClientRect();
  const y0 = Math.max(mc.top, top.bottom), y1 = Math.min(mc.bottom, bot.top);
  fm.x = Math.round(mc.left + mc.width / 2); fm.y = Math.round((y0 + y1) / 2);
  c.style.left = fm.x + 'px'; c.style.top = fm.y + 'px';
  if (fm.open) try { mapM.map.setPadding(crossPad()); } catch (_) {}        // екран повернули — місце під прицілом лишається під прицілом
  placeTip();
}
// (1.1.63) поля карти, з якими її «середина» — саме під прицілом: довкола «середини» карта масштабується двома пальцями
// (touchZoomRotate around: 'center'), тож місце під прицілом лишається під ним, а не тікає за пальцями
function crossPad() {
  const mc = $('map').getBoundingClientRect(), ox = fm.x - (mc.left + mc.width / 2), oy = fm.y - (mc.top + mc.height / 2);
  return { left: Math.max(0, 2 * ox), right: Math.max(0, -2 * ox), top: Math.max(0, 2 * oy), bottom: Math.max(0, -2 * oy) };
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
  const z = zoom || Math.max(map.getZoom(), FM.zoom);
  mapM.flyTo(p, z);
  try { map.stop(); map.jumpTo({ center: [p.lon, p.lat], zoom: z, padding: crossPad() }); } catch (_) {}
  fm.zT = null;
  status();
}
// масштаб, до якого карта зараз їде нашим кроком (на повільному телефоні крок може тривати довше за FM.tapMs), інакше — той, що є
const zGoal = map => { const dt = Date.now() - fm.zTt; return fm.zT != null && (dt < FM.tapMs + 80 || (dt < 2000 && map.isZooming())) ? fm.zT : map.getZoom(); };
// (1.1.63) масштаб на dz довкола прицілу, плавно: місце під прицілом лишається під прицілом. Повертає, чи було куди
function zoomBy(dz) {
  const map = mapM.map, c = map && crossGeo(); if (!c) return false;
  if (mapM.view.follow) mapM.setFollow(false);
  const now = Date.now(), from = zGoal(map);                                                                       // тиснуть швидше, ніж карта доїжджає, — рахуємо від мети
  const z = Math.max(FM.zMin, Math.min(FM.zMax, from + dz)); if (Math.abs(z - from) < 0.01) return false;
  fm.zT = z; fm.zTt = now;
  try { map.easeTo({ zoom: z, around: [c.lon, c.lat], duration: FM.tapMs }); } catch (_) {}
  const b = $('findme').querySelector(`[data-fm="${dz > 0 ? 'zin' : 'zout'}"]`);                                   // видно, куди пішов крок
  if (b) { b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), FM.tapMs + 60); }
  return true;
}
// (1.1.63, власник: «натискаєш — різко збільшує, і вже не розумієш, де приціл… навів на місто — раз трохи наблизив, ще раз — ще трохи;
// наближає до максимуму, потім віддаляє, а як трохи почекати — знову наближає») дотик до карти нікуди її не переносить —
// це крок масштабу довкола прицілу. Тиснуть раз у раз — ближче й ближче; на межі дотики віддаляють, теж кроками; перепочили — знову ближче
function tapZoom() {
  const map = mapM.map; if (!fm.open || !map) return;
  const now = Date.now(), z = zGoal(map);
  if (now - fm.tapT > FM.tapPause) fm.tapDir = 1;
  let turn = '';
  if (fm.tapDir > 0 && z > FM.zMax - 0.05) { fm.tapDir = -1; turn = 'fmTapOut'; } else if (fm.tapDir < 0 && z < FM.zMin + 0.05) { fm.tapDir = 1; turn = 'fmTapIn'; }
  fm.tapT = now;
  zoomBy(fm.tapDir * FM.tapStep);
  if (!fm.moved && !fm.placed) moved();                                                                             // карту роздивились зблизька — «Я тут» оживає; уже поставлене місце дотик не скидає
  if (turn) { P.vibrate(25); tipSay(t(turn)); }
}
// коротке пояснення біля прицілу (там, де підказка «посуньте карту»)
function tipSay(txt) {
  const tip = $('findme').querySelector('.fm-tip'); if (!tip) return;
  tip.textContent = txt; tip.hidden = false; tip.style.visibility = ''; tip.style.maxWidth = ''; placeTip();
  clearTimeout(fm.tipTm); fm.tipTm = setTimeout(() => { fm.tipTm = 0; if (fm.open) tip.hidden = true; }, FM.tipMs);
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
  if (fm.plan) return statusPlan(box);
  const b = box.querySelector('.fm-here'), sm = b.querySelector('small'), j = fm.moved ? judge() : null, go = goMode();
  b.disabled = !fm.moved && !go;
  b.classList.toggle('far', !!(j && j.far)); b.classList.toggle('go', go);
  b.querySelector('b').textContent = t(go ? (fm.ret === 'build' ? 'fmGoBuild' : 'fmGoWhere') : 'fmHere');
  const base = !fm.moved ? t(fm.placed ? 'fmHereDone' : 'fmHereMove') : j && j.far ? t(fm.sure ? 'fmHereSure' : 'fmHereFar') : j && j.snapD != null ? t('fmHereRoute') : j && j.off ? t(S.offMode !== 'ask' ? 'fmHereOffRe' : 'fmHereOff') : t('fmHereHere');
  const wh = j && !j.far ? under(j.p) : '';
  sm.textContent = wh ? (j.snapD != null || j.off ? base + ' · ' + wh : wh) : base;
  // (1.1.64) зелена «Сюди» поруч із «Я тут»: місце під прицілом — куди їдемо. Лише без рейсу й не у «Звідки їдемо?» (там фініш уже є);
  // одразу після «Я тут» її місце займає «Куди їдемо?». Приціл на моєму ж місці — кнопка бліда й пояснює, що робити
  toSync(box, go);
  noteSync();
}
function toSync(box, go) {
  const tb = box.querySelector('.fm-to'); if (!tb) return;
  const show = !g.active && fm.ret !== 'build' && !go, p = show ? crossGeo() : null, from = fm.start || (pos.lat != null ? pos : null), same = !!(p && from && hav(p, from) < FM.toMin);
  tb.hidden = !show; box.querySelector('.fm-bot').classList.toggle('has-to', show);
  tb.classList.toggle('off', same);                                    // бліда, але натискається: пояснює, що приціл — на вашому ж місці
}
// (1.1.65, власник: «щоб ця кнопка була й коли GPS є… звідти можна поставити маршрут… поставити, де я буду, а точка, де я зараз, хай буде
// видна, як точка останнього GPS») Режим зі справжнім GPS: позначку не чіпаємо — вона за GPS. Головна кнопка ставить не «мене», а
// СТАРТ РЕЙСУ під прицілом («Старт тут»); «Сюди» — фініш. Щойно відкрили (приціл на моєму місці) чи щойно поставили старт —
// «Куди їдемо?». Під час рейсу тут лише дивляться карту
function statusPlan(box) {
  const b = box.querySelector('.fm-here'), sm = b.querySelector('small'), trip = g.active, go = goMode(), p = crossGeo(), wh = p ? under(p) : '';
  b.classList.remove('far'); b.classList.toggle('go', go);
  b.disabled = trip || (!go && !fm.moved);
  b.querySelector('b').textContent = t(trip ? 'fmHereTrip' : go ? 'fmGoWhere' : 'fmStartHere');
  sm.textContent = trip ? t('fmHereGps') : go ? (fm.start ? t('fmGoFrom', fm.start.label) : t('fmGoGps')) : !fm.moved ? t('fmHereMove') : (wh || t('fmStartSub'));
  toSync(box, go);
  noteSync();
}
// «Старт тут»: старт рейсу — місце під прицілом (а приціл на моєму ж місці — старт знову «моє місце»)
function startHere() {
  const p = crossGeo(); if (!p || g.active) return;
  const prev = fm.start, me = pos.lat != null && hav(p, pos) < FM.toMin;
  fm.start = me ? null : { lat: p.lat, lon: p.lon, label: under(p) || t('fmStartPt') };
  startMark();
  fm.moved = false; fm.placed = true;
  done(me ? t('fmStartMe') : t('fmStartDone', fm.start.label), () => { fm.start = prev; startMark(); });
  status();
}
const startMark = () => mapM.showFmStart(fm.open && fm.start ? fm.start : null, t('fmStartMk'));
// (1.1.64) «Сюди»: місце під прицілом стає фінішем, рейс — від мого місця. Чи вірити моєму місцю, вирішує те саме правило, що й для
// «Їхати сюди» (ui.js, mapBuild): не вірить — сама відкриє «Звідки їдемо?»
function toHere() {
  const p = crossGeo(); if (!p || g.active || fm.ret === 'build') return;
  const from = fm.start || (pos.lat != null ? pos : null);
  if (from && hav(p, from) < FM.toMin) { P.vibrate(15); tipSay(t(fm.start ? 'fmToSameStart' : 'fmToSame')); return; }
  P.vibrate(40);
  closeFindMe('to', { to: { lat: p.lat, lon: p.lon, label: under(p), z: mapM.map ? mapM.map.getZoom() : null }, from: fm.start });
}
function moved() { if (!fm.open) return; fm.placed = false; if (!fm.moved) { fm.moved = true; const tip = $('findme').querySelector('.fm-tip'); if (tip) tip.hidden = true; } fm.sure = false; status(); }
let mapHooked = false;
function hookMap() {
  const map = mapM.map; if (!map || mapHooked) return; mapHooked = true;
  const ret = on => { const c = fm.open && $('findme').querySelector('.fm-ret'); if (c) c.classList.toggle('mv', on); };
  map.on('movestart', e => { if (fm.open && e && e.originalEvent) { fm.zT = null; if (fm.tipTm) { clearTimeout(fm.tipTm); fm.tipTm = 0; const tip = $('findme').querySelector('.fm-tip'); if (tip) tip.hidden = true; } moved(); ret(true); } });
  map.on('moveend', () => { if (fm.open) { ret(false); status(); if (lmkOn()) lmkSync(); } });
}
/** Довге натискання карти в цьому режимі меню точки не відкриває й карту не переносить: палець відпустять — буде крок масштабу (hookTouch). */
export function pickAt() { return fm.open; }
// Палець на карті в цьому режимі: постояв на місці й відпустив (хоч коротко, хоч довго) — один крок масштабу; потягнув карту чи
// поставив другий палець — кроку немає. Крок — коли палець відпущено: поки він на екрані, карту не чіпаємо, інакше «притиснув,
// потримав і потягнув» перестає тягти карту.
// Коли саме рушати: після короткого дотику браузер шле ще «мишачі» події (mousedown → mouseup → click), а карта на mousedown
// зупиняє будь-який плавний рух — крок, початий одразу, вона б обірвала. Тому чекаємо: прийшов «клік» карти (mapClick) — рушаємо
// з нього; не прийшов (палець тримали довго — «кліку» не буває) — рушаємо самі через FM.tapWait. Крок, який mousedown усе ж
// обірвав (повільний телефон), «клік» доводить до мети (resume).
let touchHooked = false;
const stepNow = () => { clearTimeout(fm.pend); fm.pend = 0; if (fm.open) tapZoom(); };
function hookTouch() {
  const map = mapM.map; if (!map || touchHooked) return; touchHooked = true;
  const cont = map.getCanvasContainer(); let tc = null;
  cont.addEventListener('touchstart', ev => {
    if (!fm.open) { tc = null; return; }
    if (fm.pend) stepNow();                                               // новий дотик, а попередній крок іще чекав — рахуємо його (масштаб доженуть наступні кроки: вони йдуть від мети)
    fm.touchT = Date.now();
    if (ev.touches.length === 1) tc = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, bad: false }; else if (tc) tc.bad = true;
  }, { capture: true, passive: true });
  cont.addEventListener('touchmove', ev => { const a = ev.touches[0]; if (tc && (ev.touches.length !== 1 || !a || Math.hypot(a.clientX - tc.x, a.clientY - tc.y) > FM.tapSlop)) tc.bad = true; }, { capture: true, passive: true });
  const end = ev => {
    if (!tc) return; fm.touchT = Date.now();
    if (ev.touches && ev.touches.length) return;                          // ще є пальці на екрані
    const tap = !tc.bad && ev.type === 'touchend'; tc = null;
    if (tap && fm.open) { clearTimeout(fm.pend); fm.pend = setTimeout(stepNow, FM.tapWait); }
  };
  window.addEventListener('touchend', end, true); window.addEventListener('touchcancel', end, true);
  cont.addEventListener('mousedown', () => { if (fm.pend) { clearTimeout(fm.pend); fm.pend = setTimeout(stepNow, FM.tapWait * 2); } }, true);   // «мишачі» події дотику пішли — чекаємо «клік»
}
// «клік» карти: мишею — крок; після пальця — час рушати кроком, що чекав, або доїхати крок, який карта обірвала
function mapClick() {
  if (!fm.open) return;
  if (Date.now() - fm.touchT > 800) { tapZoom(); return; }
  if (fm.pend) { stepNow(); return; }
  const map = mapM.map, c = map && crossGeo();
  if (c && fm.zT != null && Date.now() - fm.zTt < 1500 && !map.isZooming() && Math.abs(map.getZoom() - fm.zT) > 0.02) try { map.easeTo({ zoom: fm.zT, around: [c.lon, c.lat], duration: FM.tapMs }); } catch (_) {}
}
// жести карти в режимі: двома пальцями й коліщатком — довкола прицілу; подвійний дотик карта сама не обробляє (це два наші кроки)
function gestures(on) {
  const map = mapM.map; if (!map) return;
  try {
    if (on) { map.doubleClickZoom.disable(); map.touchZoomRotate.enable({ around: 'center' }); map.scrollZoom.enable({ around: 'center' }); }
    else { map.doubleClickZoom.enable(); map.touchZoomRotate.enable(); map.scrollZoom.enable(); map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); }
  } catch (_) {}
}
export function openFindMe(o = {}) {
  if (fm.open) return;
  if (currentPanel()) closePanel();
  fm.ret = o.ret || ''; fm.laysTop = 0;
  fm.plan = !fm.ret && gpsReal(); if (!o.keep) fm.start = null;                               // старт, поставлений тут, живе, поки з режиму не вийшли «Назад»
  bus.emit('fmOpen', { ret: fm.ret });                                                        // ui.js закриває швидкі налаштування, меню точки, приціл
  fm.open = true; fm.on = {}; fm.moved = false; fm.sure = false; fm.done = null; fm.placed = false;
  const keep = save(); try { localStorage.setItem(SAVE_KEY, JSON.stringify(keep)); } catch (_) {}
  fm.saved = keep; applyLayers();
  const box = $('findme'); box.innerHTML = html(); box.hidden = false; document.body.classList.add('fm-on');
  box.setAttribute('aria-label', t(titleKey()));
  box.onclick = onClick;
  fm.tapDir = 1; fm.tapT = 0; fm.zT = null; fm.touchT = 0;
  hookMap(); hookTouch(); gestures(true); status(); placeCross();
  mapM.view.hold = true; mapM.setFollow(false); mapM.setTapHook(mapClick);
  const c = zone(), lg = lastGps();
  if (fm.plan) gpsMark(); else if (lg) mapM.showFmGps(lg, t('fmGpsMk', clock(lg.t)));
  startMark();
  // (1.1.65) повернулись зі шторки маршруту («Назад») — приціл там, де був, щоб вибрати інше місце; з GPS — приціл на моєму місці,
  // воно вже відоме: одразу «Куди їдемо?»
  if (o.at) { lookAt(o.at, o.at.z || FM.zoom); fm.moved = true; const tip = box.querySelector('.fm-tip'); if (tip) tip.hidden = true; }
  else if (fm.plan) { lookAt(pos, FM.zoom); fm.placed = true; }
  // (1.1.58) і без рейсу, і зовсім без місця: позначка → де зник GPS → домашній район → карта, як є
  else if (c && c.hi - c.lo <= FM.zoneFit) { const a = g.idx.at((c.lo + c.hi) / 2); lookAt(a, FM.zoom); }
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
export function closeFindMe(why = 'back', extra = null) {
  if (!fm.open) return;
  fm.open = false;
  restore(fm.saved); fm.saved = null; try { localStorage.removeItem(SAVE_KEY); } catch (_) {}
  const box = $('findme'); box.hidden = true; box.innerHTML = ''; document.body.classList.remove('fm-on');
  mapM.setTapHook(null); mapM.showZone(null); mapM.showFmGps(null); mapM.showFmStart(null); setFindAnchor(null); clearTimeout(fm.doneTm); fm.done = null;
  if (why === 'back' || why === 'gps') fm.start = null;                                       // вийшли з режиму — планування скінчилось
  clearTimeout(fm.tipTm); fm.tipTm = 0; clearTimeout(fm.pend); fm.pend = 0; gestures(false); mapM.view.hold = false;
  if (why !== 'info') mapM.setFollow(true);
  const ret = fm.ret; fm.ret = '';
  bus.emit('fmState', { open: false, why, ret, ...(extra || {}) });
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
  const ret = fm.ret, from = fm.start;
  closeFindMe('go');
  if (ret === 'build') return;
  // (1.1.65) старт поставлено тут — знайдене в пошуку одразу стає фінішем рейсу від цього старту (звичайне «Їхати сюди» веде від мого місця)
  if (from) openSearch(null, { ph: t('fmSearchTo'), done: p => bus.emit('fmState', { open: false, why: 'to', to: { lat: p.lat, lon: p.lon, label: p.label, named: true }, from }), back: () => {} });
  else openSearch();
}
// (1.1.65) точка «GPS зараз» — де я насправді (як «GPS 14:32» без GPS)
let gpsMkT = 0;
function gpsMark() { if (Date.now() - gpsMkT < 900) return; gpsMkT = Date.now(); mapM.showFmGps(pos.lat != null ? pos : null, t('fmGpsNow')); }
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
  if (k === 'here') { P.vibrate(40); if (goMode()) goOn(); else if (fm.plan) startHere(); else hereAtCross(); return; }
  if (k === 'to') { toHere(); return; }
  if (k === 'zin' || k === 'zout') { zoomBy(k === 'zin' ? FM.tapStep : -FM.tapStep); return; }
  if (k === 'me') {
    if (pos.lat == null) return;
    lookAt(pos, Math.max(mapM.map ? mapM.map.getZoom() : 0, FM.zoom));
    if (fm.plan && !fm.start) { fm.moved = false; fm.placed = true; status(); } else moved();          // з GPS приціл на моєму місці — знову «Куди їдемо?»
    return;
  }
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
  bus.on('pos', () => {
    if (!fm.open) return;
    // (1.1.65) відкрили з GPS — режим сам не закривається; GPS зник — це знову «Знайдіть себе на карті»
    if (fm.plan) {
      if (gpsReal()) { gpsMark(); return; }
      fm.plan = false; fm.placed = false; const hd = $('findme').querySelector('.fm-head b'); if (hd) hd.textContent = t(titleKey());
      const lg = lastGps(); mapM.showFmGps(lg || null, lg ? t('fmGpsMk', clock(lg.t)) : ''); status(); return;
    }
    if (pos.mode === 'gps' && !pos.pending) { closeFindMe('gps'); toast(t('fmGps'), 'green', 6000); return; }
    noteSync();
  });
  addEventListener('resize', () => { if (fm.open) { fm.laysTop = 0; placeCross(); status(); } });
  // системна «Назад»: спершу пошук (якщо відкритий поверх — його обробник стоїть зовні), потім цей режим
  const prev = window.__reisBack;
  window.__reisBack = () => { if (fm.open && !document.body.classList.contains('sr-on')) { closeFindMe('back'); return true; } return prev ? prev() : false; };
}
export const _test = { fm, placeCross, judge, crossGeo, goTo: p => { lookAt(p); moved(); } };
