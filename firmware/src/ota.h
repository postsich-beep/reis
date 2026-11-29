// Оновлення прошивки по повітрю (з телефона по Bluetooth): два слоти, підпис образа, відкат, якщо нова прошивка не
// запрацювала. Перша прошивка — по Type-C із браузера (firmware/README.md).
#pragma once
#include <stdint.h>
#include <stddef.h>
#include "reis_core.h"

namespace ota {
bool keyPresent();
bool begin(uint32_t size);                 // CTRL 0x02
bool chunk(const uint8_t *v, size_t n);    // характеристика OTA: [зміщення u32][дані]
bool finish();                             // CTRL 0x03: перевірка підпису; true — можна перезапускатись у новий образ
void abort();                              // CTRL 0x08 або розрив зв'язку
const rc_ota_t &state();
// Нова прошивка щойно встала: «добра» вона, лише коли хвилину пропрацювала нормально — тоді скасовуємо відкат.
void confirmIfHealthy(uint32_t uptime_ms, bool healthy);
}
