// НЕ перевірено на залізі — лише збирається.
#include <Arduino.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include "board.h"
#include "ota.h"
#include "ota_key.h"

// Ядро Arduino саме позначає прошивку «доброю» одразу після старту — тоді відкату не буде ніколи. Беремо це на себе
// (confirmIfHealthy): якщо нова прошивка впала чи зависла до кінця першої хвилини, завантажувач поверне попередню.
extern "C" bool verifyRollbackLater() { return true; }

namespace ota {
static rc_ota_t st = {};
static bool confirmed = false;
#if REIS_OTA_KEY_SET && defined(UPDATE_SIGN)
static UpdaterECDSAVerifier *verifier = nullptr;
#endif

bool keyPresent() {
#if REIS_OTA_KEY_SET && defined(UPDATE_SIGN)
  return true;
#else
  return false;
#endif
}
bool begin(uint32_t size) {
  if (st.state == RC_OTA_RECV) Update.abort();
  if (!rc_ota_begin(&st, size, REIS_OTA_SLOT_MAX, keyPresent())) return false;
#if REIS_OTA_KEY_SET && defined(UPDATE_SIGN)
  if (!verifier) verifier = new UpdaterECDSAVerifier(REIS_OTA_PUBKEY, sizeof REIS_OTA_PUBKEY, HASH_SHA256);
  if (!Update.installSignature(verifier)) { st.state = RC_OTA_ERR; st.err = RC_OTAE_NOKEY; return false; }
#endif
  if (!Update.begin(size)) { st.state = RC_OTA_ERR; st.err = RC_OTAE_SIZE; return false; }
  return true;
}
bool chunk(const uint8_t *v, size_t n) {
  const uint8_t *d; size_t len;
  if (!rc_ota_chunk(&st, v, n, &d, &len)) { if (Update.isRunning()) Update.abort(); return false; }
  if (Update.write((uint8_t *)d, len) != len) { st.state = RC_OTA_ERR; st.err = RC_OTAE_WRITE; Update.abort(); return false; }
  return true;
}
bool finish() {
  // Update.end(true) рахує SHA-256 і перевіряє підпис в останніх 512 байтах (UPDATE_SIGN); не зійшлося — слот не вмикається
  const bool ok = st.state == RC_OTA_RECV && st.got == st.size && Update.end(true);
  if (!ok && Update.isRunning()) Update.abort();
  return rc_ota_finish(&st, ok);
}
void abort() { if (Update.isRunning()) Update.abort(); if (st.state == RC_OTA_RECV) { st.state = RC_OTA_IDLE; st.got = 0; } }
const rc_ota_t &state() { return st; }
void confirmIfHealthy(uint32_t uptime_ms, bool healthy) {
  if (confirmed || uptime_ms < 60000 || !healthy) return;
  esp_ota_img_states_t s;
  if (esp_ota_get_state_partition(esp_ota_get_running_partition(), &s) == ESP_OK && s == ESP_OTA_IMG_PENDING_VERIFY) esp_ota_mark_app_valid_cancel_rollback();
  confirmed = true;
}
}  // namespace ota
