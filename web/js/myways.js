// (ідея 1 з розбору навігаторів, 29.11 — «унікальна можливість») Водій двічі з'їхав із рейсу в одному місці й в один бік — це його дорога
// (знає під'їзд, об'їжджає вузьке місце, яке карта не знає). Наступного разу, коли рейс поведе повз це місце не тією дорогою, пропонуємо одним
// дотиком прокласти через його шлях (точка «через»). Про Tesla водії пишуть саме це: навігатор «не вчиться на поправках» — той самий
// об'їзд доводиться робити знову й знову. Лише в телефоні: нікуди не надсилається, у резервну копію не потрапляє (окремий ключ).
//
// Що пишемо: місце з'їзду (останнє місце на рейсі за GPS і курс рейсу там) і точку на дорозі водія (де він був, коли програма сама
// проклала шлях звідси, — 80…1500 м від рейсу). «Те саме» — з'їзд ближче 150 м, курс рейсу відрізняється менше ніж на 35° (в один бік),
// і точка водія ближче 300 м (та сама дорога). Пропонуємо, коли таке було двічі й більше; тричі не прийняли — більше не пропонуємо.
import { log, hav, RouteIndex } from './core.js';

const KEY = 'reis.myWays', MAX = 60, SAME_M = 150, VIA_SAME_M = 300, BRG_TOL = 35, NEED = 2, NEAR_M = 60, VIA_OFF_M = 150, ASK_MAX = 3;
const adiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const r5 = v => Math.round(v * 1e5) / 1e5;
function load() { try { const l = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(l) ? l.filter(x => x && x.via && x.lat != null) : []; } catch (_) { return []; } }
function save(l) { try { localStorage.setItem(KEY, JSON.stringify(l.slice(-MAX))); } catch (_) {} }
export const list = () => load();
export function clear() { try { localStorage.removeItem(KEY); } catch (_) {} }

/** Водій з'їхав із рейсу. dep — { lat, lon, brg } останнє місце на рейсі й курс рейсу там; via — { lat, lon } — де він зараз (на своїй дорозі).
 *  → запис (n — скільки разів так їхали) або null (точка водія надто близько чи далеко від рейсу). */
export function record(dep, via) {
  if (!dep || !via || dep.lat == null || via.lat == null || !Number.isFinite(+dep.brg)) return null;
  const d = hav(dep, via); if (d < 80 || d > 1500) return null;
  const l = load(), now = Date.now();
  let r = l.find(x => hav(x, dep) < SAME_M && adiff(x.brg, dep.brg) < BRG_TOL && hav(x.via, via) < VIA_SAME_M);
  if (r) { r.n = (r.n || 1) + 1; r.t = now; r.via = { lat: r5((r.via.lat + via.lat) / 2), lon: r5((r.via.lon + via.lon) / 2) }; }
  else { r = { lat: r5(dep.lat), lon: r5(dep.lon), brg: Math.round(dep.brg), via: { lat: r5(via.lat), lon: r5(via.lon) }, n: 1, t: now, asked: 0 }; l.push(r); }
  save(l);
  log('info', `свій шлях: з'їзд біля ${r.lat}, ${r.lon} (курс ${r.brg}°) — ${r.n} раз(и)${r.n >= NEED ? ', наступного разу запропоную' : ''}`);
  return r;
}
/** Рейс r (coords) іде повз місце, де водій уже двічі звертав на свою дорогу, — і йде НЕ нею: → запис, або null. */
export function suggest(r) {
  if (!r || !r.coords || r.coords.length < 2) return null;
  const l = load().filter(x => (x.n || 0) >= NEED && (x.asked || 0) < ASK_MAX); if (!l.length) return null;
  const idx = new RouteIndex(r.coords), why = [];
  for (const x of l) {
    const at = idx.locate(x, null); if (!at || at.off > NEAR_M) { why.push(`рейс за ${at ? Math.round(at.off) : '?'} м`); continue; }   // рейс повз це місце не йде
    const db = adiff(idx.at(at.d).brg, x.brg); if (db > BRG_TOL) { why.push(`курс інший на ${Math.round(db)}°`); continue; }               // іде, але в інший бік
    const v = idx.locate(x.via, null); if (v && v.off < VIA_OFF_M) { why.push('рейс і так іде дорогою водія'); continue; }                 // і так іде дорогою водія
    return x;
  }
  log('info', `свій шлях: пропозиції немає (${why.join('; ')})`);
  return null;
}
/** Запропонували (accepted — водій погодився): тричі не погодився — для цього місця більше не пропонуємо. */
export function asked(x, accepted = false) {
  const l = load(), y = l.find(z => z.lat === x.lat && z.lon === x.lon && z.brg === x.brg); if (!y) return;
  if (accepted) { y.asked = 0; y.used = (y.used || 0) + 1; } else y.asked = (y.asked || 0) + 1;
  save(l);
}
