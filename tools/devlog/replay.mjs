// Повторення поїздки з журналу «Допомога в розробці» на стенді: ті самі точки GPS, датчики, рейс і дотики водія —
// у той самий код ведення (web/js/nav.js), секунда в секунду. Так складне місце з дороги стає перевіркою: виправили —
// прогнали журнал ще раз і бачимо, що позначка вже не стоїть.
//   node tools/devlog/replay.mjs <журнал.json> [--from ГГ:ХХ] [--to ГГ:ХХ] [--every 10] [--opts '{"gHold":false}'] [--no-drstate]
// Друкує: щосекундно (кожні --every с) — режим, відстань уздовж рейсу, стан замка на повороті; події (пройдено, «був?»);
// у кінці — де повторення розійшлося з тим, що записав телефон (ГПСЧ у хмарі інший, тож невеликі розбіжності — норма).
// (1.1.51) Позначки водія («жучок») друкуються завжди, коли входять у --from/--to; перерви в журналі довші за 2 хв (програму
// закрили, журнал вимикали) пропускаємо одним кроком, а не секунда за секундою. Файл «останні 30 хв / 2 год» має на початку рейс,
// що був до шматка, але стан ведення на початку шматка повторення не знає — перші хвилини можуть розходитися з телефоном.
// (1.1.52) Рядок 'i' посередині журналу — програму перезапустили: повторення теж «перезапускає» ведення (nav.benchRestart) зі
// збереженим перед тим (reis.lastGood, reis.drState). --no-drstate — як до 1.1.50, без збереженого розрахунку.
// Журнали — особисті поїздки: у репозиторій не класти (тека devlogs/ у .gitignore).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--'));
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
if (!file) { console.log('node tools/devlog/replay.mjs <журнал.json> [--from 14:05] [--to 14:40] [--every 10] [--opts JSON]'); process.exit(1); }
let raw = readFileSync(file); if (raw[0] === 0x1f && raw[1] === 0x8b) raw = createRequire(import.meta.url)('zlib').gunzipSync(raw);
const J = JSON.parse(raw.toString('utf8'));
// той самий «браузер», що й у tests/bench/drbench.mjs
globalThis.window = globalThis; globalThis.addEventListener = () => {};
const mem = new Map(); globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.indexedDB = { open() { throw new Error('no idb'); } };
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'uk' }, configurable: true }); } catch (_) {}
globalThis.document = { addEventListener() {}, hidden: false };
const rows = J.rows.slice().sort((a, b) => a[1] - b[1]);
let NOW = rows.length ? rows[0][1] : Date.now(); Date.now = () => NOW; globalThis.performance = { now: () => NOW };
const core = await import('../../web/js/core.js'), nav = await import('../../web/js/nav.js'), locate = await import('../../web/js/locate.js');
const agent = await import('../../web/js/agent.js');
// (1.1.54) --score: кожна точна НОВА точка вишок на рейсі — перевірка: де в цю мить (ще до точки) стояли позначка повторення,
// позначка телефона й версія «Штурмана». Слухача ставимо раніше за Штурмана — він точки ще не бачив.
const score = { rep: [], tel: [], ag: [], agAll: [] }; let prevFix = null, lastTel = null;
if (args.includes('--score')) core.bus.on('netFix', f => {
  const R = nav.navRoute(); if (!R || f.acc > 150) return; const same = prevFix && prevFix.lat === f.lat && prevFix.lon === f.lon; prevFix = f; if (same) return;
  const l = R.locate(f, null); if (!l || l.off > Math.max(400, 3 * f.acc)) return;
  const P = nav.pos, v = agent.view();
  if (P.mode === 'dr' && P.rd != null && P.onRoute) score.rep.push(Math.abs(P.rd - l.d));
  if (lastTel != null) score.tel.push(Math.abs(lastTel - l.d));
  if (v.st === 'found') score.ag.push(Math.abs(v.d - l.d)); if (v.d != null) score.agAll.push(Math.abs(v.d - l.d));
});
agent.agInit();                                                        // (1.1.54) «Штурман» — на тих самих подіях
locate.locInit({ noTimer: true });                                     // (1.1.53) протокол «Де я?» — крок щосекунди разом із веденням
const { RouteIndex, bus, S } = core, M = J.meta || {};
if (M.truck) S.truck = M.truck; if (M.drAlgo) S.drAlgo = M.drAlgo; if (M.accUse) S.accUse = M.accUse; if (M.gyroCal) S.gyroCal = M.gyroCal;
S.drOpts = { ...(M.drOpts || {}), ...(opt('opts') ? JSON.parse(opt('opts')) : {}) };
nav.benchStart();
const hm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0'); };
const at = s => { if (!s) return null; const [h, m] = s.split(':').map(Number), d = new Date(rows[0][1]); d.setHours(h, m, 0, 0); return +d; };
const from = at(opt('from')) || -Infinity, to = at(opt('to')) || Infinity, every = +(opt('every') || 10);
bus.on('cpPass', e => NOW >= from && NOW <= to && console.log(hm(NOW), 'ПРОЙДЕНО', JSON.stringify(e).slice(0, 160)));
bus.on('cpAsk', e => NOW >= from && NOW <= to && console.log(hm(NOW), '«БУВ?»', JSON.stringify(e).slice(0, 160)));
const logged = new Map(); for (const r of rows) if (r[0] === 'p') logged.set(Math.round(r[1] / 1000), r[2]);
let nextTick = rows.length ? rows[0][1] + 1000 : 0, k = 0, diff = [], firstI = true;
const noDr = args.includes('--no-drstate');
for (const ev of ['drStart', 'posUnconf', 'netReloc', 'netOff', 'drResume', 'locState', 'locHyp', 'locAsk', 'locClaim', 'agFound', 'agDrill', 'hand', 'feltTurn']) bus.on(ev, e => NOW >= from && NOW <= to && (ev !== 'feltTurn' || args.includes('--felt')) && console.log(hm(NOW), ev.toUpperCase(), JSON.stringify(e).slice(0, 200)));
const act = a => { if (!a) return; if (a.k === 'claim') locate.declare(a.by || 'operator'); else if (a.k === 'turn') nav.passTurn(); else if (a.k === 'place') nav.placeAtD(a.d); else if (a.k === 'here') nav.setManual({ lat: a.lat, lon: a.lon }); else if (a.k === 'cp') nav.jumpToCp(a.d); else if (a.k === 'nudge') nav.nudge(a.d); else if (a.k === 'speed') nav.setManualSpeed(a.kmh); else if (a.k === 'accept') nav.acceptPending(); };
function tick() {
  nav.benchTick(); locate.locTick(NOW);
  const P = nav.pos, st = nav.debugState().pf, g = st && st.gate, sec = Math.round(NOW / 1000), L = logged.get(sec);
  if (L) lastTel = L.rd != null && L.m === 'dr' ? L.rd : null;
  if (L && L.rd != null && P.rd != null && P.mode === 'dr') diff.push({ t: NOW, d: P.rd - L.rd });
  if (NOW >= from && NOW <= to && (sec % every === 0)) console.log(hm(NOW), P.mode.padEnd(4), 'rd', P.rd == null ? '—' : Math.round(P.rd), 'тел.', L && L.rd != null ? Math.round(L.rd) : '—', g ? `| поворот ${g.ang ?? ''}° ${g.state ?? ''} ${g.prog ?? ''}°${g.ask ? ' «був?»' : ''}` : '', agLine());
}
// (1.1.54) що думає «Штурман»: стан і версії (км, ±м, %)
function agLine() { const v = agent.view(); return v.st === 'off' || v.st === 'idle' ? '' : v.st === 'gps' ? '| Штурман: GPS' + (v.drilling ? ', тренується' : '') : `| Штурман ${v.st === 'found' ? 'ЗНАЙШОВ' : v.st === 'near' ? 'майже' : 'шукає'}: ` + v.peaks.slice(0, 3).map(p => `${(p.d / 1000).toFixed(1)} км ±${p.sig} ${Math.round(p.mass * 100)}%`).join(', ') + (v.odd ? ' (не на рейсі?)' : '') + (v.drilling ? ' +трен.' : ''); }
if (J.sum) console.log('Зведення телефона:', JSON.stringify(J.sum).slice(0, 600));
for (const r of rows) {
  if (r[1] - nextTick > 120000) nextTick = r[1] - 1000;               // перерва в журналі — пропускаємо
  while (nextTick <= r[1]) { NOW = nextTick; tick(); nextTick += 1000; }
  NOW = r[1];
  if (r[0] === 'r') { if (r[2] && r[2].c) nav.setRoute(new RouteIndex(r[2].c), r[2].mans); else nav.setRoute(null); }
  else if (r[0] === 'g') bus.emit('gps', r[2]);
  else if (r[0] === 's') bus.emit('sens', r[2]);
  else if (r[0] === 'm') bus.emit('modSens', r[2]);
  else if (r[0] === 'i') { if (firstI) firstI = false; else { console.log(hm(NOW), 'ПЕРЕЗАПУСК програми' + (noDr ? ' (без збереженого розрахунку, як до 1.1.50)' : '')); nav.benchRestart({ noDrState: noDr }); } }
  else if (r[0] === 'q') bus.emit('gnssq', r[2]);                   // (1.1.51) рівень сигналу — за ним nav.js вирішує «глушіння»
  else if (r[0] === 'n') bus.emit('gnss', r[2]);
  else if (r[0] === 'a') act(r[2]);
  else if (r[0] === 'k' && NOW >= from && NOW <= to) console.log(hm(NOW), 'ПОЗНАЧКА', r[2] && r[2].why || '', '| телефон бачив:', r[2] && r[2].m, 'rd', r[2] && r[2].rd, '| повторення:', nav.pos.mode, 'rd', nav.pos.rd == null ? '—' : Math.round(nav.pos.rd));
}
const ab = diff.map(x => Math.abs(x.d)).sort((a, b) => a - b);
if (args.includes('--score')) { const q = (a, p) => { const x = a.slice().sort((m, n) => m - n); return x.length ? Math.round(x[Math.min(x.length - 1, Math.floor(p * x.length))]) : null; };
  const line = (nm, a) => `${nm}: звірок ${a.length}, медіана ${q(a, 0.5)} м, 90 % ${q(a, 0.9)} м, понад 3 км — ${a.filter(x => x > 3000).length}`;
  console.log('\nПроти нових точних точок вишок на рейсі (у мить перед точкою):\n  ' + line('телефон, як було', score.tel) + '\n  ' + line('повторення на цьому коді', score.rep) + '\n  ' + line('Штурман, коли «знайшов»', score.ag) + '\n  ' + line('Штурман, будь-коли', score.agAll)); }
console.log(`\nБез GPS: ${diff.length} с; повторення проти телефона — медіана ${ab.length ? Math.round(ab[ab.length >> 1]) : 0} м, 95% ${ab.length ? Math.round(ab[Math.floor(0.95 * (ab.length - 1))]) : 0} м`);
