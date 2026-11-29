#include "reis_sim.h"
#include <string.h>
#include <math.h>
static void p16(uint8_t *d, int i, double v) { long x = lround(v); if (x < 0) x = 0; if (x > 0xFAFF) x = 0xFAFF; d[i] = (uint8_t)x; d[i + 1] = (uint8_t)(x >> 8); }
static void p32(uint8_t *d, int i, double v) { unsigned long x = (unsigned long)llround(v); d[i] = (uint8_t)x; d[i + 1] = (uint8_t)(x >> 8); d[i + 2] = (uint8_t)(x >> 16); d[i + 3] = (uint8_t)(x >> 24); }
static uint8_t p8(double v) { long x = lround(v); if (x < 0) x = 0; if (x > 0xFA) x = 0xFA; return (uint8_t)x; }
typedef struct { uint32_t id; uint16_t period; } msg_t;
/* пріоритет · PGN · адреса джерела: двигун 00, коробка 03, гальма 0B, панель приладів 17, тахограф EE */
static const msg_t M[] = {
  { 0x18FEF100, 100 }, { 0x0CFE6CEE, 50 }, { 0x0CF00400, 20 }, { 0x18F00503, 100 }, { 0x18FEC1EE, 1000 }, { 0x18F0090B, 10 },
  { 0x18F0010B, 100 }, { 0x18FEBF0B, 100 }, { 0x0CF00300, 50 }, { 0x18FEF200, 100 }, { 0x18FEFC17, 1000 }, { 0x18FE5600, 1000 },
  { 0x18FEE900, 1000 }, { 0x18FEEE00, 1000 }, { 0x18FEF500, 1000 }, { 0x18FEF700, 1000 }, { 0x18FEE500, 1000 },
};
/* сторонні повідомлення: ERC1, TSC1, ETC1, EEC3, IC1, ET2, EFL/P1, DM1, TD, RF … */
static const msg_t NOISE[] = { { 0x18F00010, 100 }, { 0x0C00000B, 10 }, { 0x0CF00203, 10 }, { 0x18FEDF00, 250 }, { 0x18FEF600, 500 }, { 0x18FEEF00, 500 },
  { 0x18FECA00, 1000 }, { 0x18FEE6EE, 1000 }, { 0x18FDC40B, 100 }, { 0x18FE4EEC, 100 }, { 0x18FEC017, 1000 }, { 0x18FEAE30, 1000 }, { 0x0CFDD633, 20 }, { 0x18F0000F, 100 } };
/* друге джерело того самого PGN: CCVS1 від панелі приладів, швидкість на 5 км/год більша (інше округлення / інший датчик) */
static const msg_t DUP[] = { { 0x18FEF117, 100 } };
static void fill(const rc_truck_t *t, uint32_t id, uint8_t *d) {
  memset(d, 0xFF, 8);
  switch (rc_pgn(id)) {
    case 0xFEF1: d[0] = (uint8_t)(0xF3 | ((t->park_on ? 1 : 0) << 2)); p16(d, 1, (t->speed_kmh + (rc_sa(id) == 0x17 ? 5.0 : 0.0)) * 256); d[3] = (uint8_t)(0xFC | (t->cruise_on ? 1 : 0)); break;
    case 0xFE6C: p16(d, 6, t->tacho_kmh * 256); break;
    case 0xF004: p16(d, 3, t->rpm / 0.125); break;
    case 0xF005: d[3] = p8(t->gear + 125); break;
    case 0xFEC1: p32(d, 0, t->dist_km / 0.005); break;
    case 0xF009: p16(d, 0, (t->steer_rad + 31.374) * 1024); p16(d, 3, (t->yaw_rads + 3.92) * 8192); p16(d, 5, (t->lat_ms2 + 15.687) * 2048); d[7] = p8((t->lon_ms2 + 12.5) / 0.1); break;
    case 0xF001: d[0] = (uint8_t)(0xCC | (t->asr_on ? 1 : 0) | ((t->abs_on ? 1 : 0) << 4)); d[1] = p8(t->brake_pct / 0.4); break;
    case 0xFEBF: p16(d, 0, t->axle_kmh * 256); break;
    case 0xF003: d[1] = p8(t->accel_pct / 0.4); break;
    case 0xFEF2: p16(d, 0, t->fuel_lh / 0.05); break;
    case 0xFEFC: d[1] = p8(t->fuel_pct / 0.4); break;
    case 0xFE56: d[0] = p8(t->adblue_pct / 0.4); break;
    case 0xFEE9: p32(d, 4, t->fuel_total_l / 0.5); break;
    case 0xFEEE: d[0] = p8(t->cool_c + 40); break;
    case 0xFEF5: p16(d, 3, (t->amb_c + 273) / 0.03125); break;
    case 0xFEF7: p16(d, 4, t->batt_v / 0.05); break;
    case 0xFEE5: p32(d, 0, t->hours / 0.05); break;
    default: d[0] = (uint8_t)(id >> 8); break;
  }
}
static void run(const rc_truck_t *t, const msg_t *m, int n, uint32_t t_ms, uint32_t dt_ms, uint32_t phase, rc_emit_fn emit, void *ctx) {
  for (uint32_t x = t_ms + 1; x <= t_ms + dt_ms; x++)
    for (int i = 0; i < n; i++) if ((x + (uint32_t)i * 3u + phase) % m[i].period == 0) { rc_frame_t f; f.id = m[i].id; f.ext = 1; f.dlc = 8; f.t_ms = x; fill(t, f.id, f.d); emit(&f, ctx); }
}
void rc_sim_step(const rc_truck_t *t, uint32_t t_ms, uint32_t dt_ms, int flags, rc_emit_fn emit, void *ctx) {
  run(t, M, (int)(sizeof M / sizeof M[0]), t_ms, dt_ms, 0, emit, ctx);
  if (flags & RC_SIM_NOISE) run(t, NOISE, (int)(sizeof NOISE / sizeof NOISE[0]), t_ms, dt_ms, 0, emit, ctx);
  if (flags & RC_SIM_DUPSA) run(t, DUP, 1, t_ms, dt_ms, 50, emit, ctx);
}
void rc_sim_default(rc_truck_t *t) {
  static const rc_truck_t T = { 85.5, 85.25, 85.9, 1350, 281351.280, -0.0889, -0.0028, -0.017, 0.2, 0, 32, 32.6, 66.4, 76, 123456.5, 85, 21, 28.0, 5000, 12, 0, 0, 1, 0 };
  *t = T;
}
void rc_sim_drive(rc_truck_t *t, uint32_t t_ms, uint32_t dt_ms) {
  const double ph = (double)(t_ms % 120000u) / 120000.0 * 6.283185307179586;
  t->speed_kmh = 73.0 + 13.0 * sin(ph); t->tacho_kmh = t->speed_kmh - 0.25; t->axle_kmh = t->speed_kmh + 0.4;
  t->rpm = 1100.0 + 250.0 * sin(ph); t->gear = t->speed_kmh > 70 ? 12 : 11;
  t->dist_km += t->speed_kmh * (double)dt_ms / 3600000.0; t->hours += (double)dt_ms / 3600000.0;
  t->fuel_total_l += t->fuel_lh * (double)dt_ms / 3600000.0;
}
