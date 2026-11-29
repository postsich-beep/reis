// «Ворота»: місця, де головні дороги (траса, магістральна вулиця) перетинають коло довкола фінішу (чи старту) з боку другого кінця
// рейсу. Копія чистої функції gateways() з web/js/gates.js (правила 29.11: бік ±90°, кут до центру ≤ 60°, «кут ходу» ≤ 75° у рейсі до
// 60 км, спершу дорога «звідти», клас — лише серед рівних) — щоб генератор ставив у routes.json ті самі ворота, що знайде застосунок.
// Змінили правила в web/js/gates.js — поправте й тут і перезберіть дані (node tools/gates-fixture/mkfx.mjs).
export const KY = 110540, kx = lat => Math.cos(lat * Math.PI / 180) * 111320;
export const dist = (a, b) => Math.hypot((b[1] - a[1]) * kx(a[0]), (b[0] - a[0]) * KY);
export const brg = (a, b) => (Math.atan2((b[1] - a[1]) * kx(a[0]), (b[0] - a[0]) * KY) * 180 / Math.PI + 360) % 360;
const adiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const RANK = { motorway: 5, trunk: 4, primary: 3, secondary: 2, tertiary: 1 };
const GATE = { SIDE: 90, TAN: 60, TURN: 75, LOCAL_M: 60000, SEP: 25, MAX_END: 2 };
// roads: [{ cls, c: [[lat, lon], …] }]; C — центр (фініш), O — другий кінець (старт); rho — радіус, м
export function gateways(roads, C, O, rho, { classes = ['motorway', 'trunk', 'primary'], side = GATE.SIDE, tan = GATE.TAN, turn = null, sep = GATE.SEP, max = GATE.MAX_END } = {}) {
  const toO = brg(C, O), found = [];
  if (turn == null) turn = dist(C, O) <= GATE.LOCAL_M ? GATE.TURN : 999;
  for (const r of roads) { if (!classes.includes(r.cls)) continue;
    for (let i = 1; i < r.c.length; i++) { const a = r.c[i - 1], b = r.c[i], da = dist(C, a), db = dist(C, b);
      if ((da < rho) === (db < rho)) continue;                                   // відрізок кола не перетинає
      const f = (rho - da) / (db - da), p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], bg = brg(C, p);
      if (adiff(bg, toO) > side) continue;                                        // з протилежного боку — це не дорога «звідти»
      const inward = da > db ? brg(a, b) : brg(b, a), tn = adiff(inward, brg(p, C)), prog = adiff(inward, brg(O, p));
      if (tn > tan || prog > turn) continue;                                      // об'їзна лише «зачіпає» коло; дорога веде вбік від рейсу
      found.push({ p, cls: r.cls, bg, off: adiff(bg, toO), inward, tan: tn, prog }); } }
  found.sort((x, y) => (Math.round(x.off / 5) - Math.round(y.off / 5)) || (RANK[y.cls] - RANK[x.cls]) || (x.off - y.off));
  const out = [];
  for (const g of found) { if (out.some(o => adiff(o.bg, g.bg) < sep)) continue; out.push(g); if (out.length >= max) break; }   // дві смуги однієї дороги — одні ворота
  return out;
}
