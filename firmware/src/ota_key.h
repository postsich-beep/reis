// Відкритий ключ підпису прошивки для оновлення по повітрю (ECDSA P-256, формат PEM).
// Закритий ключ — ЛИШЕ в секретах GitHub (FW_SIGN_KEY), ніколи в репозиторії. Поки ключа немає, оновлення по повітрю
// вимкнене: модуль відповідає «немає ключа», а прошивку ставлять по Type-C із браузера (firmware/README.md).
//
// Як увімкнути (робить власник репозиторію на своєму комп'ютері, один раз):
//   python <arduino-esp32>/tools/bin_signing.py --generate-key ecdsa-p256 --out reis_fw_private.pem
//   python <arduino-esp32>/tools/bin_signing.py --extract-pubkey reis_fw_private.pem --out public_key.pem
//   вміст reis_fw_private.pem → GitHub → Settings → Secrets → Actions → FW_SIGN_KEY; сам файл сховати офлайн;
//   public_key.h (його робить той самий інструмент) — масив нижче, REIS_OTA_KEY_SET = 1.
// Першу прошивку з ключем ставлять по Type-C; далі образи, підписані цим ключем (firmware.yml), ідуть по повітрю.
#pragma once
#define REIS_OTA_KEY_SET 0
#if REIS_OTA_KEY_SET
static const uint8_t REIS_OTA_PUBKEY[] = { 0x00 };
#endif
