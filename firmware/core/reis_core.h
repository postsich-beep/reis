/* Переносне ядро прошивки модуля «Рейс»: чистий C99 без залежностей.
   Те саме ядро збирається і в прошивку ESP32-S3, і звичайним gcc на комп'ютері (firmware/test) — так більшість логіки
   модуля перевіряється до появи заліза й після кожної правки. Жодного звернення до заліза тут немає.
   Протокол Bluetooth, який будують ці функції, описано у firmware/PROTOCOL.md; розбирає його web/js/obd.js. */
#ifndef REIS_CORE_H
#define REIS_CORE_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif

#define RC_PROTO 1                  /* версія протоколу Bluetooth (поле INFO.proto) */

/* ---------- кадр CAN ---------- */
typedef struct { uint32_t id; uint32_t t_ms; uint8_t ext; uint8_t dlc; uint8_t d[8]; } rc_frame_t;

/* ---------- J1939: PGN і адреса джерела з 29-бітного ідентифікатора ---------- */
static inline uint32_t rc_pgn(uint32_t id) { uint32_t p = (id >> 8) & 0x3FFFFu; if (((p >> 8) & 0xFFu) < 240u) p &= 0x3FF00u; return p; }
static inline uint8_t rc_sa(uint32_t id) { return (uint8_t)(id & 0xFFu); }

/* ---------- фільтр: які PGN потрібні «Рейсу» і як часто ----------
   min_ms — не частіше; max_ms — не рідше (навіть якщо дані не мінялись: obd.js гасить показ через 5 с);
   on_change — між min і max слати лише коли байти змінились. Кожна пара «PGN + адреса джерела» — окремо. */
typedef struct { uint32_t pgn; uint16_t min_ms; uint16_t max_ms; uint8_t on_change; const char *name; } rc_rule_t;
extern const rc_rule_t RC_RULES_REIS[]; extern const int RC_RULES_REIS_N;

#define RC_SLOTS 48
typedef enum { RC_MODE_REIS = 0, RC_MODE_ALL = 1, RC_MODE_OFF = 2 } rc_mode_t;
typedef struct { uint32_t key; uint32_t last_ms; uint8_t last[8]; uint8_t used; } rc_slot_t;
typedef struct { rc_mode_t mode; rc_slot_t s[RC_SLOTS]; uint32_t seen, passed, dropped, noslot; } rc_filter_t;
void rc_filter_init(rc_filter_t *f, rc_mode_t mode);
int  rc_filter_pass(rc_filter_t *f, const rc_frame_t *fr);      /* 1 — передати в телефон */

/* ---------- автовизначення швидкості шини (контролер увесь час «лише слухає») ----------
   Стан: TRY — пробуємо; LOCKED — швидкість знайдено; SILENT — коло без кадрів і без помилок (запалювання вимкнено);
   ERRORS — коло лише з помилками (не та швидкість, переплутані CANH/CANL або на шині один передавач і ніхто не
   підтверджує кадри — роз'єм FMS без іншого пристрою). */
typedef enum { RC_AB_TRY = 0, RC_AB_LOCKED = 1, RC_AB_SILENT = 2, RC_AB_ERRORS = 3 } rc_ab_state_t;
typedef struct {
  const uint32_t *rates; int n, idx; rc_ab_state_t st;
  uint32_t t0, f0, e0;            /* початок спроби: час, лічильники кадрів і помилок шини */
  uint32_t window_ms; uint32_t round_frames, round_errors; uint32_t last_frame_ms, last_f;
} rc_autobaud_t;
void rc_ab_init(rc_autobaud_t *a, const uint32_t *rates, int n, uint32_t now_ms);
/* Викликати ~10 разів на секунду з наростаючими лічильниками контролера. Повертає 1, якщо треба переналаштувати контролер на a->rates[a->idx]. */
int  rc_ab_tick(rc_autobaud_t *a, uint32_t now_ms, uint32_t frames_total, uint32_t errors_total);
/* шина жива: швидкість знайдено й останній кадр не давніше за quiet_ms */
int  rc_ab_alive(const rc_autobaud_t *a, uint32_t now_ms, uint32_t quiet_ms);

/* ---------- пакети Bluetooth LE (усі числа — молодшим байтом уперед), докладно — firmware/PROTOCOL.md ----------
   Заголовок кожного пакета: [тип u8][номер u8][t0 u32 — мс від увімкнення модуля]; номер — окремий лічильник для кожного типу. */
enum { RC_PKT_CAN = 1, RC_PKT_IMU = 2, RC_PKT_STAT = 3, RC_PKT_INFO = 4, RC_PKT_WIFI = 5, RC_PKT_OTA = 6 };
#define RC_PKT_HDR 6
#define RC_PKT_MAX 244              /* найбільший пакет: MTU 247 − 3 (оболонка просить MTU 247) */
#define RC_STAT_LEN 38
#define RC_IMU_LEN 42
#define RC_INFO_LEN 36
#define RC_OTA_LEN 16
typedef struct { uint8_t *buf; size_t cap, len; uint32_t t_prev; int n; } rc_pkt_t;
void   rc_pkt_begin(rc_pkt_t *p, uint8_t *buf, size_t cap, uint8_t type, uint8_t seq, uint32_t t0_ms);
/* запис CAN: [dt u8 — мс від попереднього запису, 255 = «255 і більше»][id u32, біт 31 — 29-бітний][dlc u8][дані dlc] */
int    rc_pkt_can_add(rc_pkt_t *p, const rc_frame_t *fr);       /* 0 — не влізло: відправити пакет і почати новий */

/* можливості модуля (біти caps) */
enum { RC_CAP_CAN = 1, RC_CAP_IMU = 2, RC_CAP_VBAT = 4, RC_CAP_WIFI = 8, RC_CAP_SD = 16, RC_CAP_GPS = 32, RC_CAP_TXWIRE = 64, RC_CAP_OTA = 128 };
/* прапорці стану (STAT.flags) */
enum { RC_FL_DEMO = 1, RC_FL_ACK = 2, RC_FL_USB = 4, RC_FL_CHARGING = 8, RC_FL_SIM = 16, RC_FL_OTA = 32, RC_FL_WIFI = 64, RC_FL_SYS24 = 128 };

/* STAT — раз на секунду */
typedef struct {
  uint16_t caps; uint8_t can_state; uint16_t bitrate_k; uint16_t vbat_mv;
  uint32_t rx, passed, bus_err, rx_missed;
  uint8_t flags, reset; uint16_t heap_kb, ble_drop, sleep_s; uint8_t filter_mode;
} rc_stat_t;
size_t rc_stat_pack(uint8_t *buf, size_t cap, uint8_t seq, uint32_t t0, const rc_stat_t *s);

/* INFO — читається один раз після підключення */
typedef struct { uint8_t proto, hw, fw[3]; uint32_t git; uint16_t caps_built; uint8_t imu_who, role, ack_allowed; char name[16]; } rc_info_t;
size_t rc_info_pack(uint8_t *buf, size_t cap, uint32_t t0, const rc_info_t *s);

/* ---------- датчик руху (MPU-6050 / MPU-6500 і їхні клони) ---------- */
typedef struct { float a[3]; float w[3]; float temp_c; } rc_imu_sample_t;
/* назва за регістром WHO_AM_I (0x75); NULL — невідомий чип */
const char *rc_imu_name(uint8_t whoami);
/* 14 байтів з регістра 0x3B (ACCEL_XOUT_H … GYRO_ZOUT_L, старшим байтом уперед) → м/с², рад/с, °C */
void rc_mpu_parse(const uint8_t raw[14], uint8_t whoami, int accel_fs_g, int gyro_fs_dps, rc_imu_sample_t *out);

/* Секундна зведена датчика — те саме, що оболонка дає з телефона в події sens (NavService.kt): середнє прискорення й
   розкид по осях, середня кутова швидкість по осях, пік повороту, накопичений курс за годинниковою стрілкою (дивлячись згори). */
typedef struct {
  float sa[3], sa2[3], sw[3]; float dt, wp, temp; uint32_t n;
  float g[3]; int g_ok;             /* напрямок «угору» (повільний фільтр прискорення) */
  double yaw_cw;                    /* градуси, накопичується весь час роботи */
} rc_imu_acc_t;
void   rc_imu_init(rc_imu_acc_t *s);
void   rc_imu_add(rc_imu_acc_t *s, const rc_imu_sample_t *x, float dt_s);
/* IMU: [dt_ms u16][n u16][a x,y,z i16 мм/с²][sd x,y,z u16 мм/с²][w x,y,z i32 мкрад/с][wp u16 мрад/с][yaw i32 соті градуса][temp i16 соті °C].
   Після пакування секундні суми обнуляються (курс — ні). */
size_t rc_imu_pack(uint8_t *buf, size_t cap, uint8_t seq, uint32_t t0, rc_imu_acc_t *s);

/* ---------- живлення: вольтметр бортмережі (дільник 1:11) ---------- */
typedef struct { uint8_t present, sys24, charging, low; } rc_power_t;
void rc_power_eval(uint16_t vbat_mv, rc_power_t *p);   /* present — понад 6 В (від USB тут ~0 В) */

/* ---------- сон: 20 хв немає шини, зарядки й телефона — глибокий сон ----------
   Повертає секунди до сну (0 — спати зараз) або -1 — сон не загрожує (живлення лише від USB, телефон чи шина є). */
#define RC_SLEEP_MS (20UL * 60UL * 1000UL)
typedef struct { uint32_t quiet_since; uint32_t quiet_ms; } rc_sleep_t;
void rc_sleep_init(rc_sleep_t *s, uint32_t now_ms, uint32_t quiet_ms);
long rc_sleep_tick(rc_sleep_t *s, uint32_t now_ms, int bus_alive, int charging, int phone, int vbat_present);

/* ---------- команди CTRL (телефон → модуль) ---------- */
enum { RC_CMD_FILTER = 1, RC_CMD_OTA_BEGIN = 2, RC_CMD_OTA_END = 3, RC_CMD_RESTART = 4, RC_CMD_DEMO = 5, RC_CMD_WIFI = 6, RC_CMD_ACK = 7, RC_CMD_OTA_ABORT = 8 };
typedef struct { uint8_t id; uint8_t arg; uint32_t size; } rc_cmd_t;
int rc_ctrl_parse(const uint8_t *v, size_t n, rc_cmd_t *out);  /* 1 — команда зрозуміла */

/* ---------- оновлення по повітрю: шматки [зміщення u32][дані], по черзі ---------- */
enum { RC_OTA_IDLE = 0, RC_OTA_RECV = 1, RC_OTA_DONE = 2, RC_OTA_ERR = 3 };
enum { RC_OTAE_NONE = 0, RC_OTAE_NOKEY = 1, RC_OTAE_SIZE = 2, RC_OTAE_ORDER = 3, RC_OTAE_WRITE = 4, RC_OTAE_VERIFY = 5, RC_OTAE_STATE = 6, RC_OTAE_SHORT = 7 };
typedef struct { uint32_t size, got; uint8_t state, err; } rc_ota_t;
int    rc_ota_begin(rc_ota_t *o, uint32_t size, uint32_t max_size, int key_present);
/* 1 — шматок по черзі: data і len треба записати; 0 — помилка (o->err) */
int    rc_ota_chunk(rc_ota_t *o, const uint8_t *v, size_t n, const uint8_t **data, size_t *len);
int    rc_ota_finish(rc_ota_t *o, int verify_ok);          /* 1 — образ увесь і підпис зійшовся */
size_t rc_ota_pack(uint8_t *buf, size_t cap, uint8_t seq, uint32_t t0, const rc_ota_t *o);

/* ---------- скан Wi-Fi (модуль у прикурювач): [скан u8][прапорці u8: біт 0 — остання частина] + записи [bssid 6][rssi i8][канал u8] ---------- */
void rc_wifi_begin(rc_pkt_t *p, uint8_t *buf, size_t cap, uint8_t seq, uint32_t t0, uint8_t scan_id);
int  rc_wifi_add(rc_pkt_t *p, const uint8_t bssid[6], int8_t rssi, uint8_t ch);
void rc_wifi_last(rc_pkt_t *p);

/* ---------- що чути на шині: PGN × адреса × скільки разів (для журналу першої поїздки, консоль USB) ---------- */
#define RC_STATS_N 64
typedef struct { uint32_t pgn; uint8_t sa; uint32_t n, first_ms, last_ms; } rc_stat_row_t;
typedef struct { rc_stat_row_t r[RC_STATS_N]; int n; uint32_t over; } rc_busstats_t;
void rc_bs_init(rc_busstats_t *b);
void rc_bs_add(rc_busstats_t *b, const rc_frame_t *f);
/* середній період, мс (0 — замало даних) */
uint32_t rc_bs_period(const rc_stat_row_t *r);

#ifdef __cplusplus
}
#endif
#endif
