// Універсальна прошивка модуля «Рейс»: один образ для донгла в роз'єм OBD/FMS і модуля в прикурювач.
// Що підключено (модуль CAN, датчик руху, вольтметр), прошивка визначає сама; уся різниця плат — у board.h.
// Модуль ЛИШЕ СЛУХАЄ шину (рішення 26.11): у звичайних збірках немає жодного виклику передачі в шину — CI перевіряє, що
// в образі немає символа twai_node_transmit. Даних водія (картка тахографа) не читаємо.
// НЕ перевірено на залізі: лише збирається й проходить тести ядра (firmware/test). Порядок перевірки — firmware/BENCH.md.
#include <Arduino.h>
#include <WiFi.h>
#include <Preferences.h>
#include <esp_sleep.h>
#include "board.h"
#include "reis_core.h"
#include "reis_sim.h"
#include "hw.h"
#include "ble.h"
#include "ota.h"

#ifndef REIS_GIT
#define REIS_GIT 0
#endif

static const uint32_t RATES[] = { 250000, 500000 };            // J1939 — 250 кбіт/с; новіші фури (J1939-14) — 500
static rc_autobaud_t ab; static rc_filter_t flt; static rc_busstats_t bs; static rc_imu_acc_t imu; static rc_sleep_t slp;
static rc_info_t info; static Preferences prefs;
static uint16_t caps = 0; static uint8_t imuAddr = 0, imuWho = 0;
static bool demo = false, ackOn = false, wifiOff = false;
static int8_t wifiPref = -1;                                     // -1 — сам (лише коли шини немає), 0 — ні, 1 — так
static uint8_t seq[8];                                           // номер пакета — свій для кожного типу
static RTC_DATA_ATTR uint32_t rtcTimerWakes = 0;                 // скільки разів прокидались за таймером підряд
static uint32_t quietShort = 0;                                  // після пробудження за таймером — коротке вікно
static rc_truck_t simT;
#if REIS_ROLE_SIM
static uint32_t simRate = 250000; static bool simAck = false, simPause = false;
#endif

/* ---------- пакети CAN: пачка раз на 100 мс ---------- */
static uint8_t canBuf[RC_PKT_MAX]; static rc_pkt_t canPkt;
static void canFlush() {
  if (!canPkt.n) return;
  ble::notify(ble::CAN, canBuf, canPkt.len); canPkt.n = 0;
}
static void canQueue(const rc_frame_t *f) {
  if (!rc_filter_pass(&flt, f) || !ble::subscribed(ble::CAN)) return;
  const size_t cap = ble::payloadMax();
  if (!canPkt.n) rc_pkt_begin(&canPkt, canBuf, cap, RC_PKT_CAN, seq[RC_PKT_CAN]++, f->t_ms);
  if (!rc_pkt_can_add(&canPkt, f)) { canFlush(); rc_pkt_begin(&canPkt, canBuf, cap, RC_PKT_CAN, seq[RC_PKT_CAN]++, f->t_ms); rc_pkt_can_add(&canPkt, f); }
}
// режим «приклад з модуля» (закриваюча задача: зв'язок «телефон ↔ модуль» перевіряється з голою платою, без шини й без фури):
// кадри симулятора йдуть лише в телефон, у шину — нічого
#if REIS_ROLE_SIM
static void onSimFrame(const rc_frame_t *f, void *) { hw::canSend(f); }
#else
static void onDemoFrame(const rc_frame_t *f, void *) { rc_frame_t x = *f; canQueue(&x); }
#endif

/* ---------- команди з телефона ---------- */
static void sendOta() { uint8_t b[RC_OTA_LEN]; const size_t n = rc_ota_pack(b, sizeof b, seq[RC_PKT_OTA]++, millis(), &ota::state()); ble::notify(ble::OTA, b, n); }
static void setAck(bool on) {
#if REIS_ACK_ALLOWED && !REIS_ROLE_SIM
  if (on == ackOn || ab.st != RC_AB_LOCKED) return;
  ackOn = on; hw::canOpen(RATES[ab.idx], ackOn);
  Serial.printf("ACK: %s\n", ackOn ? "підтверджуємо кадри" : "лише слухаємо");
#else
  (void)on;                                                      // у цій збірці лише «слухати»
#endif
}
static void onCtrl(const uint8_t *v, size_t n) {
  rc_cmd_t c; if (!rc_ctrl_parse(v, n, &c)) return;
  switch (c.id) {
    case RC_CMD_FILTER: rc_filter_init(&flt, (rc_mode_t)c.arg); break;
    case RC_CMD_OTA_BEGIN: ota::begin(c.size); sendOta(); break;
    case RC_CMD_OTA_END: { const bool ok = ota::finish(); sendOta(); if (ok) { delay(300); ESP.restart(); } break; }
    case RC_CMD_OTA_ABORT: ota::abort(); sendOta(); break;
    case RC_CMD_RESTART: delay(100); ESP.restart(); break;
    case RC_CMD_DEMO: demo = c.arg; if (demo) rc_sim_default(&simT); break;
    case RC_CMD_WIFI: wifiPref = (int8_t)c.arg; prefs.putChar("wifi", wifiPref); break;
    case RC_CMD_ACK: setAck(c.arg); break;
  }
}

/* ---------- скан Wi-Fi (модуль у прикурювач): пачки «адреса точки + сигнал» раз на 10 с ---------- */
static uint8_t wifiScanId = 0;
static void wifiTick(uint32_t now) {
  static uint32_t tScan = 0;
  const bool busAlive = rc_ab_alive(&ab, now, 5000);
  const bool want = ble::subscribed(ble::WIFI) && (wifiPref == 1 || (wifiPref == -1 && !busAlive && now > 30000));
  if (!want) { if (!wifiOff) { WiFi.scanDelete(); WiFi.mode(WIFI_OFF); wifiOff = true; } return; }
  if (wifiOff) { WiFi.mode(WIFI_STA); WiFi.disconnect(); wifiOff = false; }
  if (now - tScan < 10000) return;
  const int n = WiFi.scanComplete();
  if (n >= 0) {
    uint8_t w[RC_PKT_MAX]; rc_pkt_t p; const size_t cap = ble::payloadMax(); const uint8_t id = wifiScanId++;
    rc_wifi_begin(&p, w, cap, seq[RC_PKT_WIFI]++, now, id);
    for (int i = 0; i < n; i++) {
      uint8_t bssid[6]; memcpy(bssid, WiFi.BSSID(i), 6);
      if (!rc_wifi_add(&p, bssid, (int8_t)WiFi.RSSI(i), (uint8_t)WiFi.channel(i))) { ble::notify(ble::WIFI, w, p.len); rc_wifi_begin(&p, w, cap, seq[RC_PKT_WIFI]++, now, id); rc_wifi_add(&p, bssid, (int8_t)WiFi.RSSI(i), (uint8_t)WiFi.channel(i)); }
    }
    rc_wifi_last(&p); ble::notify(ble::WIFI, w, p.len); WiFi.scanDelete(); tScan = now;
  }
  if (n != WIFI_SCAN_RUNNING) WiFi.scanNetworks(true, true, true, 120);   // пасивний скан, 120 мс на канал: менше заважає Bluetooth
}

/* ---------- консоль USB (115200): журнал першої поїздки й керування імітатором ---------- */
static void printTable() {
  Serial.printf("PGN    SA  кадрів  період,мс  (%d пар%s)\n", bs.n, bs.over ? ", не влізли ще" : "");
  for (int i = 0; i < bs.n; i++) { const rc_stat_row_t &r = bs.r[i];
    if (r.pgn & 0x80000000u) Serial.printf("11біт %03X  %7u  %6u\n", (unsigned)(r.pgn & 0x7FF), (unsigned)r.n, (unsigned)rc_bs_period(&r));
    else Serial.printf("%05X  %02X  %7u  %6u\n", (unsigned)r.pgn, r.sa, (unsigned)r.n, (unsigned)rc_bs_period(&r)); }
}
static void console() {
  while (Serial.available()) {
    const int ch = Serial.read();
    switch (ch) {
      case 'h': Serial.println("h — довідка, s — стан, t — таблиця PGN × адреса, r — нова таблиця, d — приклад з модуля увімк./вимк."
#if REIS_ROLE_SIM
                               "\nімітатор: 2 — 250 кбіт/с, 5 — 500 кбіт/с, a — чекати підтвердження (ACK) увімк./вимк., p — пауза"
#endif
                               ); break;
      case 't': printTable(); break;
      case 'r': rc_bs_init(&bs); Serial.println("таблицю очищено"); break;
      case 'd': demo = !demo; if (demo) rc_sim_default(&simT); Serial.printf("приклад з модуля: %s\n", demo ? "так" : "ні"); break;
#if REIS_ROLE_SIM
      case '2': simRate = 250000; hw::canOpen(simRate, simAck); Serial.println("імітатор: 250 кбіт/с"); break;
      case '5': simRate = 500000; hw::canOpen(simRate, simAck); Serial.println("імітатор: 500 кбіт/с"); break;
      case 'a': simAck = !simAck; hw::canOpen(simRate, simAck); Serial.printf("імітатор: %s\n", simAck ? "чекає підтвердження (як блок машини)" : "без підтвердження"); break;
      case 'p': simPause = !simPause; Serial.printf("імітатор: %s\n", simPause ? "пауза" : "передає"); break;
#endif
      default: break;
    }
  }
}

void setup() {
  Serial.begin(115200);
  prefs.begin("reis", false); wifiPref = prefs.getChar("wifi", -1);
  const uint32_t causes = esp_sleep_get_wakeup_causes();
  if (causes & (1UL << ESP_SLEEP_WAKEUP_TIMER)) { rtcTimerWakes++; quietShort = 15000; } else rtcTimerWakes = 0;
  // що підключено — визначаємо самі
  if (hw::imuDetect(&imuAddr, &imuWho)) caps |= RC_CAP_IMU;
  rc_power_t pw; rc_power_eval(hw::vbatMv(), &pw); if (pw.present) caps |= RC_CAP_VBAT;   // від машини через дільник; від USB тут ~0 В
  caps |= RC_CAP_WIFI;
  if (ota::keyPresent()) caps |= RC_CAP_OTA;
#if REIS_ACK_ALLOWED
  caps |= RC_CAP_TXWIRE;
#endif
  rc_filter_init(&flt, RC_MODE_REIS); rc_bs_init(&bs); rc_imu_init(&imu); rc_sim_default(&simT);
  rc_sleep_init(&slp, millis(), quietShort ? quietShort : RC_SLEEP_MS);
#if REIS_ROLE_SIM
  hw::canOpen(simRate, simAck);
#else
  rc_ab_init(&ab, RATES, 2, millis()); hw::canOpen(RATES[0], false);   // пошук швидкості — завжди «лише слухати»
#endif
  // назва «Reis-XXXXXX» — з адреси чипа, однакова після кожного перезапуску
  char name[16]; snprintf(name, sizeof name, "Reis-%06X", (unsigned)((ESP.getEfuseMac() >> 24) & 0xFFFFFF));
  memset(&info, 0, sizeof info); info.proto = REIS_PROTO; info.hw = REIS_HW_ID; info.fw[0] = REIS_FW_MAJOR; info.fw[1] = REIS_FW_MINOR; info.fw[2] = REIS_FW_PATCH;
  info.git = REIS_GIT; info.caps_built = RC_CAP_CAN | RC_CAP_IMU | RC_CAP_VBAT | RC_CAP_WIFI | (ota::keyPresent() ? RC_CAP_OTA : 0); info.imu_who = imuWho;
  info.role = REIS_ROLE_SIM ? 1 : 0; info.ack_allowed = REIS_ACK_ALLOWED; strncpy(info.name, name, sizeof info.name - 1);
  { uint8_t b[RC_INFO_LEN]; const size_t n = rc_info_pack(b, sizeof b, millis(), &info); ble::setValue(ble::INFO, b, n); }
  const bool bleOk = ble::begin(name);
  WiFi.mode(WIFI_OFF); wifiOff = true;
  Serial.printf("Рейс-модуль %s (%s%s), протокол %d, %s; датчик руху: %s (0x%02X, WHO_AM_I %02X); вольтметр: %s; Bluetooth: %s; старт: %s\n",
                REIS_FW_VERSION, REIS_HW_NAME, REIS_ROLE_SIM ? ", ІМІТАТОР ШИНИ" : "", REIS_PROTO, name, (caps & RC_CAP_IMU) ? (rc_imu_name(imuWho) ? rc_imu_name(imuWho) : "невідомий клон") : "немає",
                imuAddr, imuWho, (caps & RC_CAP_VBAT) ? "є" : "немає (живлення від USB)", bleOk ? "так" : "ПОМИЛКА", hw::resetReason());
}

void loop() {
  const uint32_t now = millis();
  static uint32_t tFlush = 0, tAb = 0, tStat = 0, tImu = 0, tSim = 0, ackErr0 = 0; static uint32_t imuUs = micros();
  static bool wasConn = false;
  rc_frame_t f;
  while (hw::canPop(&f)) { rc_bs_add(&bs, &f); if (!demo) canQueue(&f); }
#if REIS_ROLE_SIM
  (void)tAb; (void)ackErr0;
  if (now != tSim) { if (!simPause) { rc_sim_drive(&simT, tSim, now - tSim); rc_sim_step(&simT, tSim, now - tSim, RC_SIM_NOISE, onSimFrame, nullptr); } tSim = now; }
#else
  if (demo && now != tSim) { rc_sim_drive(&simT, tSim, now - tSim); rc_sim_step(&simT, tSim, now - tSim, RC_SIM_NOISE, onDemoFrame, nullptr); }
  tSim = now;
  if (now - tAb >= 100) {
    tAb = now; const hw::CanCounters c = hw::canCounters();
    if (!ackOn && rc_ab_tick(&ab, now, c.rx, c.errors)) hw::canOpen(RATES[ab.idx], false);
    if (ab.st == RC_AB_LOCKED) caps |= RC_CAP_CAN;
    // режим «підтверджувати»: перша ж помилка (пасивний стан чи помилки сиплються) — назад на «лише слухати»
    if (ackOn && (hw::canErrState() >= 2 || c.errors - ackErr0 > 10)) setAck(false);
    ackErr0 = c.errors;
  }
#endif
  if (now - tFlush >= 100) { canFlush(); tFlush = now; }
  if (caps & RC_CAP_IMU) {                                       // датчик: 200 вимірювань/с → секундна зведена
    const uint32_t us = micros();
    if (us - imuUs >= 5000) { rc_imu_sample_t s; if (hw::imuRead(&s)) rc_imu_add(&imu, &s, (float)(us - imuUs) * 1e-6f); imuUs = us; }
  }
  { ble::Msg m; while (ble::pop(&m)) { if (m.chr == ble::CTRL) onCtrl(m.d, m.len); else if (m.chr == ble::OTA) { const bool ok = ota::chunk(m.d, m.len); if (!ok || (ota::state().got & 0xFFF) < (uint32_t)(m.len - 4)) sendOta(); } } }
  const bool conn = ble::connected();
  if (wasConn && !conn) { ota::abort(); demo = false; }          // телефон пішов — приклад вимикаємо, недоотримане оновлення скасовуємо
  wasConn = conn;
  if (now - tImu >= 1000 && (caps & RC_CAP_IMU)) { tImu = now; uint8_t b[RC_IMU_LEN]; const size_t n = rc_imu_pack(b, sizeof b, seq[RC_PKT_IMU]++, now, &imu); ble::notify(ble::IMU, b, n); }
  if (now - tStat >= 1000) {
    tStat = now; const uint16_t mv = hw::vbatMv(); rc_power_t pw; rc_power_eval(mv, &pw);
    if (pw.present) caps |= RC_CAP_VBAT;
    const hw::CanCounters c = hw::canCounters();
    const long sl = rc_sleep_tick(&slp, now, rc_ab_alive(&ab, now, 5000), pw.charging, conn, pw.present);
    rc_stat_t s = {}; s.caps = caps; s.can_state = (uint8_t)ab.st; s.bitrate_k = (uint16_t)(RATES[ab.idx] / 1000); s.vbat_mv = mv;
#if REIS_ROLE_SIM
    s.can_state = RC_AB_LOCKED; s.bitrate_k = (uint16_t)(simRate / 1000);
#endif
    s.rx = c.rx; s.passed = flt.passed; s.bus_err = c.errors; s.rx_missed = c.missed;
    s.flags = (demo ? RC_FL_DEMO : 0) | (ackOn ? RC_FL_ACK : 0) | (!pw.present ? RC_FL_USB : 0) | (pw.charging ? RC_FL_CHARGING : 0) | (REIS_ROLE_SIM ? RC_FL_SIM : 0) |
              (ota::state().state == RC_OTA_RECV ? RC_FL_OTA : 0) | (!wifiOff ? RC_FL_WIFI : 0) | (pw.sys24 ? RC_FL_SYS24 : 0);
    s.reset = hw::resetCode(); s.heap_kb = (uint16_t)(ESP.getFreeHeap() / 1024); s.ble_drop = (uint16_t)ble::drops(); s.sleep_s = sl < 0 ? 0xFFFF : (uint16_t)(sl > 65534 ? 65534 : sl);
    s.filter_mode = (uint8_t)flt.mode;
    uint8_t b[RC_STAT_LEN]; const size_t n = rc_stat_pack(b, sizeof b, seq[RC_PKT_STAT]++, now, &s); ble::setValue(ble::STAT, b, n); ble::notify(ble::STAT, b, n);
    Serial.printf("шина %d %uk кадрів %u передано %u помилок %u (форма %u, вставка %u, ACK %u) втрачено %u; %.2f В%s; телефон %s; до сну %ld с\n",
                  (int)s.can_state, (unsigned)s.bitrate_k, (unsigned)c.rx, (unsigned)flt.passed, (unsigned)c.errors, (unsigned)c.form, (unsigned)c.stuff, (unsigned)c.ack, (unsigned)c.missed,
                  mv / 1000.0f, pw.charging ? " (заряджає)" : "", conn ? "є" : "немає", sl);
    ota::confirmIfHealthy(now, true);
#if !REIS_ROLE_SIM
    if (sl == 0) hw::sleepNow(rtcTimerWakes < 12 ? 300 : 1800);  // будить шина; таймер — щоб побачити зарядку (5 хв, потім раз на 30 хв)
#endif
  }
  wifiTick(now);
  console();
  delay(1);
}
