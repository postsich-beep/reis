// (1.1.40) Захист сторінки (CSP) — друга лінія захисту: навіть якщо десь пропущено екранування, чужий код на сторінці
// не запуститься й нікуди не відправить дані. Вмикається вимикачем «Лабораторія → Захист сторінки (CSP)» (S.csp) і діє
// після перезапуску. Цей файл — звичайний (не модуль) скрипт у <head>: він читає налаштування й вставляє meta-тег ДО того,
// як завантажаться решта стилів і скриптів. Окремим файлом, бо сама політика забороняє вбудовані скрипти.
// Перелік адрес перевіряє tools/check.mjs: кожна зовнішня адреса з коду має бути тут.
(function () {
  var POLICY = "default-src 'none'; script-src 'self'; worker-src 'self' blob:; child-src blob:; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob: https://server.arcgisonline.com; font-src 'self'; manifest-src 'self'; " +
    "connect-src 'self' https://valhalla1.openstreetmap.de https://photon.komoot.io https://tiles.openfreemap.org https://api.open-meteo.com " +
    "https://ntfy.sh https://overpass-api.de https://overpass.private.coffee https://overpass.kumi.systems https://raw.githubusercontent.com " +
    "https://cdn.jsdelivr.net https://server.arcgisonline.com https://api.anthropic.com https://api.alerts.in.ua https://t.me; " +
    "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; media-src 'none'";
  var st = { policy: POLICY, on: false, v: [] };
  window.__reisCsp = st;
  // що саме заборонила політика — у журнал «Діагностики» (main.js забирає звідси), щоб на телефоні було видно причину
  document.addEventListener('securitypolicyviolation', function (e) {
    if (st.v.length < 50) st.v.push({ d: e.effectiveDirective || e.violatedDirective || '', u: String(e.blockedURI || '').slice(0, 120), t: Date.now() });
    if (st.onv) try { st.onv(st.v[st.v.length - 1]); } catch (_) {}
  });
  try {
    var s = JSON.parse(localStorage.getItem('reis.settings') || '{}');
    if (!s || s.csp !== true) return;
    var m = document.createElement('meta');
    m.httpEquiv = 'Content-Security-Policy'; m.content = POLICY;
    var h = document.head || document.getElementsByTagName('head')[0];
    h.insertBefore(m, h.firstChild);
    st.on = true;
  } catch (_) {}
})();
