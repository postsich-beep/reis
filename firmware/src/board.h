// ЄДИНЕ місце, де описано плату: версія прошивки, карта контактів (claude/obd-adapter-diy.md) і що на платі МОЖЕ бути.
// Що на платі Є насправді (модуль CAN, датчик руху, вольтметр), прошивка визначає сама під час роботи — тут нічого не вмикати.
// Нова плата — новий блок #if нижче й нове оточення в platformio.ini; решта коду від плати не залежить.
#pragma once

// Версія прошивки. CI бере її звідси для мітки випуску firmware-v<версія> (firmware.yml) — міняти тут і лише тут.
#define REIS_FW_MAJOR 0
#define REIS_FW_MINOR 1
#define REIS_FW_PATCH 0
#define REIS_FW_VERSION "0.1.0"

#define REIS_BOARD_SUPERMINI 1   // ESP32-S3 Super Mini (ESP32-S3FH4R2, 4 МБ флеш, 2 МБ PSRAM): донгл у роз'ємі й модуль у прикурювач
#define REIS_BOARD_DEVKIT16  2   // повнорозмірна ESP32-S3 N16R8 (16 МБ / 8 МБ): стіл, налагодження
#ifndef REIS_BOARD
#define REIS_BOARD REIS_BOARD_SUPERMINI
#endif

// ---- однакове для обох плат ----
#define PIN_CAN_TX   2      // → CTX модуля CAN (синій дріт). У донглі для фури НЕ припаяний: передати в машину фізично нічим
#define PIN_CAN_RX   1      // ← CRX (на модулі підписано CTR), фіолетовий дріт. Ним же будимо модуль зі сну (перший біт на шині)
#define PIN_VBAT     4      // вольтметр бортмережі: дільник 100 кОм / 10 кОм (1:11), ADC1_CH3
#define VBAT_DIV     11.0f  // уточнити калібруванням (firmware/BENCH.md, крок 4) і записати сюди
#define PIN_SDA      8      // GY-521 (MPU-6050) або GY-6500: SDA
#define PIN_SCL      9      //                                 SCL
#define IMU_ADDR_A   0x68   // AD0 на мінусі
#define IMU_ADDR_B   0x69   // AD0 на плюсі
#define I2C_HZ       400000

#if REIS_BOARD == REIS_BOARD_DEVKIT16
#define PIN_SD_CS    10     // microSD (лише варіант 1, ще не використовується)
#define PIN_SD_MOSI  11
#define PIN_SD_CLK   12
#define PIN_SD_MISO  13
#define PIN_GPS_RX   17     // NEO-6M (лише варіант 1, ще не використовується)
#define PIN_GPS_TX   18
#define PIN_LED      38     // RGB-світлодіод DevKitC-1 v1.1
#define REIS_HW_ID   2
#define REIS_HW_NAME "devkit16"
#define REIS_OTA_SLOT_MAX 6553600UL   // default_16MB.csv: слот 6,25 МБ
#else
#define PIN_LED      48     // RGB-світлодіод Super Mini
#define REIS_HW_ID   1
#define REIS_HW_NAME "supermini"
#define REIS_OTA_SLOT_MAX 1966080UL   // min_spiffs.csv: два слоти по 1,875 МБ
#endif
// Не займати: GPIO19/20 (USB), GPIO35–37 на N16R8 (PSRAM).

// ---- можливості, які вмикаються лише явно ----
// Режим «підтверджувати кадри» (ACK) — тільки для окремого варіанта плати з припаяним проводом TX і лише за командою з телефона,
// з відкатом на «лише слухати» при першій помилці. У трьох звичайних збірках (supermini, devkit16, sim) його немає.
#ifndef REIS_ACK_ALLOWED
#define REIS_ACK_ALLOWED 0
#endif
// Роль «імітатор шини» (збірка sim) — єдина, якій дозволено передавати в шину. Лише для стола.
#ifndef REIS_ROLE_SIM
#define REIS_ROLE_SIM 0
#endif

#define REIS_PROTO   1      // версія протоколу Bluetooth (firmware/PROTOCOL.md)
