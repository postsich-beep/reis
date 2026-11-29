#!/usr/bin/env node
// Генератор даних для проходів 49, 52 і 59 (tests/fixtures/gates/): справжні головні дороги Львова й чотири шляхи справжніми дорогами.
//   node tools/gates-fixture/mkfx.mjs                      — перезаписати tests/fixtures/gates/ (кінці рейсу — типові, нейтральні)
//   node tools/gates-fixture/mkfx.mjs --out /tmp/fx        — записати в іншу теку
//   node tools/gates-fixture/mkfx.mjs --a 49.71,24.07 --b 49.79,24.05   — інші кінці (у межах квадратів tiles/: 49,70…49,82° пн. ш., 23,95…24,14° сх. д.)
// Що виходить:
//  • квадрати z11 у схемі OpenMapTiles (шар transportation, class/ramp) — лише головні дороги; так їх віддає OpenFreeMap, і так їх
//    читає web/js/gates.js. Беруться з квадрата z10 нашої офлайн-карти (z/10_580_348.mvt), від кінців рейсу не залежать;
//  • routes.json: a, b — кінці; gates — ворота біля фінішу (за прототипом gates.mjs): [0] — на Зеленій (Н-09), [1] — на Стрийській;
//    routes — чотири шляхи графом доріг з квадратів z14 (tiles/), щоб підставний сервер маршрутів віддавав їх як свої варіанти:
//      n09  — через Давидів і Н-09 (Зелена), «як Valhalla» (так веде справжній сервер);
//      byp  — об'їзною М-06 і Зуброю;
//      stry — крізь ворота на Стрийській (так веде Google);
//      mid  — крізь ворота на Зеленій «через села».
// Карта — © OpenStreetMap contributors (ODbL). Особистих адрес тут немає й не має бути: кінці — нейтральні точки (див. README теки).
import { readTile } from './mvt.mjs';
import { load, build, nearest, path, cls, dist, kx, KY } from './graph.mjs';
import { costs, len, names } from './costs.mjs';
import { gateways } from './gates.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const HERE = fileURLToPath(new URL('.', import.meta.url)), ROOT = join(HERE, '..', '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const pt = s => s.split(',').map(Number);
// Типові кінці (29.11): старт — точка на дорозі С141215 у південному передмісті (між селами, не адреса), фініш — вулиця Гната
// Хоткевича (Сихів, Львів). Підібрано так, щоб ворота на Стрийській і на Зеленій (Н-09) лишились, а порядок варіантів і межа
// «Стрийська перша, поки сервер дає їй до 42 хв проти 34» — як на попередніх даних (проходи 49, 52, 59). Інші кінці — --a/--b,
// але тоді числа в проходах зсунуться: див. tests/fixtures/gates/README.md.
const S = pt(arg('--a', '49.7221,24.0943')), T = pt(arg('--b', '49.7940,24.0462'));
const OUT = arg('--out', join(ROOT, 'tests', 'fixtures', 'gates'));
mkdirSync(OUT, { recursive: true });

/* ---------- квадрати z11 (головні дороги) ---------- */
const tile = readTile(join(HERE, 'z', '10_580_348.mvt')); const roads = [];
for (const ft of tile.roads) if (ft.type === 2 && /major_road|highway/.test(ft.props.kind)) for (const l of ft.lines) roads.push({ cls: ft.props.kind_detail, c: l });
// спрощення Дугласа — Пекера (метри)
const segD = (p, a, b) => { const X = k => [(k[1] - a[1]) * kx(a[0]), (k[0] - a[0]) * KY], [bx, by] = X(b), [px, py] = X(p), L2 = bx * bx + by * by; const tt = L2 ? Math.max(0, Math.min(1, (px * bx + py * by) / L2)) : 0; return Math.hypot(px - tt * bx, py - tt * by); };
const dp = (c, tol) => { if (c.length < 3) return c.slice(); const keep = new Uint8Array(c.length); keep[0] = keep[c.length - 1] = 1; const st = [[0, c.length - 1]]; while (st.length) { const [a, b] = st.pop(); let m = -1, md = tol; for (let i = a + 1; i < b; i++) { const d = segD(c[i], c[a], c[b]); if (d > md) { md = d; m = i; } } if (m > 0) { keep[m] = 1; st.push([a, m], [m, b]); } } return c.filter((_, i) => keep[i]); };
// --- кодувальник MVT ---
const vint = (out, v) => { v = Math.round(v); while (v > 0x7f) { out.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); } out.push(v); };
const zz = n => (n < 0 ? -2 * n - 1 : 2 * n);
const bytes = (out, field, arr) => { vint(out, (field << 3) | 2); vint(out, arr.length); for (const b of arr) out.push(b); };
const str = s => [...new TextEncoder().encode(s)];
const Z = 11, N = 2 ** Z, EXT = 4096;
const tx = lon => (lon + 180) / 360 * N, ty = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * N; };
const CL = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor'];
function encodeTile(X, Y, lines) {
  const layer = []; bytes(layer, 1, str('transportation'));
  const feats = [];
  for (const { cls: c, c: pts, ramp } of lines) { const geom = []; let cx = 0, cy = 0; const P = pts.map(p => [Math.round((tx(p[1]) - X) * EXT), Math.round((ty(p[0]) - Y) * EXT)]);
    const Q = P.filter((p, i) => !i || p[0] !== P[i - 1][0] || p[1] !== P[i - 1][1]); if (Q.length < 2) continue;
    vint(geom, 9); vint(geom, zz(Q[0][0] - cx)); vint(geom, zz(Q[0][1] - cy)); cx = Q[0][0]; cy = Q[0][1];
    vint(geom, 2 | ((Q.length - 1) << 3)); for (let i = 1; i < Q.length; i++) { vint(geom, zz(Q[i][0] - cx)); vint(geom, zz(Q[i][1] - cy)); cx = Q[i][0]; cy = Q[i][1]; }
    const tags = []; vint(tags, 0); vint(tags, CL.indexOf(c)); if (ramp) { vint(tags, 1); vint(tags, CL.length); }
    const f = []; bytes(f, 2, tags); vint(f, (3 << 3) | 0); vint(f, 2); bytes(f, 4, geom); feats.push(f); }
  for (const f of feats) bytes(layer, 2, f);
  bytes(layer, 3, str('class')); bytes(layer, 3, str('ramp'));
  for (const c of CL) { const v = []; bytes(v, 1, str(c)); bytes(layer, 4, v); }
  { const v = []; vint(v, (5 << 3) | 0); vint(v, 1); bytes(layer, 4, v); }                 // значення 1 (ramp)
  vint(layer, (5 << 3) | 0); vint(layer, EXT); vint(layer, (15 << 3) | 0); vint(layer, 2);
  const out = []; bytes(out, 3, layer); return Uint8Array.from(out);
}
const all = roads.map(r => ({ cls: r.cls.replace('_link', ''), ramp: /_link/.test(r.cls), c: dp(r.c, 4) }));
let total = 0; const made = [];
for (let X = Math.floor(tx(23.955)); X <= Math.floor(tx(24.135)); X++) for (let Y = Math.floor(ty(49.84)); Y <= Math.floor(ty(49.68)); Y++) {
  // у квадрат — шматки ліній, що лежать у ньому (із запасом 3 % по краях)
  const inT = p => { const x = tx(p[1]) - X, y = ty(p[0]) - Y; return x >= -0.03 && x <= 1.03 && y >= -0.03 && y <= 1.03; }, lines = [];
  for (const r of all) { let cur = null; for (let i = 0; i < r.c.length; i++) { const on = inT(r.c[i]) || (i > 0 && inT(r.c[i - 1])) || (i + 1 < r.c.length && inT(r.c[i + 1])); if (on) { if (!cur) { cur = []; lines.push({ cls: r.cls, ramp: r.ramp, c: cur }); } cur.push(r.c[i]); } else cur = null; } }
  const buf = encodeTile(X, Y, lines.filter(l => l.c.length > 1)); writeFileSync(join(OUT, `${Z}_${X}_${Y}.pbf`), buf); total += buf.length; made.push(`${Z}/${X}/${Y}: ${buf.length} Б, ліній ${lines.length}`); }
console.log(made.join('\n'), '\nразом', total, 'Б');

/* ---------- шляхи ---------- */
const G = build(load().roads), { costV } = costs(G);
const s = nearest(G, S, (n, i) => G.deg[i] >= 1), t = nearest(G, T);
const route = (pts, c = costV) => { const ids = [s, ...pts.map(p => nearest(G, p, n => n.e.some(e => /primary|trunk/.test(cls(e.r))))), t]; let nodes = [], edges = []; for (let i = 0; i + 1 < ids.length; i++) { const p = path(G, ids[i], ids[i + 1], c); if (!p) throw new Error(`шляху немає: ${JSON.stringify(G.nodes[ids[i]].p)} → ${JSON.stringify(G.nodes[ids[i + 1]].p)}`); nodes = nodes.concat(i ? p.nodes.slice(1) : p.nodes); edges = edges.concat(p.edges); } return { nodes, edges }; };
const rho = Math.max(1500, Math.min(6000, 0.3 * dist(S, T)));
const gs = gateways(roads.map(r => ({ cls: r.cls, c: r.c })), T, S, rho), ga = gateways(roads.map(r => ({ cls: r.cls, c: r.c })), S, T, rho);
if (gs.length < 2) throw new Error(`воріт біля фінішу знайдено ${gs.length} — потрібні два (Зелена й Стрийська): інший фініш`);
if (ga.length) console.warn(`УВАГА: ворота й біля старту (${ga.length}) — застосунок питатиме сервер ще раз, проходи 49/52 чекають одного запиту`);
// ворота: на Стрийській — західні, на Зеленій (Н-09) — східні; порядок у файлі сталий: [0] — Зелена, [1] — Стрийська
const byLon = gs.slice().sort((x, y) => y.p[1] - x.p[1]), gZel = byLon[0], gStry = byLon[byLon.length - 1];
// точки «через» тримають кожен шлях у своєму коридорі, хоч би де лежали кінці в межах квадратів
const R = {
  n09: route([[49.7518, 24.1340], [49.78337, 24.07961]]),   // Давидів (Н-09) і Зелена біля воріт
  byp: route([[49.76724, 24.04345], [49.7768, 24.0476]]),    // об'їзна М-06 між Солонкою й Зуброю, далі С141264 на Сихів
  stry: route([gStry.p]),                                    // крізь ворота на Стрийській
  mid: route([[49.7499, 24.0926], gZel.p])                   // Кротошин («через села») і ворота на Зеленій
};
const out = { a: S, b: T, gates: [gZel, gStry].map(g => ({ p: g.p.map(v => +v.toFixed(6)), cls: g.cls, inward: Math.round(g.inward) })), routes: {} };
for (const k in R) { const c = dp(R[k].nodes.map(i => G.nodes[i].p), 3).map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]); out.routes[k] = { coords: c, km: +(len(R[k]) / 1000).toFixed(2), roads: names(R[k]) }; }
writeFileSync(join(OUT, 'routes.json'), JSON.stringify(out));
console.log(`старт ${S} → фініш ${T}: ${(dist(S, T) / 1000).toFixed(1)} км по прямій, коло воріт ${Math.round(rho)} м`);
for (const [k, v] of Object.entries(out.routes)) console.log(`${k}: ${v.km} км, точок ${v.coords.length}; від старту ${Math.round(dist(S, v.coords[0]))} м, до фінішу ${Math.round(dist(T, v.coords[v.coords.length - 1]))} м · ${v.roads}`);
console.log('ворота:', JSON.stringify(out.gates), `(знайдено ${gs.length})`);
