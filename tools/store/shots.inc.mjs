
/* ============ знімки для Google Play (п. 22): справжня офлайн-карта — квадрат Львова (Сихів) із tests/fixtures/city.pmtiles ============ */
PM.fonts = true; PM.file = 'city';
const OUT = process.env.OUT || 'store'; mkdirSync(OUT, { recursive: true });
const SCRS = [{ n: 'phone', w: 360, h: 640, dpr: 3 }, { n: 'tablet', w: 960, h: 540, dpr: 2 }].filter(x => !process.env.SCR || process.env.SCR.split(',').includes(x.n));
const PA = (process.env.PA || '49.7998,24.0490').split(',').map(Number), PB = (process.env.PB || '49.8016,24.0552').split(',').map(Number);
const size = (await pmFile('city')).length;
let BNAME = 'Сихів'; const PEN = +(process.env.PEN || 3);                                      // підпис фінішу — назва вулиці біля нього (з графа доріг)
// Маршрути — справжніми вулицями квадрата: граф доріг із самої офлайн-карти (у сторінці), найкоротший шлях із перевагою головних доріг;
// другий варіант — той самий пошук зі штрафом на дороги першого.
const routeIn = (page, a, b) => app(page, ([A, B, PEN]) => {
  const m = window.__app.map.map, fs = m.querySourceFeatures('protomaps', { sourceLayer: 'roads' });
  const D = (a, b) => { const kx = 111320 * Math.cos(a[1] * Math.PI / 180); return Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 110540); };
  const key = c => c[0].toFixed(7) + ',' + c[1].toFixed(7), pt = new Map(), adj = new Map();
  for (const f of fs) { const p = f.properties; if (!/major_road|minor_road|highway/.test(p.kind) || /track/.test(p.kind_detail || '')) continue;
    const g = f.geometry, lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [], w = /major|highway/.test(p.kind) ? 0.6 : /service/.test(p.kind_detail || '') ? 2.2 : 1;
    for (const l of lines) for (let i = 1; i < l.length; i++) { const u = key(l[i - 1]), v = key(l[i]); if (u === v) continue; pt.set(u, l[i - 1]); pt.set(v, l[i]); const d = D(l[i - 1], l[i]);
      for (const [x, y] of [[u, v], [v, u]]) { if (!adj.has(x)) adj.set(x, []); adj.get(x).push({ y, d, w, name: p.name || '' }); } } }
  const near = c => { let best = null, bd = 1e9; for (const [k, q] of pt) { if ((adj.get(k) || []).every(e => !e.name)) continue; const d = D(c, q); if (d < bd) { bd = d; best = k; } } return best; };
  const s = near([A[1], A[0]]), t = near([B[1], B[0]]);
  const path = pen => { const dist = new Map([[s, 0]]), prev = new Map(), done = new Set(), q = [[0, s]];
    while (q.length) { q.sort((x, y) => x[0] - y[0]); const [d, u] = q.shift(); if (done.has(u)) continue; done.add(u); if (u === t) break;
      for (const e of adj.get(u) || []) { const nd = d + e.d * e.w * (pen.has(u + '|' + e.y) ? PEN : 1); if (nd < (dist.get(e.y) ?? 1e12)) { dist.set(e.y, nd); prev.set(e.y, [u, e]); q.push([nd, e.y]); } } }
    if (!prev.has(t)) return null; const out = []; let v = t; while (v !== s) { const [u, e] = prev.get(v); out.unshift({ c: pt.get(v), name: e.name, d: e.d, from: u }); v = u; } out.unshift({ c: pt.get(s), name: out[0] ? out[0].name : '', d: 0 }); return out; };
  const r1 = path(new Set());
  if (!r1) { const reach = st => { const seen = new Set([st]), q = [st]; while (q.length) { const u = q.pop(); for (const e of adj.get(u) || []) if (!seen.has(e.y)) { seen.add(e.y); q.push(e.y); } } return seen; };
    const rs = reach(s), comps = []; const left = new Set(pt.keys()); while (left.size && comps.length < 8) { const k = left.values().next().value, c = reach(k); for (const x of c) left.delete(x); comps.push(c.size); }
    return { err: true, nodes: pt.size, edges: [...adj.values()].reduce((a, x) => a + x.length, 0), fs: fs.length, rs: rs.size, hasT: rs.has(t), s, t, comps: comps.sort((a, b) => b - a) }; }
  const pen = new Set(); for (const x of r1) if (x.from) { const k = key(x.c); pen.add(x.from + '|' + k); pen.add(k + '|' + x.from); }
  const r2 = path(pen);
  return { r1: r1.map(x => [x.c[1], x.c[0], x.name, x.d]), r2: r2 && r2.map(x => [x.c[1], x.c[0], x.name, x.d]), nA: (adj.get(s) || []).map(e => e.name).find(Boolean), nB: (adj.get(t) || []).map(e => e.name).find(Boolean) };
}, [a, b, PEN]);
// маршрут у форматі сервера (Valhalla): форма, повороти там, де міняється назва вулиці
function tripOf(r, speed) {
  const cs = r.map(x => [x[0], x[1]]), brg = (p, q) => { const y = Math.sin((q[1] - p[1]) * D2R) * Math.cos(q[0] * D2R), x = Math.cos(p[0] * D2R) * Math.sin(q[0] * D2R) - Math.sin(p[0] * D2R) * Math.cos(q[0] * D2R) * Math.cos((q[1] - p[1]) * D2R); return (Math.atan2(y, x) / D2R + 360) % 360; };
  // поворот — там, де міняється назва вулиці, або де дорога різко повертає (≥ 50°) і до попереднього повороту не менше 60 м
  const cut = [0]; let cur = r[1] ? r[1][2] : '', since = 0;
  for (let i = 1; i < r.length; i++) { const nm = r[i][2]; since += r[i][3];
    const turn = i + 1 < r.length ? Math.abs(((brg(cs[i], cs[i + 1]) - brg(cs[i - 1], cs[i]) + 540) % 360) - 180) : 0;
    if (nm && nm !== cur) { if (i - 1 > cut[cut.length - 1]) { cut.push(i - 1); since = r[i][3]; } cur = nm; }
    else if (turn >= 50 && since >= 60 && i > cut[cut.length - 1]) { cut.push(i); since = 0; } }
  const total = r.reduce((a, x) => a + x[3], 0), mans = [];
  const len = (i0, i1) => r.slice(i0 + 1, i1 + 1).reduce((a, x) => a + x[3], 0);
  for (let k = 0; k < cut.length; k++) { const i0 = cut[k], i1 = k + 1 < cut.length ? cut[k + 1] : r.length - 1, name = r[Math.min(i0 + 1, r.length - 1)][2] || '';
    let type = 1, ins = `Рушайте: ${name}.`;
    if (k) { const a = brg(cs[Math.max(0, i0 - 1)], cs[i0]), b = brg(cs[i0], cs[Math.min(cs.length - 1, i0 + 1)]), dd = ((b - a + 540) % 360) - 180;
      type = dd > 120 ? 11 : dd > 45 ? 10 : dd > 15 ? 9 : dd < -120 ? 14 : dd < -45 ? 15 : dd < -15 ? 16 : 8;
      ins = ({ 8: 'Їдьте прямо', 9: 'Тримайтеся правіше', 10: 'Поверніть праворуч', 11: 'Різко праворуч', 14: 'Різко ліворуч', 15: 'Поверніть ліворуч', 16: 'Тримайтеся лівіше' })[type] + (name ? `: ${name}.` : '.'); }
    const L = len(i0, i1) / 1000; mans.push({ type, instruction: ins, verbal_pre_transition_instruction: ins, street_names: name ? [name] : [], length: L, time: Math.round(L * 1000 / speed), begin_shape_index: i0, end_shape_index: i1 }); }
  mans.push({ type: 4, instruction: 'Ви прибули.', street_names: [], length: 0, time: 0, begin_shape_index: cs.length - 1, end_shape_index: cs.length - 1 });
  const sum = { length: total / 1000, time: Math.round(total / speed) };
  return { legs: [{ shape: enc6(cs), maneuvers: mans, summary: sum }], summary: sum, status: 0 };
}
for (const sc of SCRS) {
  const S = async (page, name) => { await page.screenshot({ path: join(OUT, `${sc.n}-${name}.png`) }); console.log('shot', sc.n, name); };
  let np = null;
  for (let i = 0; i < 3 && !np; i++) np = await newPage(true, { offline: true, realVp: true, viewport: { width: sc.w, height: sc.h }, dpr: sc.dpr, googleDefault: true, baseLayers: false, before: async pg => {
    await pg.addInitScript(([r, n]) => { window.__nativeRev = r; window.__pmSize = n; }, [7, size]);
    // справжні дані програми: місця, міста, перевірені; тривог і каналів на знімку немає
    for (const f of ['stops', 'places', 'verified']) await pg.route(`**/data/${f}.json`, r => r.fulfill({ status: 200, contentType: 'application/json', body: readFileSync(join(ROOT, 'data', f + '.json')) }));
    await pg.route('**/v1/forecast*', r => { const u = new URL(r.request().url()), n = u.searchParams.get('latitude').split(',').length, t0 = Math.floor(Date.now() / 3600e3) * 3600, time = Array.from({ length: 48 }, (_, i) => t0 + i * 3600), z = v => time.map(() => v);
      r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(Array.from({ length: n }, () => ({ hourly: { time, temperature_2m: z(4), precipitation: z(0), snowfall: z(0), weather_code: z(2), wind_gusts_10m: z(15), visibility: z(20000) } }))) }); });
    await pg.route('**/reverse?*', r => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ features: [{ properties: { name: BNAME, city: 'Львів', state: 'Львівська область' } }] }) }));
    await pg.addInitScript(() => { const N = window.ReisNative, h = N.http; N.http = (id, m, url) => { if (/alerts|t\.me/.test(url)) { setTimeout(() => window.__reis && window.__reis('http', { id, status: 404, body: '' }), 20); return; } h(id, m, url); }; });
  } }).catch(e => { console.log('retry', String(e.message).split('\n')[0]); return null; });
  if (!np) continue;
  const { page, ctx, errors } = np;
  const emitN = (type, d) => app(page, ([type, d]) => window.__reis(type, d), [type, d]);
  // тема — денна (за замовчуванням тема «авто» ввечері стала б нічною); THEME=night — нічні знімки
  await app(page, th => { window.__app.S.theme = th; window.__app.bus.emit('settings', 'theme'); }, process.env.THEME || 'day');
  await emitN('locstate', { enabled: true, gps: true, network: true, fine: true, coarse: true, listening: true });
  await emitN('loc', { prov: 'gps', lat: PA[0], lon: PA[1], acc: 4, spd: 0, t: Date.now() });
  await page.waitForFunction(() => { try { return window.__app.map.map.querySourceFeatures('protomaps', { sourceLayer: 'roads' }).length > 50; } catch (e) { return false; } }, null, { timeout: 40000 });
  // у файлі карти квадрат є лише на масштабі 14: дрібніше — порожньо (і сторож офлайн-карти за 20 с перемкнув би на онлайн) — не віддаляємо
  await app(page, () => { const P = window.__app; P.map.map.setMinZoom(innerWidth > 700 ? 15 : 14); P.map.view.follow = false; P.map.view.lastTouch = Date.now() + 3600e3; P.map.map.jumpTo({ center: [24.049, 49.8025], zoom: 14.3 }); }); await sleep(1500);
  await page.waitForFunction(() => { try { return window.__app.map.map.querySourceFeatures('protomaps', { sourceLayer: 'roads' }).length > 50; } catch (e) { return false; } }, null, { timeout: 40000 }).catch(() => console.log('roads wait timeout'));
  const R = await routeIn(page, PA, PB); if (!R || R.err) { console.log('NO ROUTE', JSON.stringify(R)); await ctx.close(); continue; }
  console.log('route', R.nA, '→', R.nB, R.r1.length, R.r2 && R.r2.length, Math.round(R.r1.reduce((a, x) => a + x[3], 0)), R.r2 && Math.round(R.r2.reduce((a, x) => a + x[3], 0)));
  BNAME = R.nB ? R.nB.replace(/\s*(вулиця|проспект|площа)\s*/g, ' ').trim().split(/\s+/).pop() : BNAME;
  const t1 = tripOf(R.r1, 7.5), t2 = R.r2 ? tripOf(R.r2, 6) : null;
  ROUTE.fn = q => ({ body: q.alternates && t2 ? { trip: t1, alternates: [{ trip: t2 }] } : { trip: t1 } });
  await emitN('loc', { prov: 'gps', lat: R.r1[0][0], lon: R.r1[0][1], acc: 4, spd: 0, t: Date.now() }); await sleep(600);
  // 1) вибір варіанта: точка на карті → «Їхати сюди»
  await app(page, b => window.__app.bus.emit('mapPick', { lat: b[0], lon: b[1] }), R.r1[R.r1.length - 1]); await sleep(500);
  await page.click('#pick [data-k="b"]'); await page.waitForSelector('#routePick [data-rp="go"]', { timeout: 20000 }); await sleep(2500);
  // у файлі карти квадрат є лише на масштабі 14 (дрібніше — порожньо): якщо обидва варіанти не влазять, лишаємо 14 з центром на варіантах
  await app(page, rs => { const m = window.__app.map.map; if (m.getZoom() >= 14 && innerWidth < 700) return; const pts = rs.flat(), la = pts.map(p => p[0]), lo = pts.map(p => p[1]);
    const c = [(Math.min(...lo) + Math.max(...lo)) / 2, (Math.min(...la) + Math.max(...la)) / 2], box = document.getElementById('routePick').getBoundingClientRect(), side = box.left > innerWidth * 0.3;
    const z = document.querySelector('#routePick .rp-zoom').getBoundingClientRect(), cx = side ? z.left / 2 : innerWidth / 2 - 30, cy = side ? innerHeight / 2 + 20 : (70 + box.top) / 2;
    m.easeTo({ center: c, zoom: Math.max(m.getMinZoom(), 14.02), offset: [cx - innerWidth / 2, cy - innerHeight / 2], duration: 0 }); }, [R.r1, R.r2 || []]); await sleep(1500);
  await app(page, () => { document.getElementById('toasts').innerHTML = ''; }); await sleep(300);
  await S(page, '2-routes');
  if (sc.n === 'phone') {
    // 2) рейс із поворотом попереду
    await page.click('#routePick [data-rp="go"]'); await sleep(800);
    // GPS «живе»: сторінка сама повторює точку на рейсі раз на 0,7 с (на завантаженій машині таймери запізнюються — щоб програма не вирішила, що GPS зник)
    await app(page, k => { const g = window.__app.guide.g, d = g.idx.total * k, p = g.idx.at(d); window.__keepAt = { prov: 'gps', lat: p.lat, lon: p.lon, acc: 4, spd: 11.5, brg: p.brg };
      clearInterval(window.__keepT); window.__keepT = setInterval(() => window.__reis('loc', { ...window.__keepAt, t: Date.now() }), 700); }, +(process.env.AT || 0.2));
    await sleep(2500); await app(page, () => window.__app.map.setFollow(true)); await sleep(2500);
    await app(page, () => { document.getElementById('toasts').innerHTML = ''; }); await sleep(200);
    await S(page, '1-trip');
    // 3) «Місця»
    await page.click('#tabs button[data-panel="places"]'); await sleep(2500); await S(page, '3-places');
    await page.click('#panelOk'); await sleep(400);
    // 4) без GPS — ведення за розрахунком, кнопки ±100 і «Поворот»
    await app(page, () => { clearInterval(window.__keepT); window.__app.nav.nudge(0); }); await sleep(1200); await app(page, d => window.__app.nav.placeAtD(d), +(process.env.DRD || 60)); await sleep(1500); await app(page, () => window.__app.map.setFollow(true)); await sleep(2000);
    await app(page, () => { document.getElementById('toasts').innerHTML = ''; }); await sleep(200);
    await S(page, '4-nogps');
  }
  console.log(sc.n, 'errors:', errors.slice(0, 5).join(' | '));
  await ctx.close();
}
await browser.close(); server.close();
