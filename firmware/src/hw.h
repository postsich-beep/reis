// Залізний шар: контролер CAN (TWAI), датчик руху по I2C, вольтметр, сон. Карта контактів — лише в board.h.
#pragma once
#include <stdint.h>
#include "board.h"
#include "reis_core.h"

namespace hw {
// ---- шина CAN ----
// Звичайні збірки: контролер завжди «лише слухає» (не підтверджує кадри й не шле кадрів помилки).
// ack = true — лише у варіанті плати з REIS_ACK_ALLOWED (провід TX), лише за командою.
// Збірка sim: ack = true — імітатор чекає підтвердження, як справжній блок машини; false — передає без нього.
bool canOpen(uint32_t bitrate, bool ack);
void canClose();
bool canPop(rc_frame_t *f);                  // наступний прийнятий кадр (з черги, яку наповнює переривання)
struct CanCounters { uint32_t rx, missed, errors, form, stuff, ack, bit, other; };
CanCounters canCounters();
int  canErrState();                          // 0 активний, 1 попередження, 2 пасивний, 3 «від'єднано від шини»
#if REIS_ROLE_SIM
bool canSend(const rc_frame_t *f);           // ЛИШЕ збірка sim (стіл): передати кадр у шину
#endif

// ---- датчик руху ----
bool imuDetect(uint8_t *addr, uint8_t *who);  // шукає 0x68 / 0x69, налаштовує ±4 g, ±500 °/с, фільтр 44 Гц
bool imuRead(rc_imu_sample_t *s);             // одне вимірювання (≈0,4 мс по I2C 400 кГц)

// ---- живлення ----
uint16_t vbatMv();                           // напруга бортмережі, мВ (з дільником); від USB ≈ 0
void sleepNow(uint32_t timer_s);             // глибокий сон; будять перший домінантний біт на CRX або таймер
const char *resetReason();
uint8_t resetCode();
}
