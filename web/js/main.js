// Запуск застосунку.
import { bus, log, S, VERSION } from './core.js';
import * as favs from './favs.js';
import * as core from './core.js';
import * as P from './platform.js';
import * as nav from './nav.js';
import * as guide from './guide.js';
import * as poi from './poi.js';
import * as feed from './feed.js';
import * as track from './track.js';
import * as sim from './sim.js';
import * as weather from './weather.js';
import * as roads from './roads.js';
import * as hzwarn from './hzwarn.js';
import * as rough from './rough.js';
import * as showers from './showers.js';
import * as offline from './offline.js';
import * as addr from './addr.js';
import * as lmk from './lmk.js';
import * as stopsdb from './stopsdb.js';
import * as mapM from './map.js';
import * as route from './route.js';
import * as vplaces from './vplaces.js';
import * as reports from './reports.js';
import * as limits from './limits.js';
import { initUI, ptsState, routeTo, gmapsDirUrl } from './ui.js';
import { initLab } from './ui_lab.js';
import * as lab from './lab.js';
import { resumeTrip } from './ui.js';
import * as sfx from './sfx.js';
import * as sensors from './sensors.js';
import * as calib from './calib.js';
import * as uiCalib from './ui_calib.js';
import * as journey from './journey.js';
import * as pipWin from './pip.js';
import * as uiJourney from './ui_journey.js';
import { initOfferUi } from './ui_offer.js';
import { initSearch } from './ui_search.js';
import { initObdUi } from './ui_obd.js';
import { initOnboard } from './ui_onboard.js';
import * as obd from './obd.js';
import * as safe from './safe.js';
import * as backup from './backup.js';
import * as sec from './sec.js';
import { initSecUi } from './ui_sec.js';
import * as review from './review.js';
import { devlogInit } from './devlog.js';
import { locInit } from './locate.js';                // (1.1.53) протокол «Де я?»
import { init as hereInit } from './here.js';         // (1.1.55) табличка «де їдемо»: населений пункт або номер дороги
import { agInit } from './agent.js';                  // (1.1.54) «Штурман»

async function boot() {
  log('info', `Рейс ${VERSION.name}, web ${VERSION.web}, ${P.isNative ? 'застосунок' : 'браузер'}`);
  sensors.gyroAxes(!!S.gyroAlt);            // (1.1.23) порядок осей гіроскопа, якщо калібрування побачило, що на цьому телефоні він інший
  if (S.lang !== 'uk') S.lang = 'uk';        // (1.1.22) мова одна — українська; розділ «Мова» з налаштувань прибрано, колишній вибір «русский» скидаємо
  document.documentElement.lang = S.lang;
  offline.init(); addr.init(); lmk.init();
  await offline.whenChecked(1500);        // файл офлайн-карти перевірено — карта одразу стартує з правильним джерелом
  try { mapM.initMap(); } catch (e) { log('err', 'карта не запустилась: ' + (e && e.message)); }
  bus.on('offlineReady', () => { if (mapM.map) mapM.applyMapSource(); });
  bus.on('offlineBad', () => { if (mapM.map) mapM.applyMapSource(); });
  nav.start(); guide.init(); poi.init(); track.init(); journey.init(); weather.init(); roads.init(); hzwarn.init(); rough.init();
  initUI(); initLab(); lab.initLabApp(); uiJourney.initJourneyUi(); initOfferUi(); initSearch(); initObdUi(); pipWin.init(); initSecUi();
  await route.loadTrips();
  await feed.init();
  stopsdb.load(); vplaces.init(); reports.init(); limits.init(); safe.init(); devlogInit(); agInit(); locInit(); hereInit();   // (1.1.48) «Допомога в розробці»
  P.nativeReady(); P.startLocation(); P.keepAwake(S.keepAwake !== false);
  resumeTrip().catch(() => false).then(() => journey.afterResume());   // (1.1.25) рейс не відновлено — недописаний пройдений шлях завершуємо й питаємо, чи зберегти
  initOnboard();                          // (п. 17) перший запуск — екран «навіщо місце»; немає доступу — плашка «Дозволити»
  const b = document.getElementById('boot');
  setTimeout(() => b.classList.add('gone'), 500); setTimeout(() => b.remove(), 1200);
  if ('serviceWorker' in navigator && !P.isNative && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
window.__app = { bus, S, P, core, favs, obd, roads, hzwarn, rough, showers, nav, guide, poi, feed, track, sim, map: mapM, route, weather, offline, addr, lmk, stopsdb, vplaces, reports, limits, sfx, sensors, calib, uiCalib, journey, uiJourney, pipWin, lab, safe, backup, sec, review, ui: { ptsState, gmapsDirUrl, routeTo } };   // для діагностики й автотестів
boot().catch(e => log('err', 'запуск: ' + (e && e.stack || e)));
