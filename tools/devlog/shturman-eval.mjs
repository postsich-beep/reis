// Перевірка «Штурмана» (web/js/shturman.js) на журналі «Допомога в розробці»: тренування «наосліп» по всій поїздці.
//   node tools/devlog/shturman-eval.mjs <журнал.json> [--from ГГ:ХХ] [--to ГГ:ХХ] [--net] [--win 30,40] [--trace 60] [--cal '{"sig0":0.7}']
// Правда — точні точки вишок і Wi-Fi на рейсі (до 200 м) та справжній GPS. Кожне тренування: Штурман «забуває», де фура
// (рівна ймовірність на вікні «A км позаду … B км попереду» правди; саме вікно він не знає, де в ньому правда — теж), далі
// отримує лише гіроскоп (з --net — ще й вишки, тоді правда — наступні точки) і шукає. Друкуємо: за скільки хвилин і кілометрів
// знайшов, помилку в мить «знайшов», помилку далі (ведення), хибні «знайшов». У кінці — зведення.
// Журнали — особисті поїздки: у репозиторій не класти.
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--'));
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; }, has = k => args.includes('--' + k);
if (!file) { console.log('node tools/devlog/shturman-eval.mjs <журнал.json> [--from 09:00] [--to 12:00] [--net] [--win 30,40] [--trace 60]'); process.exit(1); }
const J = JSON.parse(readFileSync(file, 'utf8'));
globalThis.window = globalThis; globalThis.addEventListener = () => {};
const mem = new Map(); globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.indexedDB = { open() { throw new Error('no idb'); } };
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'uk' }, configurable: true }); } catch (_) {}
globalThis.document = { addEventListener() {}, hidden: false };
const rows = J.rows.slice().sort((a, b) => a[1] - b[1]);
let NOW = rows[0][1]; Date.now = () => NOW; globalThis.performance = { now: () => NOW };
const core = await import('../../web/js/core.js'), nav = await import('../../web/js/nav.js'), sh = await import('../../web/js/shturman.js');
const { RouteIndex, bus, S } = core, { makeGeo, Belief, SH } = sh;
if (J.meta && J.meta.truck) S.truck = J.meta.truck;
nav.benchStart();
const tz = 2 * 3600e3, hm = ms => new Date(ms + tz).toISOString().slice(11, 19);
const at = s => { if (!s) return null; const [h, m] = s.split(':').map(Number), d = new Date(rows[0][1]); d.setUTCHours(h - 2, m, 0, 0); return +d; };
const from = at(opt('from')) || -Infinity, to = at(opt('to')) || Infinity, trace = +(opt('trace') || 0), useNet = has('net');
const win = (opt('win') || '').split(',').map(Number).filter(x => x > 0), cal = opt('cal') ? JSON.parse(opt('cal')) : {};
const inUA = g => g.lat > 44 && g.lat < 52.5 && g.lon > 22 && g.lon < 40.3;
const seq = (() => { let s = 12345; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; })();

let idx = null, geo = null, routeN = 0, prevYaw = null, prevST = 0, still = 0, moving = false, truth = null, drill = null, cool = 0;
const done = [];
function startDrill(t) {
  const a = (win[0] || 8 + 32 * seq()) * 1000, b = (win[1] || 8 + 32 * seq()) * 1000, lo = Math.max(0, t.d - a), hi = Math.min(geo.total, t.d + b);
  if (hi - lo < 6000) return;
  const B = new Belief(geo, cal); B.uniform(lo, hi);
  drill = { B, t0: NOW, d0: t.d, lo, hi, mov: 0, found: null, errs: [], route: routeN, yaw: 0, fixes: 0, falseT: null };
}
function endDrill(why) {
  if (!drill) return;
  const D = drill, s = D.B.summary();
  done.push({ t0: D.t0, win: [D.lo, D.hi], d0: D.d0, found: D.found, errs: D.errs, why, mov: D.mov, yaw: D.yaw, last: { top: s.top, n: s.n, d: s.d } });
  const e = D.errs.map(x => Math.abs(x)).sort((a, b) => a - b), q = p => e.length ? Math.round(e[Math.min(e.length - 1, Math.floor(p * e.length))]) : null;
  console.log(`${hm(D.t0)} тренування: вікно ${((D.hi - D.lo) / 1000).toFixed(0)} км, правда на ${((D.d0 - D.lo) / 1000).toFixed(0)}-му км вікна · ` +
    (D.found ? `ЗНАЙШОВ за ${(D.found.sec / 60).toFixed(1)} хв руху / ${(D.found.km).toFixed(1)} км, поворотів ${Math.round(D.found.yaw)}°, помилка ${D.found.err == null ? '?' : Math.round(D.found.err) + ' м'}${D.found.err != null && Math.abs(D.found.err) > Math.max(700, 4 * D.found.sig) ? '  ← ХИБНО' : ''} (±${D.found.sig}); далі ${e.length} звірок: медіана ${q(0.5)} м, 90 % ${q(0.9)} м, макс ${q(1)} м`
      : `не знайшов за ${(D.mov / 60).toFixed(0)} хв руху (поворотів ${Math.round(D.yaw)}°; версій ${s.n}, найкраща ${Math.round(s.top * 100)} %)`) + ` · ${why}`);
  drill = null; cool = NOW + 20000;
}
function onTruth(t) {
  truth = t;
  if (!geo || NOW < from || NOW > to) return;
  if (!drill) { if (NOW >= cool && moving) startDrill(t); return; }
  const D = drill, s = D.B.summary();
  if (D.found) { D.errs.push(s.d - t.d); if (D.errs.length >= 40 || D.mov - D.found.sec > 1500) endDrill('ведення звірено'); }
  else if (D.pend) { D.found = { ...D.pend, err: D.pend.d + (s.v || 0) * 0 - t.d + 0 }; D.found.err = s.d - t.d; D.pend = null; }
}
let lastTrace = 0;
for (const r of rows) {
  NOW = r[1];
  if (r[0] === 'r') {
    endDrill('рейс змінено');
    if (r[2] && r[2].c) { idx = new RouteIndex(r[2].c); nav.setRoute(idx, r[2].mans); geo = makeGeo(idx, nav.planSpeed, (S.truck && S.truck.vmax ? S.truck.vmax : 90) / 3.6, cal); routeN++; }
    else { idx = null; geo = null; nav.setRoute(null); }
    truth = null; continue;
  }
  if (r[0] === 's') {
    const s = r[2]; bus.emit('sens', s);
    if (s.var != null) { if (s.var > 0.02) { moving = true; still = 0; } else if (++still >= 6) moving = false; }
    const dt = prevST ? (r[1] - prevST) / 1000 : 1; prevST = r[1];
    const dy = prevYaw != null && s.yaw != null && dt > 0.3 && dt < 3 ? s.yaw - prevYaw : null; prevYaw = s.yaw;
    if (drill && geo) {
      const D = drill, hand = !!nav.locEvidence().hand;
      if (moving) D.B.grow(geo.vmax * Math.min(dt, 3));
      D.B.step(dy, Math.min(dt, 3), moving, !hand && dy != null);
      if (moving) { D.mov += dt; if (dy != null && !hand) D.yaw += Math.abs(dy); }
      const sm = D.B.summary();
      if (!D.found && !D.pend && sm.found) D.pend = { sec: D.mov, km: 0, yaw: D.yaw, d: sm.d, sig: sm.sig, t: NOW };
      if (D.pend && !D.pend.km && truth) D.pend.km = Math.abs(truth.d - D.d0) / 1000;
      if (trace && NOW - lastTrace >= trace * 1000) { lastTrace = NOW; console.log(`  ${hm(NOW)} ${moving ? 'їде ' : 'стоїть'} версій ${sm.n}: ` + sm.peaks.slice(0, 4).map(p => `${(p.d / 1000).toFixed(1)} км ±${p.sig} ${Math.round(p.mass * 100)} %`).join(', ') + ` | v ${sm.v.toFixed(1)} доказів ${sm.proof} трим ${Math.round(sm.held)} | правда ~${truth ? (truth.d / 1000).toFixed(1) : '?'} км (${truth ? Math.round((NOW - truth.t) / 1000) : '-'} с тому) | біт ${sm.info.toFixed(0)}${sm.found ? ' ЗНАЙШОВ' : ''}${sm.odd ? ' НЕ НА РЕЙСІ?' : ''}`); }
      if (!D.found && !D.pend && D.mov > 2400) endDrill('час вийшов (40 хв руху)');
    }
    continue;
  }
  if (r[0] === 'g' && idx) {
    const g = r[2]; if (!inUA(g)) continue;
    const net = g.prov === 'network' || (g.prov === 'fused' && g.acc >= 150);
    if (net && g.acc > 200) continue; if (!net && !(g.acc < 30)) continue;
    const l = idx.locate(g, null); if (!l) continue;
    if (l.off > Math.max(400, 3 * g.acc)) { if (g.acc <= 200 && l.off >= Math.max(500, 4 * g.acc) && drill) { drill.side = (drill.side || 0) + 1; if (drill.side >= 3) endDrill('фура з\'їхала з рейсу (вишки осторонь)'); } continue; }
    if (drill) drill.side = 0;
    if (useNet && drill && net) { drill.B.fix(g.lat, g.lon, g.acc); drill.fixes++; }
    onTruth({ d: l.d, acc: g.acc, t: NOW, gps: !net });
  }
}
endDrill('кінець журналу');
// ---- зведення ----
const F = done.filter(x => x.found && x.found.err != null), bad = F.filter(x => Math.abs(x.found.err) > Math.max(700, 4 * x.found.sig)), none = done.filter(x => !x.found);
const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const allE = F.flatMap(x => x.errs.map(Math.abs)).sort((a, b) => a - b);
console.log(`\nТренувань ${done.length}: знайшов ${F.length} (хибно ${bad.length}), не знайшов ${none.length}.` +
  (F.length ? ` До «знайшов»: медіана ${med(F.map(x => x.found.sec / 60)).toFixed(1)} хв руху / ${med(F.map(x => x.found.km)).toFixed(1)} км. Помилка в мить «знайшов»: медіана ${Math.round(med(F.map(x => Math.abs(x.found.err))))} м.` : '') +
  (allE.length ? ` Далі (ведення, ${allE.length} звірок): медіана ${Math.round(allE[allE.length >> 1])} м, 90 % ${Math.round(allE[Math.floor(allE.length * 0.9)])} м, макс ${Math.round(allE[allE.length - 1])} м.` : ''));
console.log(`Налаштування: ${JSON.stringify({ ...cal, net: useNet, win })}; клітинка ${SH.cell} м, шарів швидкості ${SH.vs.length}.`);
