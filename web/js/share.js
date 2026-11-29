// (оболонка №11) «Поділитись» → «Рейс». Диспетчер прислав у Viber чи Telegram адресу або посилання Google Maps — водій тисне
// «Поділитись» → «Рейс», і тут: є координати (оболонка дістала їх із посилання, або вони є в тексті) — одразу точка на карті з
// карткою («Їхати сюди» / «Заїхати по дорозі»); координат немає — пошук, у полі вже набрано адресу з повідомлення.
// Подія від оболонки: __reis('share', { text, url, lat, lon, how, src, raw, full }).
import { bus, log } from './core.js';
import { $, toast } from './ui_base.js';
import { t } from './i18n.js';
import { openSearch, showCard } from './ui_search.js';

const ok = (la, lo) => Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && !(la === 0 && lo === 0);
// «50.45012, 30.52345» і 50°27'00.4"N 30°31'24.4"E (так Google Maps пересилає «скинуту шпильку»)
const PLAIN = /(?<![\d.])(-?\d{1,2}\.\d{3,})\s*[,;]\s*\+?(-?\d{1,3}\.\d{3,})(?![\d.])/;
const DMS = /(\d{1,2})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|'')?\s*([NSns])[\s,;+]{0,4}(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|”|'')?\s*([EWew])/;
const URLS = /(?:https?:\/\/|geo:)[^\s<>"']+/gi;
const dec = s => { try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch (_) { return String(s); } };

/** Координати в рядку або null. */
export function pointIn(s) {
  s = String(s || '');
  let m = PLAIN.exec(s);
  if (m) { const la = +m[1], lo = +m[2]; if (ok(la, lo)) return { lat: la, lon: lo }; }
  m = DMS.exec(s);
  if (m) {
    const n = x => +String(x).replace(',', '.');
    let la = n(m[1]) + n(m[2]) / 60 + n(m[3]) / 3600, lo = n(m[5]) + n(m[6]) / 60 + n(m[7]) / 3600;
    if (/s/i.test(m[4])) la = -la; if (/w/i.test(m[8])) lo = -lo;
    if (ok(la, lo)) return { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 };
  }
  return null;
}

/** Що показати: { lat, lon, label, sub } — точку; { q } — пошук; null — нічого корисного. */
export function plan(d) {
  if (!d || typeof d !== 'object') return null;
  const text = String(d.text || '').slice(0, 500), url = String(d.url || '');
  let p = d.lat != null && d.lon != null && ok(+d.lat, +d.lon) ? { lat: +d.lat, lon: +d.lon } : null;
  if (!p) p = pointIn(text) || pointIn(dec(url)) || pointIn(dec(d.full || ''));
  // рядки тексту без посилань і самих координат: перший — назва місця (Google Maps: «Назва\nадреса\nпосилання»), другий — адреса
  const G = re => new RegExp(re.source, 'gi');
  const lines = text.split('\n').map(x => x.replace(URLS, ' ').replace(G(PLAIN), ' ').replace(G(DMS), ' ').replace(/\s+/g, ' ')
    .replace(/^[\s,;:·—–-]+|[\s,;:·—–-]+$/g, '').trim()).filter(x => x.length > 1);
  if (p) {
    const label = (lines[0] || t('shareLabel')).slice(0, 80);
    const sub = lines.length > 1 ? lines[1].slice(0, 120) : `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    return { lat: p.lat, lon: p.lon, label, sub };
  }
  // без координат — у пошук: адреса з повідомлення (назва й адреса двома рядками — беремо обидва)
  const q = lines.slice(0, 2).join(', ').slice(0, 120);
  return q ? { q } : null;
}

function fillSearch(q) {
  openSearch();
  const inp = $('srIn'); if (!inp) return;
  inp.value = q;
  inp.dispatchEvent(new Event('input', { bubbles: true }));       // пошук сам почне шукати, як після набору
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));   // одразу, без паузи набору
}

export function handle(d) {
  const p = plan(d);
  log('info', 'поділились: ' + (p ? (p.q != null ? 'текст у пошук' : 'точка ' + p.lat.toFixed(4) + ', ' + p.lon.toFixed(4)) : 'нічого корисного') + (d && d.src ? ' (' + d.src + ')' : ''));
  if (!p) { toast(t('shareNone'), 'yellow', 6000); return; }
  if (p.q != null) { fillSearch(p.q); return; }
  showCard({ lat: p.lat, lon: p.lon, label: p.label, sub: p.sub });
}

let booted = false;
export function init() {
  // подія могла прийти ще під час запуску (застосунок відкрили саме «Поділитись») — даємо інтерфейсу встати й відновити рейс
  bus.on('native:share', d => { if (booted) handle(d); else setTimeout(() => handle(d), 900); });
  setTimeout(() => { booted = true; }, 1500);
}
