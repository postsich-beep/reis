// Перевірені місця: власна картотека водіїв (поїсти, стати, помитись) — з фото, описом, цінами.
// Дані — web/data/verified.json (приходять з оновленням застосунку). Без переходу в Google Maps.
import { bus, log, S, hav } from './core.js';
import { pos } from './nav.js';
import { g, say, distWords } from './guide.js';
import { t } from './i18n.js';

export const vp = { ready: false, list: [], date: '' };
const LOC_KEY = 'reis.vpLoc';          // точка, яку водій сам поставив місцю без координат
let said = new Set(), lastCheck = 0;

const locs = () => { try { return JSON.parse(localStorage.getItem(LOC_KEY) || '{}'); } catch (_) { return {}; } };
export const txt = (v) => v == null ? '' : typeof v === 'string' ? v : (v[S.lang === 'ru' ? 'ru' : 'uk'] || v.uk || '');
export const onMap = p => p.lat != null && p.lon != null;

export async function load() {
  try {
    const r = await fetch('data/verified.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const own = locs();
    vp.list = (j.places || []).map(p => (p.lat == null && own[p.id] ? { ...p, lat: own[p.id].lat, lon: own[p.id].lon, own: true } : p));
    vp.date = j.date || ''; vp.ready = true;
    log('info', `перевірені місця: ${vp.list.length}`);
  } catch (e) { log('warn', 'перевірені місця: ' + e.message); }
  bus.emit('vplaces', vp);
}
export const byId = id => vp.list.find(p => p.id === id);

/* (п. 59) Рівень перевірки — поле level у verified.json: 'visit' — були на місці (зірки rating), 'remote' — перевірено дистанційно
   (форум, відгуки, ціни, як розташоване; зірок немає, бо там ще не були), 'none' — не перевірено (лише реклама). Без поля — 'visit'
   (старі записи), крім рекламного місця без дати перевірки: реклама сама по собі «Перевірено» не дає. */
export function level(p) {
  if (!p) return null;
  if (p.level === 'visit' || p.level === 'remote') return p.level;
  if (p.level === 'none') return null;
  return p.ad && !p.checked ? null : 'visit';
}
/** Зірки — лише за перевірку на місці. */
export const starsOf = p => level(p) === 'visit' ? Math.max(0, Math.min(5, Math.round(+p.rating || 0))) : 0;
const LV_RANK = { visit: 0, remote: 1 };
const lvRank = p => { const l = level(p); return l in LV_RANK ? LV_RANK[l] : 2; };
/* (п. 24) Реклама — окремий від перевірки признак: ad: { until: 'РРРР-ММ-ДД' } (діє до цього дня включно). Місце в списку, зірки
   й «Перевірено» вона не змінює; на картці — «Реклама · оплачено закладом»; голосом — зі слова «Реклама». */
export function adOn(p, now = Date.now()) {
  const a = p && p.ad; if (!a) return false;
  if (!a.until) return true;
  const d = Date.parse(String(a.until).slice(0, 10) + 'T23:59:59');
  return isNaN(d) || now <= d;
}
/* Лічильники реклами — лише в цьому телефоні (нікуди не надсилаються): картка, у списку, голосом, маршрутів, скарг. */
const AD_KEY = 'reis.adStats', CX_KEY = 'reis.vpCx';
export function adStats() { try { return JSON.parse(localStorage.getItem(AD_KEY) || '{}'); } catch (_) { return {}; } }
export function adCount(p, field) {
  if (!p || !adOn(p)) return;
  const st = adStats(), r = st[p.id] || (st[p.id] = {}); r[field] = (r[field] || 0) + 1;
  try { localStorage.setItem(AD_KEY, JSON.stringify(st)); } catch (_) {}
}
/** Скарги водія на місце (Поскаржитись): зберігаються в телефоні; на рекламне місце після скарги голосом більше не рекламуємо. */
export function complaints() { try { return JSON.parse(localStorage.getItem(CX_KEY) || '[]'); } catch (_) { return []; } }
export function complain(p, reason) {
  const list = complaints(), rec = { id: p.id, name: p.name, reason, t: Date.now(), ad: adOn(p) };
  list.push(rec); try { localStorage.setItem(CX_KEY, JSON.stringify(list.slice(-50))); } catch (_) {}
  if (rec.ad) adCount(p, 'cx');
  log('info', 'скарга на місце ' + p.id + ': ' + reason);
  return rec;
}
const complained = id => complaints().some(c => c.id === id);

// Водій ставить місцю точку на карті (коли координат у базі ще немає)
export function setLocation(id, p) {
  const own = locs(); own[id] = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) };
  try { localStorage.setItem(LOC_KEY, JSON.stringify(own)); } catch (_) {}
  const x = byId(id); if (x) { x.lat = own[id].lat; x.lon = own[id].lon; x.own = true; }
  bus.emit('vplaces', vp);
}

// Де місце відносно нас: по маршруту попереду («через N км») або по прямій («за N км»)
export function whereIs(p) {
  if (!onMap(p)) return null;
  if (g.active && g.idx && pos.rd != null) {
    const l = g.idx.locate(p, null);
    if (l && l.off < 1500) return { ahead: l.d - pos.rd, off: l.off, route: true };
  }
  if (pos.lat == null) return null;
  return { dist: hav(pos, p), route: false };
}
// «Місця» → «Перевірені» (1.1.22): УСІ перевірені місця, найближчі перші, далі — за віддаленням (раніше — лише до 50 км).
// У рейсі спершу ті, що попереду на маршруті (за відстанню по рейсу), потім решта — за відстанню по прямій від машини.
// Місця без точки на карті — у кінці (щоб водій міг її поставити).
export const NEAR_M = 50000;               // «поруч із трасою» в рейсі: до 50 км убік — це ще «попереду в рейсі»
export function listed() {
  const trip = g.active && g.idx && pos.rd != null, out = [];
  for (const p of vp.list) {
    if (!onMap(p)) { out.push({ p, k: 9e12 }); continue; }
    if (trip) {
      const l = g.idx.locate(p, null), a = l ? l.d - pos.rd : 0;
      if (l && l.off <= NEAR_M && a >= -500) { out.push({ p, k: a, w: { ahead: a, off: l.off, route: true } }); continue; }
    }
    if (pos.lat != null) { const d = hav(pos, p); out.push({ p, k: 1e9 + d, w: { dist: d, route: false } }); }
    else out.push({ p, k: 8e12 });
  }
  // (п. 59) однакова відстань (до 100 м) — спершу місця, де ми були, потім перевірені дистанційно, потім лише рекламні
  return out.sort((a, b) => Math.abs(a.k - b.k) < 100 ? lvRank(a.p) - lvRank(b.p) || a.k - b.k : a.k - b.k);
}
export function sorted() {
  return vp.list.slice().sort((a, b) => {
    const wa = whereIs(a), wb = whereIs(b);
    const ka = !wa ? 1e12 : wa.route ? (wa.ahead >= -500 ? wa.ahead : 5e11 - wa.ahead) : 1e9 + wa.dist;
    const kb = !wb ? 1e12 : wb.route ? (wb.ahead >= -500 ? wb.ahead : 5e11 - wb.ahead) : 1e9 + wb.dist;
    return Math.abs(ka - kb) < 100 ? lvRank(a) - lvRank(b) || ka - kb : ka - kb;
  });
}

// У дорозі: перевірене місце на маршруті за 25 км — одне повідомлення (голос і шторка). (п. 20.3) Лише коли шар «Перевірені» ввімкнено:
// раніше місця оголошувались і з вимкненим шаром. (п. 59) Дистанційно перевірене — без зірок і зі словами «перевірено дистанційно».
// (п. 24) Рекламне без перевірки — лише голосом (без шторки поверх карти), зі слова «Реклама», не частіше ніж раз за рейс.
let adSaidTrip = null, lastTrip = null;
function check() {
  if (!vp.ready || !g.active || !g.idx || pos.rd == null || S.mapVerified === false) return;
  const now = Date.now(), tripId = g.trip && g.trip.id;
  if (tripId === lastTrip && now - lastCheck < 15000) return;           // раз на 15 с; новий рейс чи щойно ввімкнений шар — одразу
  lastCheck = now; lastTrip = tripId;
  for (const p of vp.list) {
    const w = whereIs(p); if (!w || !w.route || w.off > 600 || w.ahead < 1500 || w.ahead > 25000) continue;
    const key = 'vp:' + p.id + ':' + tripId;
    if (said.has(key)) continue;
    const km = Math.round(w.ahead / 1000), lv = level(p), ad = adOn(p);
    if (!lv) {                                                     // лише реклама
      if (!ad || adSaidTrip === tripId || complained(p.id)) { said.add(key); continue; }
      said.add(key); adSaidTrip = tripId; adCount(p, 'voice');
      say(t('vpAdVoice', p.name, distWords(w.ahead)));
      continue;
    }
    said.add(key);
    const kind = t('vpKind_' + (p.kind || 'food')), st = starsOf(p);
    const text = lv === 'remote' ? t('vpAheadRemote', p.name, kind, km) : t('vpAhead', p.name, kind + (st ? ', ' + '★'.repeat(st) : ''), km);
    let voice = lv === 'remote' ? t('vpAheadVoiceRemote', p.name, distWords(w.ahead)) : (v => v === 'vpAheadVoice_' + p.kind ? t('vpAheadVoice', p.name, km) : v)(t('vpAheadVoice_' + p.kind, p.name, km));
    if (ad && !complained(p.id)) { voice = t('vpAdPre') + ' ' + voice; adCount(p, 'voice'); }
    bus.emit('feedPush', { src: 'stop', level: 'green', key, lat: p.lat, lon: p.lon, vpId: p.id, text, voice });
  }
}
export function init() { load(); bus.on('pos', check); bus.on('settings', k => { if (k === 'lang') bus.emit('vplaces', vp); }); }
