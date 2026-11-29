// Тихі звуки інтерфейсу (WebAudio, без файлів). Зараз один: ледь чутний «дзинь» на пройденому контрольному повороті —
// спокійний, двома м'якими нотами, набагато тихіший за голос; водій чує, що поворот відпрацьовано, не дивлячись на екран.
import { S } from './core.js';
let ctx = null;
function ac() {
  if (ctx) return ctx;
  const C = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext); if (!C) return null;
  try { ctx = new C(); } catch (_) { ctx = null; }
  return ctx;
}
// WebView може тримати звук «приспаним» до першого дотику — будимо його на першому ж торканні екрана
export function initSfx() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  const wake = () => { const c = ac(); if (c && c.state === 'suspended') c.resume().catch(() => {}); };
  window.addEventListener('pointerdown', wake, { passive: true });
}
function note(c, f, t0, dur, gain) {
  const o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.value = f;
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
export const sfxLog = [];                       // для перевірок: що й коли зіграло
export function chime(kind = 'pass') {
  sfxLog.push({ kind, t: Date.now() }); if (sfxLog.length > 30) sfxLog.shift();
  if (S.cpSound === false) return false;
  const c = ac(); if (!c) return false;
  try {
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime + 0.01, v = 0.05;                   // дуже тихо: голос підказок не перебиває
    if (kind === 'pass') { note(c, 660, t0, 0.22, v); note(c, 880, t0 + 0.12, 0.32, v); }
    else note(c, 520, t0, 0.25, v);
    return true;
  } catch (_) { return false; }
}
// Калібрування телефона: сигнал «крок зараховано» мусить бути добре чутний — телефон у цю мить повернуто ребром і екрана
// не видно. Тому гучніший за «дзинь» і не залежить від налаштування звуку поворотів (калібрування водій запускає сам).
export function calTone(kind = 'ok') {
  sfxLog.push({ kind: 'cal-' + kind, t: Date.now() }); if (sfxLog.length > 30) sfxLog.shift();
  const c = ac(); if (!c) return false;
  try {
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime + 0.01, v = 0.32;
    if (kind === 'ok') { note(c, 784, t0, 0.2, v); note(c, 1047, t0 + 0.14, 0.34, v); }
    else if (kind === 'done') { note(c, 784, t0, 0.18, v); note(c, 988, t0 + 0.13, 0.18, v); note(c, 1319, t0 + 0.26, 0.5, v); }
    else { note(c, 440, t0, 0.22, v); note(c, 349, t0 + 0.2, 0.4, v); }
    return true;
  } catch (_) { return false; }
}
// (п. 56) Низький проїзд попереду (hzwarn.js): сигнал, який чути й тоді, коли звук програми вимкнено — кнопка «звук» вимикає голос
// підказок, а не це. Гучність — найбільша, яку дає сама веб-частина (повна шкала WebAudio; для порівняння «дзинь» повороту — 0,05,
// сигнал калібрування — 0,32). Кожна наступна ступінь гучніша й різкіша: 5 км — два м'які тони, 1 км — три різкі, 100 м — сирена.
// Гучність самого телефона (якщо водій її прикрутив) піднімає лише оболонка — ReisNative.alertVolume (№11).
export const HZ_GAIN = [0, 0.55, 0.85, 1];
function beep(c, type, f, t0, dur, gain) {
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.value = f;
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.012); g.gain.setValueAtTime(gain, t0 + Math.max(0.02, dur - 0.03)); g.gain.linearRampToValueAtTime(0, t0 + dur);
  o.connect(g); g.connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
export function hzTone(stage = 1, tight = false) {
  const v = HZ_GAIN[stage] || HZ_GAIN[1];
  sfxLog.push({ kind: 'hz' + stage + (tight ? 'y' : ''), gain: v, t: Date.now() }); if (sfxLog.length > 30) sfxLog.shift();
  const c = ac(); if (!c) return false;
  try {
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime + 0.01;
    if (stage === 1) { beep(c, 'triangle', 880, t0, 0.2, v); beep(c, 'triangle', 660, t0 + 0.24, 0.32, v); }
    else if (stage === 2) for (let i = 0; i < 3; i++) beep(c, 'square', 988, t0 + i * 0.24, 0.16, v);
    else for (let i = 0; i < 4; i++) beep(c, 'square', i % 2 ? 698 : 1047, t0 + i * 0.21, 0.19, v);
    return true;
  } catch (_) { return false; }
}
