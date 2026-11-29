// (п. 20.1) «Подзвонити» і «Сайт» з адресою http:// на картці місця. Оболонка до №11 пропускає лише https:// (Bridge.openUrl) —
// дотик мовчки нічого не робив. Тепер: оболонка вміє (№11+, або браузер) — відкриваємо; ні — показуємо номер чи адресу текстом
// і кнопку «Скопіювати» просто на картці.
import { log } from './core.js';
import * as P from './platform.js';
import { toast, esc } from './ui_base.js';
import { t } from './i18n.js';

/** Чи відкриє оболонка «tel:» і «http://». Оболонка №11 каже про себе в info(): nativeRev ≥ 11 (і share, files, alertVol). */
export function linksOk() {
  if (!P.isNative) return true;
  const i = P.appInfo() || {};
  return (+i.nativeRev || 0) >= 11 || i.tel === true || i.share === true;
}
const needsNew = u => /^(tel:|http:)/i.test(u);
/** Номер для очей: +380671234567 → +380 67 123 45 67. */
export function telText(u) {
  const d = String(u).replace(/^tel:/i, '').replace(/[^\d+]/g, '');
  const m = /^\+?380(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(d);
  return m ? `+380 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : d;
}
/** Відкрити посилання; не вийшло (стара оболонка чи посилання не пропущено) — рядок із текстом і «Скопіювати» під кнопкою. */
export function openLink(url, anchor) {
  const u = String(url || '').trim(); if (!u) return false;
  if (!(needsNew(u) && !linksOk())) {
    let r; try { r = P.openUrl(u); } catch (_) { r = false; }
    if (r !== false) return true;
  }
  copyRow(u, anchor);
  return false;
}
/** Скопіювати текст у буфер (у WebView — clipboard API; запасний шлях — виділення й «copy»). */
export async function copyText(s) {
  try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(s); return true; } } catch (_) {}
  try {
    const ta = document.createElement('textarea'); ta.value = s; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return !!ok;
  } catch (_) { return false; }
}
/** Рядок «номер / адреса текстом + Скопіювати» одразу під рядком кнопок, з якого торкнулись. Без anchor — повідомлення. */
export function copyRow(u, anchor) {
  const tel = /^tel:/i.test(u), shown = tel ? telText(u) : u;
  log('info', 'посилання текстом (оболонка не відкриє): ' + (tel ? 'tel' : u.slice(0, 60)));
  const host = anchor && anchor.closest && anchor.closest('.row, .btns, .vp-src');
  if (!host || !host.parentNode) { toast((tel ? t('lkTelOld') : t('lkWebOld')) + '\n' + shown, '', 15000, () => copyText(shown).then(ok => toast(ok ? t('lkCopied', shown) : t('lkCopyFail'), ok ? 'green' : 'yellow', 4000))); return; }
  const key = (tel ? 'tel:' : 'url:') + shown;
  let row = [...host.parentNode.querySelectorAll('.lk-copy')].find(x => x.dataset.k === key);
  if (!row) {
    row = document.createElement('div'); row.className = 'lk-copy'; row.dataset.k = key;
    row.innerHTML = `<div class="lk-t"><b${tel ? ' class="lk-tel"' : ''}>${esc(shown)}</b><small>${esc(t(tel ? 'lkTelOld' : 'lkWebOld'))}</small></div><button class="btn sm" type="button">${esc(t('lkCopy'))}</button>`;
    row.querySelector('button').addEventListener('click', e => {
      e.stopPropagation();
      copyText(shown).then(ok => toast(ok ? t('lkCopied', shown) : t('lkCopyFail'), ok ? 'green' : 'yellow', 4000));
    });
    row.addEventListener('click', e => e.stopPropagation());              // дотик до рядка не закриває картку
    host.parentNode.insertBefore(row, host.nextSibling);
  }
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
  return row;
}
