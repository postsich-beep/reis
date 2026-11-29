#!/usr/bin/env node
// Швидка перевірка перед випуском (≈ секунда, без браузера):  node tools/check.mjs
//   1. Номер версії в web/version.json і в web/js/core.js (VERSION) однаковий.
//   2. Кожен ключ надпису t('…') з коду є в web/js/i18n.js.
//   3. Кожна зовнішня адреса з коду є в політиці захисту сторінки (web/js/csp.js); посилання «назовні» — окремий список.
//   4. У репозиторії немає схожого на секрети: закритих ключів PEM, ключів Claude (sk-ant-…), токенів GitHub (ghp_…) тощо.
//      Відомий старий ключ android/keystore/reis.jks і пароль до нього — лише попередження (оболонка №11 переходить на новий).
//   5. Слова й координати особистого рейсу власника — ПОМИЛКА (з 29.11, п. 50: їх прибрано з коду, перевірок і документів;
//      у тестах і прикладах — нейтральні точки). Координата рахується лише парою «широта, довгота» поруч (два різні збіги в межах
//      40 знаків): одне випадкове число на дорозі за кілометри від адреси — не адреса. Імена власника й водія — попередження
//      (у коді, перевірках і документах — ролі «власник», «водій»). Самих слів тут немає — лише їхні відбитки SHA-256, щоб цей файл
//      сам не носив особистого. Додаткові слова (помилка) — файл зі шляхом у REIS_PRIVATE_WORDS.
// Код виходу 1 — є помилки; попередження вихід не псують.
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const rd = p => readFileSync(join(ROOT, p), 'utf8');
const errs = [], warns = [], info = [];
const err = m => errs.push(m), warn = m => warns.push(m);
const JS = readdirSync(join(ROOT, 'web/js')).filter(f => f.endsWith('.js')).map(f => 'web/js/' + f);

/* ---------- 1. версія ---------- */
try {
  const v = JSON.parse(rd('web/version.json')), m = rd('web/js/core.js').match(/export const VERSION = \{ web: (\d+), name: '([^']+)' \}/);
  if (!m) err('core.js: не знайдено рядка «export const VERSION = { web: …, name: … }»');
  else if (+m[1] !== v.web || m[2] !== v.name) err(`версія різна: web/version.json — ${v.name} / web ${v.web}, core.js — ${m[2]} / web ${m[1]}`);
  else info.push(`версія ${v.name} · web ${v.web}`);
} catch (e) { err('версія: ' + e.message); }

/* ---------- 2. ключі надписів ---------- */
try {
  const s = rd('web/js/i18n.js'), a = s.indexOf('const D = {'), b = s.indexOf('\n};', a);
  const D = new Function('return ' + s.slice(a + 'const D = '.length, b + 2))();
  const used = new Map();
  for (const f of JS) {
    const txt = rd(f);
    for (const m of txt.matchAll(/(?<![\w.$])t\(\s*'([A-Za-z_]\w*)'\s*[,)]/g)) if (!used.has(m[1])) used.set(m[1], f);
  }
  const miss = [...used].filter(([k]) => !D[k]);
  for (const [k, f] of miss) err(`немає надпису «${k}» в i18n.js (${f})`);
  const bad = Object.entries(D).filter(([, v]) => !Array.isArray(v) || typeof v[0] !== 'string' || !v[0]);
  for (const [k] of bad) err(`i18n.js: «${k}» без українського тексту`);
  info.push(`надписів у коді ${used.size}, в i18n.js ${Object.keys(D).length}`);
} catch (e) { err('надписи: ' + e.message); }

/* ---------- 3. адреси ↔ CSP ---------- */
// Адреси, які лише відкриваються назовні (браузер, Google Maps), а не завантажуються сторінкою, — CSP їх не стосується.
const LINK_ONLY = new Set(['www.google.com', 'google.com', 'www.openstreetmap.org', 'openstreetmap.org', 'github.com']);
try {
  const csp = rd('web/js/csp.js'), pol = new Set([...csp.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map(m => m[1]));
  if (!/default-src 'none'/.test(csp) || !/script-src 'self'[;"]/.test(csp.replace(/\s+/g, ' '))) err("csp.js: політика має починатися з default-src 'none' і script-src 'self'");
  const hosts = new Map();
  for (const f of [...JS.filter(f => !f.endsWith('/csp.js')), 'web/index.html', 'web/sw.js', 'web/manifest.webmanifest']) {
    if (!existsSync(join(ROOT, f))) continue;
    for (const m of rd(f).matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
      const h = m[1].toLowerCase(); if (/^(www\.w3\.org|www\.topografix\.com|example\.com|127\.0\.0\.1|localhost)$/.test(h)) continue;      // простори імен XML (SVG, GPX), не запити
      if (/^(http|ws):/i.test(m[0])) { err(`${f}: адреса без шифрування ${m[0]}`); continue; }
      if (!hosts.has(h)) hosts.set(h, f);
    }
  }
  for (const [h, f] of hosts) if (!pol.has(h) && !LINK_ONLY.has(h)) err(`адреса ${h} (${f}) не входить у CSP (web/js/csp.js) — сторінка з увімкненим захистом її не завантажить`);
  info.push(`зовнішніх адрес у коді ${hosts.size}, у CSP ${pol.size}`);
} catch (e) { err('CSP: ' + e.message); }

/* ---------- 4. секрети в репозиторії ---------- */
const KNOWN = new Set(['android/keystore/reis.jks']);
let files = [];
try { files = execSync('git ls-files -z', { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean); }
catch (_) { warn('git недоступний — секрети й слова не перевірено'); }
const SECRET_RX = [
  [/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/, 'закритий ключ PEM'],
  [/sk-ant-(?!test-)[A-Za-z0-9_-]{20,}/, 'ключ Claude (sk-ant-…; підробні для перевірок — sk-ant-test-…)'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/, 'токен GitHub'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/, 'токен GitHub (fine-grained)'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'ключ AWS'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'ключ Google API'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'токен Slack'],
  [/\b\d{8,10}:AA[0-9A-Za-z_-]{33}\b/, 'токен бота Telegram'],
  [/[?&](?:token|api_key|apikey|access_token)=[A-Za-z0-9_-]{24,}/, 'токен в адресі']
];
const KEYFILE = /\.(jks|keystore|p12|pfx|pem|key)$/i;
const textOf = f => { const p = join(ROOT, f); let st; try { st = statSync(p); } catch (_) { return null; } if (!st.isFile() || st.size > 8e6) return null; const b = readFileSync(p); if (b.subarray(0, 8000).includes(0)) return null; return b.toString('utf8'); };
let scanned = 0;
for (const f of files) {
  // відкритий ключ (лише «BEGIN PUBLIC KEY», без закритого) — можна: ним телефон і модуль перевіряють підпис
  if (/\.pem$/i.test(f)) { const t = textOf(f) || ''; if (/-----BEGIN PUBLIC KEY-----/.test(t) && !/PRIVATE KEY/.test(t)) continue; }
  if (KEYFILE.test(f)) { (KNOWN.has(f) ? warn : err)(`${f}: файл ключа в репозиторії${KNOWN.has(f) ? ' (відомий старий, вважати розкритим)' : ''}`); continue; }
  const s = textOf(f); if (s == null) continue; scanned++;
  for (const [rx, what] of SECRET_RX) { const m = s.match(rx); if (m) err(`${f}: схоже на секрет — ${what}`); }
  if (/(?:store|key)Password\s*=\s*"[^"$\\]{4,}"/.test(s)) (f === 'android/app/build.gradle.kts' ? warn : err)(`${f}: пароль ключа підпису записано в коді${f === 'android/app/build.gradle.kts' ? ' (відомий старий)' : ''}`);
}

/* ---------- 5. слова особистого рейсу (помилка) й імена (попередження) ---------- */
const H = s => createHash('sha256').update(s).digest('hex').slice(0, 16);
const PRIV = new Set(['5315803085815434', '20ee53c05b1dd0bd', 'e9725308c658b9fa', 'c7fa7df3498ed5ab', 'b7e7fb80bf61bd7c', '616df45f2dac0936', '4cc25ca766c7b740', '509fdd7db8681bf6',
  '5e0c3ce84a77991d', '8c0debb5479478cb', '497b0f9ed41f0fcf', 'f27af04c704bacdc', '255a8821e3573c1b', '863401c12b5bf97a', 'c6c5ce87ec658fc7', '2d1a03cd1a9ea02e', '2a81e171632181b9']);
const NAMES = new Set(['102e5617f97aae90', '5ab1657684e43e15', '19c7b7a0b0063181', '3ebde12a6d38de23', 'ad70094c5cb0a4cc', '2aec0d3b8be529c5', 'e84d74ed9ee7608d', '756db1afea41ab6f',
  '702aa655da6313f8', '95ff50dc1e6f253d', '2f5a4848dae943e7', 'e2eeff7865699d17', '055eed79cae9fb46', 'ac6ff6c496743f86', 'f3e7eb1a084b9c44', '9b3c677c5b39217f', '67b8e5fd81e7706e',
  'eb4d4c7d460462a0', '746c759f70baa893']);
const LENS = new Set([4, 5, 6, 7, 8, 9, 10]);
if (process.env.REIS_PRIVATE_WORDS && existsSync(process.env.REIS_PRIVATE_WORDS)) for (const w of readFileSync(process.env.REIS_PRIVATE_WORDS, 'utf8').split(/\r?\n/)) { const x = w.trim().toLowerCase(); if (x) { PRIV.add(H(x)); LENS.add(x.length); } }
const SKIP_PRIV = /^web\/data\/(places|stops|hazards)\.json$|^web\/vendor\/|^tests\/fixtures\/addr\//;     // звичайні дані OpenStreetMap
const COORD = /^\d{2}\.\d{4}$/;
for (const f of files) {
  if (SKIP_PRIV.test(f) || KEYFILE.test(f)) continue;
  const s = textOf(f); if (s == null) continue;
  let n = 0, nm = 0; const co = [];
  for (const m of s.toLowerCase().matchAll(/\d{2}\.\d{4}|[\p{L}]+/gu)) { const w = m[0]; if (!LENS.has(w.length)) continue; const h = H(w);
    if (PRIV.has(h)) { if (COORD.test(w)) co.push([m.index, h]); else n++; } else if (NAMES.has(h)) nm++; }
  n += co.filter(([i, h]) => co.some(([j, g]) => g !== h && Math.abs(j - i) <= 40)).length;   // координати — лише парою
  if (n) err(`${f}: слова чи координати особистого рейсу — ${n} раз(и) (п. 50: у коді, перевірках і документах — нейтральні точки й назви)`);
  if (nm) warn(`${f}: імена власника чи водія — ${nm} раз(и) (пишіть ролями: «власник», «водій»)`);
}

/* ---------- SECURITY.md ---------- */
if (!existsSync(join(ROOT, 'SECURITY.md'))) err('немає SECURITY.md у корені (як повідомити про вразливість)');

/* ---------- підсумок ---------- */
info.push(`файлів перевірено на секрети ${scanned}`);
for (const m of info) console.log('· ' + m);
for (const m of warns) console.log('УВАГА  ' + m);
for (const m of errs) console.log('ПОМИЛКА ' + m);
console.log(errs.length ? `\ncheck: ${errs.length} помилок, ${warns.length} попереджень` : `\ncheck: OK (${warns.length} попереджень)`);
process.exit(errs.length ? 1 : 0);
