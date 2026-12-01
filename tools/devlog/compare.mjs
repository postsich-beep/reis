// Два телефони в одній машині («Допомога в розробці»): один без геоданих (веде без GPS), другий із GPS (еталон).
// Зводить журнали за часом: де насправді була фура і де її бачив телефон без GPS; найгірші хвилини — з тим, що в цей час
// робив замок на повороті. Один файл — розбір епізодів «GPS пропав → повернувся»: на скільки стрибнула позначка.
//   node tools/devlog/compare.mjs <без-GPS.json> [<з-GPS.json>]
// Журнали — особисті поїздки: у репозиторій не класти (тека devlogs/ у .gitignore).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const load = f => { let b = readFileSync(f); if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b); const j = JSON.parse(b.toString('utf8')); j.rows.sort((a, b) => a[1] - b[1]); return j; };
const files = process.argv.slice(2);
if (!files.length) { console.log('node tools/devlog/compare.mjs <без-GPS.json> [<з-GPS.json>]'); process.exit(1); }
const D2R = Math.PI / 180, hav = (a, b) => { const dLat = (b.lat - a.lat) * D2R, dLon = (b.lon - a.lon) * D2R, s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLon / 2) ** 2; return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(s))); };
const hm = ms => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(x => String(x).padStart(2, '0')).join(':'); };
const A = load(files[0]), B = files[1] ? load(files[1]) : null;
const P = J => J.rows.filter(r => r[0] === 'p').map(r => ({ t: r[1], ...r[2] }));
const pa = P(A);
console.log(`Телефон ${A.meta && A.meta.id} (${A.meta && A.meta.ver}): ${pa.length} с запису, без GPS — ${pa.filter(x => x.m === 'dr').length} с`);
// події телефона без GPS
const ev = A.rows.filter(r => r[0] === 'e' || r[0] === 'a');
// еталон: справжні точки GPS другого телефона
if (B) {
  const truth = B.rows.filter(r => r[0] === 'g' && r[2] && r[2].prov !== 'network' && (r[2].acc == null || r[2].acc <= 30)).map(r => ({ t: r[1], lat: r[2].lat, lon: r[2].lon }));
  console.log(`Еталон ${B.meta && B.meta.id}: ${truth.length} точок GPS`);
  const near = t => { let lo = 0, hi = truth.length - 1; if (hi < 0) return null; while (lo < hi) { const m = (lo + hi) >> 1; if (truth[m].t < t) lo = m + 1; else hi = m; }
    const b = truth[lo], a = truth[Math.max(0, lo - 1)]; if (Math.abs(b.t - t) > 5000 && Math.abs(a.t - t) > 5000) return null;
    if (a === b || b.t === a.t) return b; const f = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))); return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f }; };
  const errs = []; for (const x of pa) { if (x.m !== 'dr' || x.la == null) continue; const tr = near(x.t); if (tr) errs.push({ t: x.t, e: hav({ lat: x.la, lon: x.lo }, tr), g: x.g }); }
  const ab = errs.map(x => x.e).sort((a, b) => a - b), q = p => ab.length ? Math.round(ab[Math.min(ab.length - 1, Math.floor(p * ab.length))]) : 0;
  console.log(`\nПохибка без GPS (відстань до еталона): ${errs.length} с · медіана ${q(0.5)} м · 95% ${q(0.95)} м · макс ${q(1)} м`);
  // найгірші хвилини
  const byMin = new Map(); for (const x of errs) { const k = Math.floor(x.t / 60000); const m = byMin.get(k); if (!m || x.e > m.e) byMin.set(k, x); }
  const worst = [...byMin.values()].sort((a, b) => b.e - a.e).slice(0, 10).sort((a, b) => a.t - b.t);
  console.log('\nНайгірші хвилини:');
  for (const w of worst) console.log(`  ${hm(w.t)}  ${Math.round(w.e)} м` + (w.g ? `  · поворот ${w.g.ang}° — ${w.g.state}, повернули ${w.g.prog}°${w.g.ask ? ', «був?»' : ''}` : ''));
}
// епізоди «GPS пропав → повернувся»: стрибок позначки, коли GPS повернувся, — це й є похибка в кінці епізоду
console.log('\nЕпізоди без GPS:');
let st = null;
for (let i = 0; i < pa.length; i++) {
  const x = pa[i];
  if (x.m === 'dr' && !st) st = x;
  else if (x.m === 'gps' && st) { const prev = pa[i - 1], jump = prev && prev.la != null && x.la != null ? Math.round(hav({ lat: prev.la, lon: prev.lo }, { lat: x.la, lon: x.lo })) : null;
    console.log(`  ${hm(st.t)} → ${hm(x.t)} (${Math.round((x.t - st.t) / 60000)} хв): GPS повернувся — позначка стрибнула на ${jump ?? '?'} м`); st = null; }
}
if (st) console.log(`  ${hm(st.t)} → кінець запису: без GPS`);
// (1.1.51) позначки водія («жучок»): що телефон бачив у ту мить
const marks = A.rows.filter(r => r[0] === 'k');
if (marks.length) { console.log('\nПозначки водія:'); for (const r of marks) console.log(`  ${hm(r[1])}  ${(r[2] && r[2].why) || '—'}  режим ${r[2] && r[2].m}, rd ${r[2] && r[2].rd}`); }
console.log('\nПодії телефона без GPS (повороти, «був?», дотики):');
for (const r of ev) { const k = r[0] === 'a' ? 'дотик ' + (r[2] && r[2].k) : r[2]; if (/^(cpPass|cpAsk|gpsLost|gpsBack|rejoin)$|^дотик/.test(k)) console.log(`  ${hm(r[1])}  ${k}  ${JSON.stringify(r[0] === 'a' ? r[2] : r[3]).slice(0, 140)}`); }
