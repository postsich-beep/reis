/* Тести ядра прошивки на комп'ютері (звичайний gcc, без заліза й без PlatformIO): make -C firmware/test
   З ключем --dump ФАЙЛ ще й записує 60 с «поїздки» з симулятора у вигляді пакетів Bluetooth (рядок: «характеристика hex») —
   їх читає наскрізний тест tests/fw-roundtrip.mjs і розбирає тим самим кодом, що й застосунок (web/js/obd.js). */
#include "reis_core.h"
#include "reis_sim.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
static int fails = 0, checks = 0;
#define OK(c, ...) do { checks++; if (!(c)) { fails++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)
static uint32_t g32(const uint8_t *b) { return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24); }
static uint16_t g16(const uint8_t *b) { return (uint16_t)(b[0] | (b[1] << 8)); }

/* «модуль»: кадри з шини → фільтр → пакети CAN раз на 100 мс; STAT і IMU раз на секунду */
typedef struct { rc_filter_t flt; rc_pkt_t pkt; uint8_t buf[RC_PKT_MAX]; uint8_t seq; uint32_t pkts, bytes, frames, bus; FILE *out; uint32_t per[17]; int drop_seq; rc_busstats_t bs; } pipe_t;
static void outhex(FILE *f, const char *c, const uint8_t *b, size_t n) { if (!f) return; fprintf(f, "%s ", c); for (size_t i = 0; i < n; i++) fprintf(f, "%02X", b[i]); fprintf(f, "\n"); }
static void flush(pipe_t *P) {
  if (!P->pkt.n) return;
  P->pkts++; P->bytes += (uint32_t)P->pkt.len;
  if (P->buf[1] != P->drop_seq) outhex(P->out, "can", P->buf, P->pkt.len);    /* один пакет навмисно «губимо» — телефон має це побачити */
  P->pkt.n = 0;
}
static void on_frame(const rc_frame_t *f, void *ctx) {
  pipe_t *P = (pipe_t *)ctx; P->bus++; rc_bs_add(&P->bs, f);
  if (!rc_filter_pass(&P->flt, f)) return;
  for (int i = 0; i < RC_RULES_REIS_N; i++) if (RC_RULES_REIS[i].pgn == rc_pgn(f->id)) P->per[i]++;
  if (!P->pkt.n) rc_pkt_begin(&P->pkt, P->buf, sizeof P->buf, RC_PKT_CAN, P->seq++, f->t_ms);
  if (!rc_pkt_can_add(&P->pkt, f)) { flush(P); rc_pkt_begin(&P->pkt, P->buf, sizeof P->buf, RC_PKT_CAN, P->seq++, f->t_ms); rc_pkt_can_add(&P->pkt, f); }
  P->frames++;
}

int main(int argc, char **argv) {
  const char *dump = NULL; for (int i = 1; i + 1 < argc; i++) if (!strcmp(argv[i], "--dump")) dump = argv[i + 1];

  /* 1. PGN з ідентифікатора */
  OK(rc_pgn(0x18FEF100) == 0xFEF1, "pgn CCVS1"); OK(rc_pgn(0x0CF00400) == 0xF004, "pgn EEC1"); OK(rc_pgn(0x18EAFF00) == 0xEA00, "PDU1: адреса не входить у PGN");
  OK(rc_sa(0x18FEC1EE) == 0xEE, "sa"); OK(RC_RULES_REIS_N == 17, "17 PGN у фільтрі (%d)", RC_RULES_REIS_N);

  /* 2. фільтр: 60 с «шини» з навантаженням і другим джерелом CCVS1 → скільки кадрів і байтів іде в телефон */
  pipe_t P; memset(&P, 0, sizeof P); rc_filter_init(&P.flt, RC_MODE_REIS); rc_bs_init(&P.bs); P.drop_seq = 77;
  P.out = dump ? fopen(dump, "w") : NULL;
  rc_truck_t T; rc_sim_default(&T);
  rc_imu_acc_t imu; rc_imu_init(&imu); uint8_t seq_stat = 0, seq_imu = 0;
  { rc_info_t I; memset(&I, 0, sizeof I); I.proto = RC_PROTO; I.hw = 1; I.fw[0] = 0; I.fw[1] = 1; I.fw[2] = 0; I.git = 0xabc1234u; I.caps_built = RC_CAP_CAN | RC_CAP_IMU | RC_CAP_VBAT | RC_CAP_WIFI; I.imu_who = 0x68; strcpy(I.name, "Reis-TEST01");
    uint8_t b[RC_INFO_LEN]; size_t n = rc_info_pack(b, sizeof b, 5, &I); outhex(P.out, "info", b, n);
    OK(n == RC_INFO_LEN && b[0] == RC_PKT_INFO && b[6] == 1 && b[17] == 0x68 && !memcmp(b + 20, "Reis-TEST01", 11) && b[31] == 0, "INFO: поля й назва"); }
  uint32_t t = 0, last_flush = 0;
  for (; t < 60000; t += 10) {
    T.dist_km += T.speed_kmh / 3600.0 * 0.01;                       /* одометр іде */
    if (t == 30000) { T.gear = 11; T.brake_pct = 40; T.speed_kmh = 62.0; T.tacho_kmh = 61.75; }
    rc_sim_step(&T, t, 10, RC_SIM_NOISE | RC_SIM_DUPSA, on_frame, &P);
    { rc_imu_sample_t s = { { 0.3f, 0.1f, 9.81f }, { 0.0f, 0.0f, -0.05f }, 31.5f }; rc_imu_add(&imu, &s, 0.01f); }   /* ±5,7 °/с праворуч */
    if (t - last_flush >= 100) { flush(&P); last_flush = t; }         /* пакет раз на 100 мс */
    if (t % 1000 == 990) {
      rc_stat_t S; memset(&S, 0, sizeof S); S.caps = RC_CAP_CAN | RC_CAP_IMU | RC_CAP_VBAT; S.can_state = RC_AB_LOCKED; S.bitrate_k = 250; S.vbat_mv = 27800;
      S.rx = P.bus; S.passed = P.flt.passed; S.flags = RC_FL_CHARGING | RC_FL_SYS24; S.heap_kb = 180; S.sleep_s = 0xFFFF;
      uint8_t b[RC_STAT_LEN]; size_t n = rc_stat_pack(b, sizeof b, seq_stat++, t, &S); outhex(P.out, "stat", b, n);
      uint8_t m[RC_IMU_LEN]; n = rc_imu_pack(m, sizeof m, seq_imu++, t, &imu); outhex(P.out, "imu", m, n);
    }
  }
  flush(&P);
  { uint8_t w[RC_PKT_MAX]; rc_pkt_t p; rc_wifi_begin(&p, w, sizeof w, 0, t, 1); const uint8_t a[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 }, c[6] = { 0x0A, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF };
    rc_wifi_add(&p, a, -61, 6); rc_wifi_add(&p, c, -80, 11); rc_wifi_last(&p); outhex(P.out, "wifi", w, p.len);
    OK(p.len == 8 + 16 && w[7] == 1 && w[14] == (uint8_t)-61 && w[15] == 6, "WIFI: два записи, остання частина"); }
  if (P.out) fclose(P.out);
  printf("шина: %u кадрів за 60 с (%.0f/с); у телефон: %u кадрів (%.1f/с), %u пакетів, %u байтів (%.0f Б/с); слотів немає: %u\n",
         P.bus, P.bus / 60.0, P.frames, P.frames / 60.0, P.pkts, P.bytes, P.bytes / 60.0, P.flt.noslot);
  for (int i = 0; i < RC_RULES_REIS_N; i++) printf("  %-6s %4u за 60 с\n", RC_RULES_REIS[i].name, P.per[i]);
  OK(P.flt.noslot == 0, "слотів вистачає");
  OK(P.frames / 60.0 < 60, "у телефон менше 60 кадрів/с");
  OK(P.bytes / 60.0 < 1500, "у телефон менше 1,5 КБ/с (%.0f)", P.bytes / 60.0);
  /* «не рідше»: з поправкою на період самої шини — але завжди частіше, ніж раз на 5 с (STALE в obd.js). CCVS1 іде з двох джерел — ділимо на 2 */
  for (int i = 0; i < RC_RULES_REIS_N; i++) { const uint32_t k = RC_RULES_REIS[i].pgn == 0xFEF1 ? 2 : 1, n = P.per[i] / k;
    OK(n >= 60000u / (RC_RULES_REIS[i].max_ms + 1000u) - 1 && n >= 60000u / 4000u, "%s: не рідше max_ms + період шини (%u)", RC_RULES_REIS[i].name, n);
    OK(n <= 60000u / RC_RULES_REIS[i].min_ms + 2, "%s: не частіше min_ms (%u)", RC_RULES_REIS[i].name, n); }
  /* журнал шини: потрібні 17 PGN + 14 сторонніх + друге джерело CCVS1; періоди — як у симуляторі */
  { int ccvs = 0, found = 0; for (int i = 0; i < P.bs.n; i++) { if (P.bs.r[i].pgn == 0xFEF1) ccvs++; if (P.bs.r[i].pgn == 0xF009) { found = 1; OK(rc_bs_period(&P.bs.r[i]) == 10, "VDC2 раз на 10 мс (%u)", rc_bs_period(&P.bs.r[i])); } }
    OK(P.bs.n == 17 + 14 + 1 && P.bs.over == 0, "журнал: %d пар PGN × адреса", P.bs.n); OK(ccvs == 2 && found, "CCVS1 з двох адрес"); }

  /* 3. фільтр: 11-бітний кадр і короткий кадр у режимі «Рейс» не проходять; у режимі «все» — проходять; «нічого» — ні */
  { rc_filter_t f; rc_filter_init(&f, RC_MODE_REIS); rc_frame_t a = { 0x7E8, 0, 0, 8, { 0 } }; OK(!rc_filter_pass(&f, &a), "11 біт");
    rc_frame_t b = { 0x18FEF100, 0, 1, 3, { 0 } }; OK(!rc_filter_pass(&f, &b), "короткий");
    rc_frame_t c = { 0x18FECA00, 0, 1, 8, { 0 } }; OK(!rc_filter_pass(&f, &c), "чужий PGN (DM1)");
    rc_filter_init(&f, RC_MODE_ALL); OK(rc_filter_pass(&f, &a), "режим «усе»");
    rc_filter_init(&f, RC_MODE_OFF); OK(!rc_filter_pass(&f, &b), "режим «нічого»"); }
  /* 4. лічильник часу переповнився (49 діб) — фільтр не «залипає» */
  { rc_filter_t f; rc_filter_init(&f, RC_MODE_REIS); rc_frame_t a = { 0x18FEF100, 0xFFFFFF00u, 1, 8, { 1 } }; OK(rc_filter_pass(&f, &a), "перший");
    a.t_ms = 0x00000100u; OK(rc_filter_pass(&f, &a), "після переповнення (512 мс)"); a.t_ms += 50; OK(!rc_filter_pass(&f, &a), "зарано"); }
  /* 4а. та сама PGN з двох адрес — два окремі лічильники: друге джерело не «з'їдає» перше */
  { rc_filter_t f; rc_filter_init(&f, RC_MODE_REIS); rc_frame_t a = { 0x18FEF100, 1000, 1, 8, { 1 } }, b = { 0x18FEF117, 1001, 1, 8, { 2 } };
    OK(rc_filter_pass(&f, &a) && rc_filter_pass(&f, &b), "обидва джерела проходять"); a.t_ms = 1100; b.t_ms = 1101; OK(!rc_filter_pass(&f, &a) && !rc_filter_pass(&f, &b), "і обидва чекають min_ms"); }

  /* 5. автовизначення швидкості */
  static const uint32_t R[] = { 250000, 500000 };
  { /* шина 500k: на 250k — лише помилки, на 500k — кадри */
    rc_autobaud_t a; rc_ab_init(&a, R, 2, 0); uint32_t fr = 0, er = 0, now = 0; int sw = 0;
    for (; now < 6000 && a.st != RC_AB_LOCKED; now += 100) { if (a.idx == 0) er += 40; else fr += 50; sw += rc_ab_tick(&a, now, fr, er); }
    OK(a.st == RC_AB_LOCKED && R[a.idx] == 500000, "500k знайдено (стан %d, idx %d)", a.st, a.idx); OK(sw == 1, "одне перемикання (%d)", sw); OK(now <= 2000, "за 2 с (%u мс)", now);
    OK(rc_ab_alive(&a, now, 5000) && !rc_ab_alive(&a, now + 6000, 5000), "шина жива, поки йдуть кадри"); }
  { /* запалювання вимкнено: тиша → SILENT, потім шина ожила на 250k */
    rc_autobaud_t a; rc_ab_init(&a, R, 2, 0); uint32_t fr = 0, er = 0, now = 0;
    for (; now < 3100; now += 100) rc_ab_tick(&a, now, fr, er);
    OK(a.st == RC_AB_SILENT, "тиша (стан %d)", a.st); OK(!rc_ab_alive(&a, now, 5000), "тиша — шина не жива");
    for (; now < 9000 && a.st != RC_AB_LOCKED; now += 100) { if (a.idx == 0) fr += 50; else er += 40; rc_ab_tick(&a, now, fr, er); }
    OK(a.st == RC_AB_LOCKED && R[a.idx] == 250000, "250k після тиші"); }
  { /* на шині один передавач і ніхто не підтверджує (FMS без іншого пристрою) чи переплутані дроти: помилки на обох швидкостях */
    rc_autobaud_t a; rc_ab_init(&a, R, 2, 0); uint32_t fr = 0, er = 0, now = 0;
    for (; now < 3100; now += 100) { er += 40; rc_ab_tick(&a, now, fr, er); }
    OK(a.st == RC_AB_ERRORS, "лише помилки → ERRORS (стан %d)", a.st); }
  { /* знайшли, потім шина заснула (тиша без помилок) — швидкість тримаємо */
    rc_autobaud_t a; rc_ab_init(&a, R, 2, 0); uint32_t fr = 0, er = 0, now = 0;
    for (; now < 1000; now += 100) { fr += 50; rc_ab_tick(&a, now, fr, er); }
    OK(a.st == RC_AB_LOCKED, "знайдено"); int sw = 0; for (; now < 60000; now += 100) sw += rc_ab_tick(&a, now, fr, er);
    OK(a.st == RC_AB_LOCKED && sw == 0, "сон шини не скидає швидкість");
    /* інша машина (500k): кадрів немає, помилки сиплються — шукаємо знову */
    for (int i = 0; i < 40 && a.st == RC_AB_LOCKED; i++, now += 100) { er += 10; sw += rc_ab_tick(&a, now, fr, er); }
    OK(a.st == RC_AB_TRY && sw == 1, "помилки замість кадрів — пошук наново (стан %d)", a.st); }

  /* 6. пакет: межа місткості */
  { uint8_t b[RC_PKT_HDR + 14 * 2 + 5]; rc_pkt_t p; rc_pkt_begin(&p, b, sizeof b, RC_PKT_CAN, 7, 1000); rc_frame_t f = { 0x18FEF100, 1003, 1, 8, { 1, 2, 3, 4, 5, 6, 7, 8 } };
    OK(rc_pkt_can_add(&p, &f) && rc_pkt_can_add(&p, &f) && !rc_pkt_can_add(&p, &f), "третій кадр не влазить"); OK(p.len == RC_PKT_HDR + 28, "довжина %zu", p.len);
    OK(b[0] == RC_PKT_CAN && b[1] == 7 && b[6] == 3 && b[10] == 0x98 && b[11] == 8 && b[20] == 0, "байти заголовка й запису"); }
  { uint8_t b[RC_PKT_MAX]; rc_pkt_t p; rc_pkt_begin(&p, b, sizeof b, RC_PKT_CAN, 0, 0); rc_frame_t f = { 0x18FEF100, 1000, 1, 8, { 0 } };   /* пауза понад 255 мс */
    rc_pkt_can_add(&p, &f); OK(b[6] == 255, "dt ≥ 255 → 255"); int k = 1; while (rc_pkt_can_add(&p, &f)) k++; OK(k == (RC_PKT_MAX - RC_PKT_HDR) / 14, "у пакет 244 Б влазить %d кадрів", k);
    rc_pkt_begin(&p, b, 20, RC_PKT_CAN, 0, 0); OK(rc_pkt_can_add(&p, &f) && !rc_pkt_can_add(&p, &f), "MTU 23 (20 Б) — один кадр на пакет"); }

  /* 7. STAT і IMU */
  { rc_stat_t S; memset(&S, 0, sizeof S); S.caps = 0x0107; S.can_state = 3; S.bitrate_k = 500; S.vbat_mv = 12345; S.rx = 0x01020304; S.bus_err = 77; S.flags = RC_FL_DEMO; S.sleep_s = 1200; S.filter_mode = 1;
    uint8_t b[RC_STAT_LEN]; OK(rc_stat_pack(b, sizeof b - 1, 0, 0, &S) == 0, "STAT не влазить — 0");
    OK(rc_stat_pack(b, sizeof b, 9, 123456, &S) == RC_STAT_LEN && b[0] == 3 && b[1] == 9 && g32(b + 2) == 123456 && g16(b + 6) == 0x0107 && b[8] == 3 && g16(b + 9) == 500 && g16(b + 11) == 12345 && g32(b + 13) == 0x01020304 && g32(b + 21) == 77 && b[29] == RC_FL_DEMO && g16(b + 35) == 1200 && b[37] == 1, "STAT: поля на місцях"); }
  { rc_imu_acc_t s; rc_imu_init(&s); rc_imu_sample_t x = { { 0.0f, 0.0f, 9.81f }, { 0.0f, 0.0f, 0.5f }, 25.0f };
    for (int i = 0; i < 200; i++) rc_imu_add(&s, &x, 0.005f);       /* 1 с поворот 0,5 рад/с проти годинникової (вісь z угору) */
    uint8_t b[RC_IMU_LEN]; OK(rc_imu_pack(b, sizeof b, 1, 1000, &s) == RC_IMU_LEN, "IMU довжина");
    const int32_t wz = (int32_t)g32(b + 30), yaw = (int32_t)g32(b + 36); const int16_t az = (int16_t)g16(b + 14);
    OK(g16(b + 6) == 1000 && g16(b + 8) == 200, "IMU: dt 1000 мс, n 200 (%u, %u)", g16(b + 6), g16(b + 8));
    OK(abs(az - 9810) <= 1 && g16(b + 20) == 0, "IMU: az %d мм/с², розкид 0", az);
    OK(abs(wz - 500000) <= 2, "IMU: wz %d мкрад/с", wz);
    OK(abs(yaw + 2865) <= 3, "IMU: курс −28,65° (ліворуч) — %d", yaw);
    OK(g16(b + 34) == 500 && (int16_t)g16(b + 40) == 2500, "IMU: пік 500 мрад/с, 25,00 °C");
    OK(s.n == 0 && s.dt == 0, "секундні суми обнулено"); OK(fabs(s.yaw_cw + 28.648) < 0.05, "курс накопичується далі");
    rc_imu_sample_t y = { { 0.0f, 9.81f, 0.0f }, { 0.0f, -0.25f, 0.0f }, 25.0f };   /* датчик лежить на боці: угору — вісь y; поворот праворуч */
    rc_imu_init(&s); for (int i = 0; i < 400; i++) rc_imu_add(&s, &y, 0.005f); OK(fabs(s.yaw_cw - 28.648) < 0.05, "датчик на боці — курс +28,65° (%.2f)", s.yaw_cw);
    rc_imu_add(&s, &y, 2.0f); OK(fabs(s.yaw_cw - 28.648) < 0.05, "пропуск 2 с не інтегруємо"); }
  { /* сирі байти MPU-6050: ±4 g, ±500 °/с */
    const uint8_t raw[14] = { 0x00, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0x7C, 0x00, 0x83 }; rc_imu_sample_t x; rc_mpu_parse(raw, 0x68, 4, 500, &x);
    OK(fabsf(x.a[1] - 9.80665f) < 0.01f && fabsf(x.a[0]) < 1e-6f, "a_y = 1 g (%.3f)", x.a[1]);
    OK(fabsf(x.w[1] + 0.0349f) < 0.0005f && fabsf(x.w[2] - 0.0349f) < 0.0005f, "w: −2/+2 °/с (%.4f %.4f)", x.w[1], x.w[2]);
    OK(fabsf(x.temp_c - 36.53f) < 0.01f, "температура MPU-6050"); rc_mpu_parse(raw, 0x70, 4, 500, &x); OK(fabsf(x.temp_c - 21.0f) < 0.01f, "температура MPU-6500");
    OK(rc_imu_name(0x68) && rc_imu_name(0x70) && rc_imu_name(0x98) && !rc_imu_name(0x00) && !rc_imu_name(0xFF), "назви датчиків за WHO_AM_I"); }

  /* 8. живлення й сон */
  { rc_power_t p; rc_power_eval(120, &p); OK(!p.present, "від USB — вольтметра немає");
    rc_power_eval(12600, &p); OK(p.present && !p.sys24 && !p.charging && !p.low, "12,6 В — легкова, двигун не працює");
    rc_power_eval(14100, &p); OK(p.charging && !p.sys24, "14,1 В — генератор");
    rc_power_eval(24800, &p); OK(p.sys24 && !p.charging && !p.low, "24,8 В — фура стоїть");
    rc_power_eval(28200, &p); OK(p.sys24 && p.charging, "28,2 В — фура, генератор"); rc_power_eval(23000, &p); OK(p.sys24 && p.low, "23 В — акумулятор сідає"); }
  { rc_sleep_t s; rc_sleep_init(&s, 0, RC_SLEEP_MS); long r = 0; uint32_t now = 0;
    OK(rc_sleep_tick(&s, 1000, 0, 0, 0, 0) == -1, "живлення від USB — не спимо");
    OK(rc_sleep_tick(&s, 2000, 1, 0, 0, 1) == -1, "шина жива — не спимо");
    for (now = 3000; now < 3000 + RC_SLEEP_MS + 2000; now += 1000) { r = rc_sleep_tick(&s, now, 0, 0, 0, 1); if (r == 0) break; }
    OK(r == 0 && now - 2000 >= RC_SLEEP_MS, "20 хв тиші — сон (через %u с)", (now - 2000) / 1000);
    rc_sleep_init(&s, 0, RC_SLEEP_MS); OK(rc_sleep_tick(&s, 600000, 0, 0, 0, 1) == 600, "через 10 хв — ще 600 с"); OK(rc_sleep_tick(&s, 601000, 0, 0, 1, 1) == -1, "телефон підключився — відлік скинуто");
    OK(rc_sleep_tick(&s, 602000, 0, 1, 0, 1) == -1, "зарядка — не спимо"); }

  /* 9. команди й оновлення по повітрю */
  { rc_cmd_t c; const uint8_t a[] = { 1, 1 }, b[] = { 1, 7 }, o[] = { 2, 0x00, 0x00, 0x10, 0x00 }, d[] = { 5, 1 }, x[] = { 0x42 }, e[] = { 3 }, ee[] = { 3, 0 };
    OK(rc_ctrl_parse(a, 2, &c) && c.id == RC_CMD_FILTER && c.arg == 1, "фільтр «усе»"); OK(!rc_ctrl_parse(b, 2, &c), "невідомий режим фільтра");
    OK(rc_ctrl_parse(o, 5, &c) && c.id == RC_CMD_OTA_BEGIN && c.size == 0x100000, "початок оновлення 1 МБ"); OK(!rc_ctrl_parse(o, 3, &c), "коротка команда");
    OK(rc_ctrl_parse(d, 2, &c) && c.id == RC_CMD_DEMO && c.arg == 1, "приклад з модуля"); OK(!rc_ctrl_parse(x, 1, &c), "невідома команда");
    OK(rc_ctrl_parse(e, 1, &c) && !rc_ctrl_parse(ee, 2, &c), "кінець оновлення — без аргументів"); OK(!rc_ctrl_parse(NULL, 0, &c), "порожньо"); }
  { rc_ota_t o; OK(!rc_ota_begin(&o, 100000, 1966080, 0) && o.err == RC_OTAE_NOKEY, "без ключа підпису — оновлення по повітрю вимкнене");
    OK(!rc_ota_begin(&o, 3000000, 1966080, 1) && o.err == RC_OTAE_SIZE, "образ більший за слот");
    OK(rc_ota_begin(&o, 2048, 1966080, 1), "початок"); uint8_t ch[4 + 1024]; memset(ch, 0xAB, sizeof ch); const uint8_t *dp; size_t dl;
    ch[0] = 0; ch[1] = 0; ch[2] = 0; ch[3] = 0; OK(rc_ota_chunk(&o, ch, sizeof ch, &dp, &dl) && dl == 1024 && dp == ch + 4 && o.got == 1024, "перший шматок");
    OK(!rc_ota_finish(&(rc_ota_t){ o.size, o.got, o.state, o.err }, 1), "не все — не завершуємо");
    ch[1] = 0x04; OK(rc_ota_chunk(&o, ch, sizeof ch, &dp, &dl) && o.got == 2048, "другий шматок");
    ch[1] = 0x08; OK(!rc_ota_chunk(&o, ch, 5, &dp, &dl) && o.state == RC_OTA_ERR && o.err == RC_OTAE_ORDER, "зайвий шматок — помилка");
    rc_ota_begin(&o, 2048, 1966080, 1); ch[1] = 0x04; OK(!rc_ota_chunk(&o, ch, sizeof ch, &dp, &dl) && o.err == RC_OTAE_ORDER, "пропущений шматок — помилка");
    rc_ota_begin(&o, 1024, 1966080, 1); ch[1] = 0; rc_ota_chunk(&o, ch, sizeof ch, &dp, &dl); OK(!rc_ota_finish(&o, 0) && o.err == RC_OTAE_VERIFY, "підпис не зійшовся — не ставимо");
    rc_ota_begin(&o, 1024, 1966080, 1); rc_ota_chunk(&o, ch, sizeof ch, &dp, &dl); OK(rc_ota_finish(&o, 1) && o.state == RC_OTA_DONE, "увесь образ, підпис зійшовся");
    uint8_t b[RC_OTA_LEN]; OK(rc_ota_pack(b, sizeof b, 2, 0, &o) == RC_OTA_LEN && b[0] == RC_PKT_OTA && b[6] == RC_OTA_DONE && g32(b + 8) == 1024 && g32(b + 12) == 1024, "OTA: стан у пакеті"); }

  printf("%d перевірок, %d не пройшло\n", checks, fails);
  return fails ? 1 : 0;
}
