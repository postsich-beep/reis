// Наскрізна перевірка без заліза (п. 34–36, 38): симулятор шини фури (C, firmware/core) → фільтр модуля → пакети Bluetooth
// протоколу v1 → розбір у веб-частині (web/js/obd.js: onMod → parsePkt → feed) → 24 показання.
// Запуск: node tests/fw-roundtrip.mjs  (потрібні gcc і make: пакети робить firmware/test/test_core --dump).
// Сюди ж: загублений пакет ловиться за номером; CCVS1 від двох блоків не «блимає»; STAT, INFO, IMU, WIFI розбираються.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// оточення браузера, якого потребують core.js та i18n.js
globalThis.window = globalThis; globalThis.addEventListener = () => {};
const mem = new Map(); globalThis.localStorage = { getItem: k => mem.has(k) ? mem.get(k) : null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.indexedDB = { open() { throw new Error('no idb'); } };
try { Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'uk' }, configurable: true }); } catch (_) {}
globalThis.document = { addEventListener() {}, hidden: false, documentElement: { lang: 'uk' } };

let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) fails++; console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond || !extra ? '' : ' — ' + extra)); };

// 1. пакети з симулятора (той самий код ядра, що в прошивці)
const out = join(ROOT, 'firmware', 'test', 'build', 'packets.txt');
try { execFileSync('make', ['-s', '-C', join(ROOT, 'firmware', 'test'), 'dump'], { stdio: ['ignore', 'pipe', 'inherit'] }); }
catch (e) { console.error('не вдалося зібрати й запустити firmware/test (потрібні gcc і make): ' + e.message); process.exit(2); }
const lines = readFileSync(out, 'utf8').trim().split('\n').map(l => { const [c, h] = l.split(' '); return { c, h }; });
// --fixture: перші 10 с запису (+ скан Wi-Fi) — для проходу 54 у tests/e2e.mjs (там gcc не потрібен)
if (process.argv.includes('--fixture')) {
  const tOf = h => parseInt(h.slice(4, 12).match(/../g).reverse().join(''), 16), dir = join(ROOT, 'tests', 'fixtures', 'fw');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'packets-10s.txt'), lines.filter(x => x.c === 'info' || x.c === 'wifi' || tOf(x.h) < 10000).map(x => x.c + ' ' + x.h).join('\n') + '\n');
  console.log('записано tests/fixtures/fw/packets-10s.txt');
}

const obd = await import(pathToFileURL(join(ROOT, 'web', 'js', 'obd.js')).href);
const T0 = 1_800_000_000_000;                                     // «телефонний» час початку запису
let maxGap = 0, lastSpeedAt = null, speedSrcSwitch = 0, prevSpeed = null, nPk = 0;
for (const { c, h } of lines) {
  const t = parseInt(h.slice(4, 12).match(/../g).reverse().join(''), 16);   // t0 пакета — мс від увімкнення модуля
  const now = T0 + t + 30;                                         // пакет доходить до телефона трохи пізніше
  nPk += obd.onMod({ c, h }, now);
  const v = obd.st.vals.speedW;
  if (v) { if (prevSpeed != null && v.sa !== prevSpeed) speedSrcSwitch++; prevSpeed = v.sa; if (lastSpeedAt != null) maxGap = Math.max(maxGap, v.t - lastSpeedAt); lastSpeedAt = v.t; }
}
const end = T0 + 60000 + 30;
const V = {}; for (const p of obd.PARAMS) { const x = obd.fresh(p.k, end); V[p.k] = x == null ? null : +x.toFixed(3); }
console.log('пакетів у файлі', lines.length, '· розібрано', nPk, '· втрачено за номерами', obd.st.lost, '· кадрів з показаннями', obd.st.frames);
console.log(JSON.stringify(V));

// 2. 24 показання — ті, що заклав симулятор (стан після 30-ї секунди)
const exp = { speedW: 62, speedT: 61.75, axle: 85.9, rpm: 1350, gear: 11, brake: 40, accel: 32, cruise: 1, park: 0, abs: 0, asr: 0, fuelRate: 32.6, fuelLvl: 66.4, adblue: 76, fuelTot: 123456.5, cool: 85, amb: 21, batt: 28, hours: 5000, steer: -5.094, yaw: -0.16, latAcc: -0.017, lonAcc: 0.2 };
let bad = [];
for (const [k, e] of Object.entries(exp)) { const tol = k === 'steer' || k === 'yaw' ? 0.06 : k === 'amb' ? 0.05 : k === 'axle' ? 0.01 : 0.011; if (V[k] == null || Math.abs(V[k] - e) > tol) bad.push(`${k}: ${V[k]} (чекали ${e})`); }
const dExp = 281351.280 + (85.5 * 30 + 62 * 30) / 3600; if (V.dist == null || Math.abs(V.dist - dExp) > 0.03) bad.push(`dist: ${V.dist} (чекали ≈${dExp.toFixed(3)})`);
ok(`усі ${obd.PARAMS.length} показання зійшлися з тим, що заклав симулятор`, obd.PARAMS.length === 24 && bad.length === 0, bad.join('; '));
ok('усі показання свіжі в кінці запису (модуль шле не рідше, ніж STALE = 5 с)', obd.freshCount(end) === 24, String(obd.freshCount(end)));
// 3. загублені пакети: симулятор навмисно не віддав пакети CAN з номером 77 — за 60 с (600 пакетів) номер обходить 0…255
// двічі, тож таких пакетів три; телефон рахує їх за пропусками номерів, і перехід 255 → 0 пропуском не вважає
ok(`загублені пакети спіймано за номером (втрачено: ${obd.st.lost} з 3)`, obd.st.lost === 3);
// 4. CCVS1 приходить від двигуна (0x00) і від панелі (0x17, на 5 км/год більше) — показання тримається за двигуном, не «блимає»
ok(`швидкість за колесами — від двигуна (адреса ${obd.st.vals.speedW && obd.st.vals.speedW.sa}), без перескоків між джерелами (${speedSrcSwitch})`, obd.st.vals.speedW && obd.st.vals.speedW.sa === 0 && speedSrcSwitch <= 1 && V.speedW === 62);
ok('обидва джерела CCVS1 видно в журналі джерел', Object.keys(obd.st.src[0xFEF1] || {}).sort().join() === '0,23', JSON.stringify(obd.st.src[0xFEF1]));
ok(`найбільша пауза між оновленнями швидкості — ${maxGap} мс (менше 1 с)`, maxGap > 0 && maxGap <= 1000);
// 5. STAT, INFO, IMU, WIFI
const m = obd.st.mod, i = obd.st.info, u = obd.st.imu, w = obd.st.wifi;
ok(`STAT: шина ${m && m.bus} ${m && m.kbps} кбіт/с, ${m && m.v} В, можливості ${m && m.caps}`, m && m.bus === 'locked' && m.kbps === 250 && m.v === 27.8 && m.caps === 7 && m.heap === 180 && m.sleep === null && (m.flags & obd.FL.CHARGING) && (m.flags & obd.FL.SYS24));
ok(`INFO: протокол ${i && i.proto}, прошивка ${i && i.fw}, плата ${i && i.hw}, «${i && i.name}», датчик 0x${i && i.imuWho.toString(16)}`, i && i.proto === 1 && i.fw === '0.1.0' && i.hw === 1 && i.name === 'Reis-TEST01' && i.imuWho === 0x68 && i.git === 'abc1234');
ok(`IMU (як sens телефона): a ${u && u.a.join('/')}, w ${u && u.w.join('/')}, курс ${u && u.yaw}°, ${u && u.n} вимірювань за ${u && u.dt} с`,
  u && Math.abs(u.a[2] - 9.81) < 0.002 && Math.abs(u.w[2] + 0.05) < 1e-5 && u.n === 100 && Math.abs(u.dt - 1) < 0.002 && Math.abs(u.yaw - 171.9) < 0.3 && u.temp === 31.5);
ok(`WIFI: ${w && w.ap.length} точки, перша ${w && w.ap[0].b} ${w && w.ap[0].r} дБм, канал ${w && w.ap[0].ch}`, w && w.ap.length === 2 && w.ap[0].b === '02:11:22:33:44:55' && w.ap[0].r === -61 && w.ap[0].ch === 6 && w.ap[1].r === -80);
ok(`рядок стану: «${obd.statusLine(end)}»`, obd.statusLine(end) === 'шина 250 кбіт/с · 27,8 В · датчик руху · прошивка 0.1.0 · втрачено пакетів: 3');
// 6. зіпсований пакет не ламає розбір
const before = obd.st.frames; obd.onMod({ c: 'can', h: '01' }, end); obd.onMod({ c: 'can', h: 'zz' }, end); obd.onMod({ c: 'can', h: ['010500000000' + '00' + '00F1FE98' + '09'] }, end);
ok('зіпсовані пакети пропускаються без помилки', obd.st.frames === before);

console.log(`${checks - fails} / ${checks} перевірок пройдено`);
process.exit(fails ? 1 : 0);
