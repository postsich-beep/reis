// Дві «ціни» ребра графа (секунди): «як Google» і «як Valhalla» — для розбору, чому сервер маршрутів не заходить у місто головною
// вулицею (звіт «Маршрути», 27.11). Раніше — exp2.mjs із вписаними кінцями рейсу; тепер кінці передає mkfx.mjs.
import { cls } from './graph.mjs';
const VG = { motorway: 100, trunk: 80, primary: 58, secondary: 48, tertiary: 42, unclassified: 38, residential: 25, living_street: 10, road: 20 };
export function costs(G) {
  const u = n => Math.min(1, n.dens / 45);                                   // 0 — село/поле, 1 — щільне місто
  const sec = (e, k = 1) => e.L / ((VG[cls(e.r)] || 20) * (/link/.test(e.r.kind_detail) ? 0.7 : 1) / 3.6) * k;
  // «як Google»: час за класом дороги, у місті трохи повільніше, невеликий додаток на перехрестях
  const costG = (e, a) => sec(e) * (1 + 0.25 * u(G.nodes[a])) + (G.deg[e.to] >= 3 ? 1.5 * u(G.nodes[e.to]) : 0);
  // «як Valhalla»: той самий час × множник щільності (0,85…1,225) + перехрестя × (1…3,5) — їх у місті багато
  const costV = (e, a) => sec(e) * (0.85 + 0.375 * u(G.nodes[a])) + (G.deg[e.to] >= 3 ? 2.5 * (1 + 2.5 * u(G.nodes[e.to])) : 0);
  return { costG, costV };
}
/** Назви доріг шляху з довжиною, км (сім найдовших). */
export const names = p => { const m = new Map(); for (const e of p.edges) { const k = (e.r.ref || e.r.name || cls(e.r)); m.set(k, (m.get(k) || 0) + e.L); } return [...m].sort((a, b) => b[1] - a[1]).slice(0, 7).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(' · '); };
export const len = p => p.edges.reduce((a, e) => a + e.L, 0);
export const time = (p, c) => { let s = 0; for (let i = 0; i < p.edges.length; i++) s += c(p.edges[i], p.nodes[i]); return s; };
