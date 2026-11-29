// Граф доріг із квадратів офлайн-карти (z14, схема Protomaps: шар roads, клас у kind_detail) + Дейкстра з довільною «ціною» ребра.
// Квадрати — у tiles/ поруч (Львів і південне передмістя, © OpenStreetMap contributors, ODbL).
import { readTile } from './mvt.mjs';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export const KY = 110540, kx = lat => Math.cos(lat * Math.PI / 180) * 111320;
export const dist = (a, b) => Math.hypot((b[1] - a[1]) * kx(a[0]), (b[0] - a[0]) * KY);
export function load(dir = fileURLToPath(new URL('./tiles', import.meta.url))) {
  const roads = [], places = [];
  for (const f of readdirSync(dir).sort()) if (f.endsWith('.mvt')) { const t = readTile(dir + '/' + f);
    for (const ft of (t.roads || [])) if (ft.type === 2) for (const l of ft.lines) if (l.length > 1) roads.push({ ...ft.props, c: l });
    for (const ft of (t.places || [])) if (ft.type === 1 && ft.lines[0]) places.push({ ...ft.props, p: ft.lines[0][0] }); }
  return { roads, places };
}
const DRIVE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'road']);
export const cls = r => (r.kind_detail || '').replace('_link', '');
export function build(roads) {
  const R = roads.filter(r => DRIVE.has(r.kind_detail));
  const nodes = [], grid = new Map();
  const nodeOf = p => { const cy = Math.floor(p[0] * KY / 2), cx = Math.floor(p[1] * kx(49.77) / 2);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const l = grid.get((cy + dy) + ':' + (cx + dx)); if (l) for (const i of l) if (dist(nodes[i].p, p) < 1.0) return i; }
    const i = nodes.length; nodes.push({ p, e: [] }); const k = cy + ':' + cx; (grid.get(k) || grid.set(k, []).get(k)).push(i); return i; };
  const segs = [], ends = new Set();
  const add = (a, b, r) => { const L = dist(nodes[a].p, nodes[b].p); nodes[a].e.push({ to: b, L, r }); if (r.oneway !== 'yes') nodes[b].e.push({ to: a, L, r }); };
  for (const r of R) { ends.add(nodeOf(r.c[0])); ends.add(nodeOf(r.c[r.c.length - 1])); let prev = null;
    for (const p of r.c) { const i = nodeOf(p); if (prev != null && prev !== i) { add(prev, i, r); segs.push([prev, i, r]); } prev = i; } }
  // кінці ліній, обрізаних на межі квадрата, — до відрізка тієї самої дороги в сусідньому квадраті
  const sg = new Map(), sc = p => [Math.floor(p[0] * KY / 60), Math.floor(p[1] * kx(49.77) / 60)];
  segs.forEach((s, si) => { const a = sc(nodes[s[0]].p), b = sc(nodes[s[1]].p); for (let y = Math.min(a[0], b[0]); y <= Math.max(a[0], b[0]); y++) for (let x = Math.min(a[1], b[1]); x <= Math.max(a[1], b[1]); x++) { const k = y + ':' + x; (sg.get(k) || sg.set(k, []).get(k)).push(si); } });
  let joined = 0;
  for (const i of ends) { const p = nodes[i].p, c = sc(p);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const si of (sg.get((c[0] + dy) + ':' + (c[1] + dx)) || [])) { const [a, b, r] = segs[si]; if (a === i || b === i) continue;
      const A = nodes[a].p, B = nodes[b].p, X = k => [(k[1] - A[1]) * kx(A[0]), (k[0] - A[0]) * KY], [bx, by] = X(B), [px, py] = X(p), L2 = bx * bx + by * by; if (!L2) continue;
      const t = (px * bx + py * by) / L2; if (t < -0.02 || t > 1.02) continue; if (Math.hypot(px - t * bx, py - t * by) > 1.5) continue;
      const La = dist(p, A), Lb = dist(p, B);
      nodes[i].e.push({ to: b, L: Lb, r }); nodes[a].e.push({ to: i, L: La, r });
      if (r.oneway !== 'yes') { nodes[i].e.push({ to: a, L: La, r }); nodes[b].e.push({ to: i, L: Lb, r }); }
      joined++; } }
  // «щільність» вузла: скільки перехресть (вузлів зі ступенем ≥ 3) у радіусі 400 м — грубий відповідник density у Valhalla
  const deg = nodes.map(n => new Set(n.e.map(e => e.to)).size), xg = new Map();
  nodes.forEach((n, i) => { if (deg[i] >= 3) { const k = Math.floor(n.p[0] * KY / 400) + ':' + Math.floor(n.p[1] * kx(49.77) / 400); xg.set(k, (xg.get(k) || 0) + 1); } });
  for (const n of nodes) { const cy = Math.floor(n.p[0] * KY / 400), cx = Math.floor(n.p[1] * kx(49.77) / 400); let s = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += xg.get((cy + dy) + ':' + (cx + dx)) || 0; n.dens = s; }
  return { nodes, deg, joined };
}
export function nearest(G, p, ok = null) { let bi = -1, bd = 1e9; for (let i = 0; i < G.nodes.length; i++) { if (ok && !ok(G.nodes[i], i)) continue; const d = dist(G.nodes[i].p, p); if (d < bd) { bd = d; bi = i; } } return bi; }
// cost(e, u) — секунди за ребро e з вузла u
export function path(G, s, t, cost) {
  const N = G.nodes.length, D = new Float64Array(N).fill(Infinity), P = new Int32Array(N).fill(-1), PE = new Array(N), done = new Uint8Array(N); D[s] = 0;
  const h = [[0, s]], push = x => { h.push(x); let i = h.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (h[j][0] <= h[i][0]) break; [h[i], h[j]] = [h[j], h[i]]; i = j; } };
  const pop = () => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[i], h[m]] = [h[m], h[i]]; i = m; } } return top; };
  while (h.length) { const [d, u] = pop(); if (done[u]) continue; done[u] = 1; if (u === t) break; for (const e of G.nodes[u].e) { const w = cost(e, u); if (d + w < D[e.to]) { D[e.to] = d + w; P[e.to] = u; PE[e.to] = e; push([D[e.to], e.to]); } } }
  if (!isFinite(D[t])) return null; const nodes = [], edges = []; for (let u = t; u !== -1; u = P[u]) { nodes.push(u); if (PE[u] && P[u] !== -1) edges.push(PE[u]); }
  return { cost: D[t], nodes: nodes.reverse(), edges: edges.reverse() };
}
