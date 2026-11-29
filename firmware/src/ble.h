// Bluetooth LE на NimBLE напряму (API ESP-IDF; у Arduino-ESP32 4.x старого BLEDevice.h немає).
// Одна служба «Рейс», сім характеристик — опис у firmware/PROTOCOL.md.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include "reis_core.h"

namespace ble {
enum Chr : uint8_t { INFO = 0, STAT, CAN, IMU, WIFI, CTRL, OTA, NCHR };
struct Msg { uint8_t chr; uint16_t len; uint8_t d[RC_PKT_MAX + 8]; };   // запис від телефона (CTRL або OTA)

bool begin(const char *name);                 // запуск стека й реклама
bool connected();
uint16_t payloadMax();                        // скільки байтів влазить в одне сповіщення (MTU − 3, не більше RC_PKT_MAX)
bool subscribed(Chr c);
bool notify(Chr c, const uint8_t *b, size_t n);
void setValue(Chr c, const uint8_t *b, size_t n);   // значення для читання (INFO, STAT)
bool pop(Msg *m);                             // наступний запис від телефона (обробляє головний цикл)
uint32_t drops();                             // сповіщень, які не вдалося відправити (немає буферів), і записів, що не влізли в чергу
void disconnect();
}
