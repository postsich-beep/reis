/* Симулятор шини фури (J1939): із «стану машини» робить кадри з тими самими кодуваннями, які розшифровує web/js/obd.js.
   Один код для трьох місць: тести на комп'ютері (firmware/test, tests/fw-roundtrip.mjs), друга плата на столі (збірка sim —
   єдина, якій дозволено передавати в шину) і режим «приклад з модуля» всередині звичайної прошивки (кадри йдуть лише в
   телефон, у шину — нічого). */
#ifndef REIS_SIM_H
#define REIS_SIM_H
#include "reis_core.h"
#ifdef __cplusplus
extern "C" {
#endif
typedef struct {
  double speed_kmh, tacho_kmh, axle_kmh, rpm, dist_km, steer_rad, yaw_rads, lat_ms2, lon_ms2;
  double brake_pct, accel_pct, fuel_lh, fuel_pct, adblue_pct, fuel_total_l, cool_c, amb_c, batt_v, hours;
  int gear, abs_on, asr_on, cruise_on, park_on;
} rc_truck_t;
typedef void (*rc_emit_fn)(const rc_frame_t *fr, void *ctx);
enum { RC_SIM_NOISE = 1,          /* сторонні PGN для навантаження (на справжній шині їх більшість) */
       RC_SIM_DUPSA = 2 };        /* CCVS1 ще й від панелі приладів (адреса 0x17) з іншим числом — як на деяких машинах */
/* Усі кадри, що «виходять на шину» за проміжок (t_ms, t_ms + dt_ms]: 17 потрібних PGN зі своїми періодами (+ прапорці). */
void rc_sim_step(const rc_truck_t *t, uint32_t t_ms, uint32_t dt_ms, int flags, rc_emit_fn emit, void *ctx);
/* Типовий стан для прикладу (85,5 км/год, 1350 об/хв …) */
void rc_sim_default(rc_truck_t *t);
/* «Їде»: швидкість плавно змінюється (60…86 км/год за 2 хв), пробіг і моторесурс ростуть — для режиму «приклад з модуля» */
void rc_sim_drive(rc_truck_t *t, uint32_t t_ms, uint32_t dt_ms);
#ifdef __cplusplus
}
#endif
#endif
