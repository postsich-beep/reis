#include "reis_core.h"
#include <string.h>
#include <math.h>

/* Список — з web/js/obd.js (PARAMS): 17 повідомлень. Частоти підібрано під «Рейс»: швидкість і поворот — часто, решта —
   раз на 1–2,5 с (не рідше: STALE = 5000 мс в obd.js). */
const rc_rule_t RC_RULES_REIS[] = {
  { 0xFEF1, 200, 1000, 0, "CCVS1" },  { 0xFE6C, 200, 1000, 0, "TCO1" },  { 0xFEC1, 500, 1000, 0, "VDHR" },
  { 0xFEBF, 200, 1000, 0, "EBC2" },   { 0xF009, 100, 1000, 0, "VDC2" },  { 0xF004, 500, 1000, 0, "EEC1" },
  { 0xF005, 200, 1000, 1, "ETC2" },   { 0xF001, 200, 1000, 1, "EBC1" },  { 0xF003, 500, 1000, 0, "EEC2" },
  { 0xFEF2, 1000, 2000, 0, "LFE" },   { 0xFEFC, 1000, 2500, 1, "DD" },   { 0xFE56, 1000, 2500, 1, "AT1T1I" },
  { 0xFEE9, 1000, 2500, 1, "LFC" },   { 0xFEEE, 1000, 2500, 1, "ET1" },  { 0xFEF5, 1000, 2500, 1, "AMB" },
  { 0xFEF7, 1000, 2000, 0, "VEP1" },  { 0xFEE5, 1000, 2500, 1, "HOURS" },
};
const int RC_RULES_REIS_N = (int)(sizeof RC_RULES_REIS / sizeof RC_RULES_REIS[0]);

static void put16(uint8_t *b, uint16_t v) { b[0] = (uint8_t)v; b[1] = (uint8_t)(v >> 8); }
static void put32(uint8_t *b, uint32_t v) { b[0] = (uint8_t)v; b[1] = (uint8_t)(v >> 8); b[2] = (uint8_t)(v >> 16); b[3] = (uint8_t)(v >> 24); }
static uint32_t get32(const uint8_t *b) { return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24); }
static void hdr(uint8_t *b, uint8_t type, uint8_t seq, uint32_t t0) { b[0] = type; b[1] = seq; put32(b + 2, t0); }

/* ---------- фільтр ---------- */
void rc_filter_init(rc_filter_t *f, rc_mode_t mode) { memset(f, 0, sizeof *f); f->mode = mode; }

int rc_filter_pass(rc_filter_t *f, const rc_frame_t *fr) {
  f->seen++;
  if (f->mode == RC_MODE_OFF) { f->dropped++; return 0; }
  if (f->mode == RC_MODE_ALL) { f->passed++; return 1; }
  if (!fr->ext || fr->dlc < 8) { f->dropped++; return 0; }
  const uint32_t pgn = rc_pgn(fr->id); const rc_rule_t *r = NULL;
  for (int i = 0; i < RC_RULES_REIS_N; i++) if (RC_RULES_REIS[i].pgn == pgn) { r = &RC_RULES_REIS[i]; break; }
  if (!r) { f->dropped++; return 0; }
  const uint32_t key = (pgn << 8) | rc_sa(fr->id) | 0x80000000u; rc_slot_t *s = NULL, *free_s = NULL;
  for (int i = 0; i < RC_SLOTS; i++) { if (f->s[i].used && f->s[i].key == key) { s = &f->s[i]; break; } if (!f->s[i].used && !free_s) free_s = &f->s[i]; }
  if (!s) {
    if (!free_s) { f->noslot++; f->dropped++; return 0; }
    s = free_s; s->used = 1; s->key = key; s->last_ms = fr->t_ms; memcpy(s->last, fr->d, 8); f->passed++; return 1;
  }
  const uint32_t dt = fr->t_ms - s->last_ms;                      /* беззнакове віднімання переживає переповнення лічильника часу */
  int pass = 0;
  if (dt >= r->max_ms) pass = 1;
  else if (dt >= r->min_ms && (!r->on_change || memcmp(s->last, fr->d, 8) != 0)) pass = 1;
  if (!pass) { f->dropped++; return 0; }
  s->last_ms = fr->t_ms; memcpy(s->last, fr->d, 8); f->passed++; return 1;
}

/* ---------- автовизначення швидкості ----------
   Спроба триває window_ms. Кадрів ≥ 8 і помилок не більш як чверть від кадрів — швидкість знайдено. */
void rc_ab_init(rc_autobaud_t *a, const uint32_t *rates, int n, uint32_t now_ms) {
  memset(a, 0, sizeof *a); a->rates = rates; a->n = n; a->window_ms = 1500; a->t0 = now_ms; a->st = RC_AB_TRY;
}
int rc_ab_tick(rc_autobaud_t *a, uint32_t now_ms, uint32_t frames_total, uint32_t errors_total) {
  const uint32_t fr = frames_total - a->f0, er = errors_total - a->e0;
  if (a->st == RC_AB_LOCKED) {
    if (frames_total != a->last_f) { a->last_f = frames_total; a->last_frame_ms = now_ms; a->f0 = frames_total; a->e0 = errors_total; return 0; }
    /* кадрів немає 3 с, а помилки сиплються — швидкість шини змінилась чи це інша машина: шукаємо заново */
    if (now_ms - a->last_frame_ms > 3000 && er > 20) { a->st = RC_AB_TRY; a->idx = 0; a->t0 = now_ms; a->f0 = frames_total; a->e0 = errors_total; a->round_frames = a->round_errors = 0; return 1; }
    return 0;                                                       /* тиша без помилок — шина спить, швидкість тримаємо */
  }
  if (fr >= 8 && er * 4 <= fr) { a->st = RC_AB_LOCKED; a->last_f = frames_total; a->last_frame_ms = now_ms; return 0; }
  if (now_ms - a->t0 < a->window_ms) return 0;
  a->round_frames += fr; a->round_errors += er;
  a->idx++;
  if (a->idx >= a->n) {
    a->st = a->round_errors > 0 ? RC_AB_ERRORS : RC_AB_SILENT;
    a->idx = 0; a->round_frames = a->round_errors = 0;
  }
  a->t0 = now_ms; a->f0 = frames_total; a->e0 = errors_total;
  return a->n > 1;                                                  /* одна швидкість — переналаштовувати нічого */
}
int rc_ab_alive(const rc_autobaud_t *a, uint32_t now_ms, uint32_t quiet_ms) { return a->st == RC_AB_LOCKED && now_ms - a->last_frame_ms < quiet_ms; }

/* ---------- пакети ---------- */
void rc_pkt_begin(rc_pkt_t *p, uint8_t *buf, size_t cap, uint8_t type, uint8_t seq, uint32_t t0_ms) {
  p->buf = buf; p->cap = cap; p->t_prev = t0_ms; p->n = 0; hdr(buf, type, seq, t0_ms); p->len = RC_PKT_HDR;
}
int rc_pkt_can_add(rc_pkt_t *p, const rc_frame_t *fr) {
  const size_t need = 6u + fr->dlc; if (fr->dlc > 8 || p->len + need > p->cap) return 0;
  uint32_t dt = fr->t_ms - p->t_prev; if (dt > 255) dt = 255;
  uint8_t *b = p->buf + p->len; b[0] = (uint8_t)dt; put32(b + 1, (fr->id & 0x1FFFFFFFu) | (fr->ext ? 0x80000000u : 0)); b[5] = fr->dlc; memcpy(b + 6, fr->d, fr->dlc);
  p->len += need; p->t_prev = fr->t_ms; p->n++; return 1;
}

size_t rc_stat_pack(uint8_t *b, size_t cap, uint8_t seq, uint32_t t0, const rc_stat_t *s) {
  if (cap < RC_STAT_LEN) return 0;
  hdr(b, RC_PKT_STAT, seq, t0);
  put16(b + 6, s->caps); b[8] = s->can_state; put16(b + 9, s->bitrate_k); put16(b + 11, s->vbat_mv);
  put32(b + 13, s->rx); put32(b + 17, s->passed); put32(b + 21, s->bus_err); put32(b + 25, s->rx_missed);
  b[29] = s->flags; b[30] = s->reset; put16(b + 31, s->heap_kb); put16(b + 33, s->ble_drop); put16(b + 35, s->sleep_s); b[37] = s->filter_mode;
  return RC_STAT_LEN;
}
size_t rc_info_pack(uint8_t *b, size_t cap, uint32_t t0, const rc_info_t *s) {
  if (cap < RC_INFO_LEN) return 0;
  hdr(b, RC_PKT_INFO, 0, t0);
  b[6] = s->proto; b[7] = s->hw; b[8] = s->fw[0]; b[9] = s->fw[1]; b[10] = s->fw[2]; put32(b + 11, s->git); put16(b + 15, s->caps_built);
  b[17] = s->imu_who; b[18] = s->role; b[19] = s->ack_allowed;
  memset(b + 20, 0, 16); for (int i = 0; i < 15 && s->name[i]; i++) b[20 + i] = (uint8_t)s->name[i];
  return RC_INFO_LEN;
}

/* ---------- датчик руху ---------- */
const char *rc_imu_name(uint8_t w) {
  switch (w) {
    case 0x68: return "MPU-6050";       /* і більшість клонів GY-521 */
    case 0x72: case 0x98: return "MPU-6050 (клон)";
    case 0x70: return "MPU-6500";
    case 0x71: return "MPU-9250";
    case 0x73: return "MPU-9255";
    case 0x74: return "MPU-6515";
    case 0x12: return "ICM-20602";
    default: return NULL;
  }
}
static int16_t be16(const uint8_t *b) { return (int16_t)((uint16_t)(b[0] << 8) | b[1]); }
void rc_mpu_parse(const uint8_t raw[14], uint8_t whoami, int accel_fs_g, int gyro_fs_dps, rc_imu_sample_t *o) {
  const float G = 9.80665f, al = 32768.0f / (float)accel_fs_g, gl = 32768.0f / (float)gyro_fs_dps, D2R = 0.017453292519943295f;
  for (int i = 0; i < 3; i++) o->a[i] = (float)be16(raw + 2 * i) / al * G;
  for (int i = 0; i < 3; i++) o->w[i] = (float)be16(raw + 8 + 2 * i) / gl * D2R;
  const float tr = (float)be16(raw + 6);
  o->temp_c = (whoami == 0x68 || whoami == 0x72 || whoami == 0x98) ? tr / 340.0f + 36.53f : tr / 333.87f + 21.0f;
}

void rc_imu_init(rc_imu_acc_t *s) { memset(s, 0, sizeof *s); }
void rc_imu_add(rc_imu_acc_t *s, const rc_imu_sample_t *x, float dt) {
  if (!(dt > 0.0f) || dt > 0.5f) return;                          /* пропуск даних більше за пів секунди — не інтегруємо */
  for (int i = 0; i < 3; i++) { s->sa[i] += x->a[i]; s->sa2[i] += x->a[i] * x->a[i]; s->sw[i] += x->w[i] * dt; }
  s->dt += dt; s->n++; s->temp = x->temp_c;
  const float wm = sqrtf(x->w[0] * x->w[0] + x->w[1] * x->w[1] + x->w[2] * x->w[2]); if (wm > s->wp) s->wp = wm;
  /* «угору» — повільний фільтр прискорення (≈2 с): у спокої датчик показує +g угору */
  const float k = s->g_ok ? dt / 2.0f : 1.0f;
  for (int i = 0; i < 3; i++) s->g[i] += (x->a[i] - s->g[i]) * (k > 1.0f ? 1.0f : k);
  s->g_ok = 1;
  const float gm = sqrtf(s->g[0] * s->g[0] + s->g[1] * s->g[1] + s->g[2] * s->g[2]);
  if (gm > 4.0f) {                                                 /* поворот навколо вертикалі; проти годинникової (згори) — додатний за правилом правої руки */
    const float up = (x->w[0] * s->g[0] + x->w[1] * s->g[1] + x->w[2] * s->g[2]) / gm;
    s->yaw_cw -= (double)up * dt * 57.29577951308232;
  }
}
static int16_t clamp16(float v) { if (v > 32767.0f) return 32767; if (v < -32768.0f) return -32768; return (int16_t)lrintf(v); }
static uint16_t clampu16(float v) { if (v > 65535.0f) return 65535; if (v < 0.0f) return 0; return (uint16_t)lrintf(v); }
size_t rc_imu_pack(uint8_t *b, size_t cap, uint8_t seq, uint32_t t0, rc_imu_acc_t *s) {
  if (cap < RC_IMU_LEN) return 0;
  hdr(b, RC_PKT_IMU, seq, t0);
  const float n = s->n ? (float)s->n : 1.0f;
  put16(b + 6, clampu16(s->dt * 1000.0f)); put16(b + 8, (uint16_t)(s->n > 65535 ? 65535 : s->n));
  for (int i = 0; i < 3; i++) {
    const float m = s->sa[i] / n, v = s->sa2[i] / n - m * m;
    put16(b + 10 + 2 * i, (uint16_t)clamp16(m * 1000.0f));
    put16(b + 16 + 2 * i, clampu16(sqrtf(v > 0.0f ? v : 0.0f) * 1000.0f));
    const float w = s->dt > 0.0f ? s->sw[i] / s->dt : 0.0f;
    put32(b + 22 + 4 * i, (uint32_t)(int32_t)lrintf(w * 1e6f));
  }
  put16(b + 34, clampu16(s->wp * 1000.0f));
  double y = s->yaw_cw * 100.0; if (y > 2147483647.0) y = 2147483647.0; if (y < -2147483648.0) y = -2147483648.0;
  put32(b + 36, (uint32_t)(int32_t)llround(y));
  put16(b + 40, (uint16_t)clamp16(s->temp * 100.0f));
  memset(s->sa, 0, sizeof s->sa); memset(s->sa2, 0, sizeof s->sa2); memset(s->sw, 0, sizeof s->sw); s->dt = 0; s->wp = 0; s->n = 0;
  return RC_IMU_LEN;
}

/* ---------- живлення ---------- */
void rc_power_eval(uint16_t mv, rc_power_t *p) {
  p->present = mv > 6000; p->sys24 = mv > 18000;
  p->charging = p->present && (p->sys24 ? mv > 26600 : mv > 13300);   /* генератор працює — двигун заведено */
  p->low = p->present && (p->sys24 ? mv < 23600 : mv < 11800);
}

/* ---------- сон ---------- */
void rc_sleep_init(rc_sleep_t *s, uint32_t now, uint32_t quiet_ms) { s->quiet_since = now; s->quiet_ms = quiet_ms; }
long rc_sleep_tick(rc_sleep_t *s, uint32_t now, int bus_alive, int charging, int phone, int vbat_present) {
  /* живлення лише від USB (комп'ютер чи зарядка) — не спимо; на столі модуль завжди відповідає */
  if (!vbat_present || bus_alive || charging || phone) { s->quiet_since = now; return -1; }
  const uint32_t q = now - s->quiet_since;
  return q >= s->quiet_ms ? 0 : (long)((s->quiet_ms - q + 999u) / 1000u);
}

/* ---------- команди ---------- */
int rc_ctrl_parse(const uint8_t *v, size_t n, rc_cmd_t *o) {
  memset(o, 0, sizeof *o); if (!v || n < 1) return 0;
  o->id = v[0];
  switch (v[0]) {
    case RC_CMD_FILTER: if (n < 2 || v[1] > RC_MODE_OFF) return 0; o->arg = v[1]; return 1;
    case RC_CMD_OTA_BEGIN: if (n < 5) return 0; o->size = get32(v + 1); return o->size > 0;
    case RC_CMD_OTA_END: case RC_CMD_RESTART: case RC_CMD_OTA_ABORT: return n == 1;
    case RC_CMD_DEMO: case RC_CMD_WIFI: case RC_CMD_ACK: if (n < 2 || v[1] > 1) return 0; o->arg = v[1]; return 1;
    default: return 0;
  }
}

/* ---------- оновлення по повітрю ---------- */
int rc_ota_begin(rc_ota_t *o, uint32_t size, uint32_t max_size, int key_present) {
  memset(o, 0, sizeof *o);
  if (!key_present) { o->state = RC_OTA_ERR; o->err = RC_OTAE_NOKEY; return 0; }   /* без ключа підпису оновлення по повітрю вимкнене */
  if (size < 1024 || size > max_size) { o->state = RC_OTA_ERR; o->err = RC_OTAE_SIZE; return 0; }
  o->size = size; o->state = RC_OTA_RECV; return 1;
}
int rc_ota_chunk(rc_ota_t *o, const uint8_t *v, size_t n, const uint8_t **data, size_t *len) {
  if (o->state != RC_OTA_RECV) { if (o->state != RC_OTA_ERR) { o->state = RC_OTA_ERR; o->err = RC_OTAE_STATE; } return 0; }
  if (n < 5) return 0;
  const uint32_t off = get32(v);
  if (off != o->got || o->got + (n - 4) > o->size) { o->state = RC_OTA_ERR; o->err = RC_OTAE_ORDER; return 0; }
  *data = v + 4; *len = n - 4; o->got += (uint32_t)(n - 4); return 1;
}
int rc_ota_finish(rc_ota_t *o, int verify_ok) {
  if (o->state != RC_OTA_RECV) { if (o->state != RC_OTA_ERR) { o->state = RC_OTA_ERR; o->err = RC_OTAE_STATE; } return 0; }
  if (o->got != o->size) { o->state = RC_OTA_ERR; o->err = RC_OTAE_SHORT; return 0; }
  if (!verify_ok) { o->state = RC_OTA_ERR; o->err = RC_OTAE_VERIFY; return 0; }
  o->state = RC_OTA_DONE; return 1;
}
size_t rc_ota_pack(uint8_t *b, size_t cap, uint8_t seq, uint32_t t0, const rc_ota_t *o) {
  if (cap < RC_OTA_LEN) return 0;
  hdr(b, RC_PKT_OTA, seq, t0); b[6] = o->state; b[7] = o->err; put32(b + 8, o->got); put32(b + 12, o->size); return RC_OTA_LEN;
}

/* ---------- Wi-Fi ---------- */
void rc_wifi_begin(rc_pkt_t *p, uint8_t *buf, size_t cap, uint8_t seq, uint32_t t0, uint8_t scan_id) {
  rc_pkt_begin(p, buf, cap, RC_PKT_WIFI, seq, t0); buf[6] = scan_id; buf[7] = 0; p->len = 8;
}
int rc_wifi_add(rc_pkt_t *p, const uint8_t bssid[6], int8_t rssi, uint8_t ch) {
  if (p->len + 8 > p->cap) return 0;
  uint8_t *b = p->buf + p->len; memcpy(b, bssid, 6); b[6] = (uint8_t)rssi; b[7] = ch; p->len += 8; p->n++; return 1;
}
void rc_wifi_last(rc_pkt_t *p) { p->buf[7] |= 1; }

/* ---------- що чути на шині ---------- */
void rc_bs_init(rc_busstats_t *b) { memset(b, 0, sizeof *b); }
void rc_bs_add(rc_busstats_t *b, const rc_frame_t *f) {
  const uint32_t pgn = f->ext ? rc_pgn(f->id) : (f->id & 0x7FFu) | 0x80000000u;   /* 11-бітний кадр — окремо, з позначкою */
  const uint8_t sa = f->ext ? rc_sa(f->id) : 0xFF;
  for (int i = 0; i < b->n; i++) if (b->r[i].pgn == pgn && b->r[i].sa == sa) { b->r[i].n++; b->r[i].last_ms = f->t_ms; return; }
  if (b->n >= RC_STATS_N) { b->over++; return; }
  rc_stat_row_t *r = &b->r[b->n++]; r->pgn = pgn; r->sa = sa; r->n = 1; r->first_ms = r->last_ms = f->t_ms;
}
uint32_t rc_bs_period(const rc_stat_row_t *r) { return r->n > 1 ? (r->last_ms - r->first_ms) / (r->n - 1) : 0; }
