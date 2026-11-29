// Залізний шар. НЕ перевірено на залізі — лише збирається (firmware/BENCH.md — порядок перевірки на столі).
#include <Arduino.h>
#include <Wire.h>
#include <esp_sleep.h>
#include <esp_system.h>
#include <driver/rtc_io.h>
extern "C" {
#include "esp_twai.h"
#include "esp_twai_onchip.h"
}
#include "hw.h"

namespace hw {

static twai_node_handle_t node = nullptr;
static QueueHandle_t rxq = nullptr;
static volatile uint32_t cRx = 0, cMissed = 0, cForm = 0, cStuff = 0, cAck = 0, cBit = 0, cOther = 0;

static bool IRAM_ATTR onRx(twai_node_handle_t h, const twai_rx_done_event_data_t *, void *) {
  uint8_t buf[8]; twai_frame_t f = {}; f.buffer = buf; f.buffer_len = sizeof buf; BaseType_t hp = pdFALSE;
  if (twai_node_receive_from_isr(h, &f) == ESP_OK) {
    rc_frame_t r; r.id = f.header.id; r.ext = f.header.ide; r.dlc = (uint8_t)(f.header.dlc > 8 ? 8 : f.header.dlc);
    r.t_ms = (uint32_t)(esp_timer_get_time() / 1000); memcpy(r.d, buf, 8); cRx = cRx + 1;
    if (xQueueSendFromISR(rxq, &r, &hp) != pdTRUE) cMissed = cMissed + 1;
  }
  return hp == pdTRUE;
}
static bool IRAM_ATTR onErr(twai_node_handle_t, const twai_error_event_data_t *e, void *) {
  if (e->err_flags.form_err) cForm = cForm + 1; else if (e->err_flags.stuff_err) cStuff = cStuff + 1; else if (e->err_flags.ack_err) cAck = cAck + 1; else if (e->err_flags.bit_err) cBit = cBit + 1; else cOther = cOther + 1;
  return false;
}

void canClose() { if (node) { twai_node_disable(node); twai_node_delete(node); node = nullptr; } }

bool canOpen(uint32_t bitrate, bool ack) {
  if (!rxq) rxq = xQueueCreate(256, sizeof(rc_frame_t));
  canClose();
  twai_onchip_node_config_t cfg = {};
  cfg.io_cfg.rx = (gpio_num_t)PIN_CAN_RX; cfg.io_cfg.quanta_clk_out = (gpio_num_t)-1; cfg.io_cfg.bus_off_indicator = (gpio_num_t)-1;
  cfg.bit_timing.bitrate = bitrate; cfg.bit_timing.sp_permill = 875;            // J1939: точка вибірки 87,5 %
  cfg.tx_queue_depth = 1; cfg.fail_retry_cnt = 0;
#if REIS_ROLE_SIM
  cfg.io_cfg.tx = (gpio_num_t)PIN_CAN_TX;
  cfg.tx_queue_depth = 64;
  // імітатор на столі (крок 3 у BENCH.md): ack = false — передає, не чекаючи підтвердження (self test);
  // ack = true — як справжній блок машини: чекає підтвердження, без нього шле кадр знову (це і є «FMS без другого пристрою»)
  cfg.flags.enable_self_test = ack ? 0 : 1;
#elif REIS_ACK_ALLOWED
  cfg.io_cfg.tx = (gpio_num_t)PIN_CAN_TX;     // варіант плати з проводом TX: підтверджувати кадри лише за командою
  cfg.flags.enable_listen_only = ack ? 0 : 1;
#else
  (void)ack;
  // Звичайна збірка: ніжку TX контролеру не віддаємо взагалі (драйвер вимагає номер — даємо ту саму, на якій висить
  // CTX, але контролер у режимі «лише слухати» на неї нічого не виводить). У донглі для фури провід TX не припаяний.
  cfg.io_cfg.tx = (gpio_num_t)PIN_CAN_TX;
  cfg.flags.enable_listen_only = 1;
#endif
  if (twai_new_node_onchip(&cfg, &node) != ESP_OK) { node = nullptr; return false; }
  twai_event_callbacks_t cbs = {}; cbs.on_rx_done = onRx; cbs.on_error = onErr;
  twai_node_register_event_callbacks(node, &cbs, nullptr);
  return twai_node_enable(node) == ESP_OK;
}

bool canPop(rc_frame_t *f) { return rxq && xQueueReceive(rxq, f, 0) == pdTRUE; }
CanCounters canCounters() { return { cRx, cMissed, cForm + cStuff + cAck + cBit + cOther, cForm, cStuff, cAck, cBit, cOther }; }
int canErrState() {
  if (!node) return 0;
  twai_node_status_t st = {}; if (twai_node_get_info(node, &st, nullptr) != ESP_OK) return 0;
  switch (st.state) { case TWAI_ERROR_ACTIVE: return 0; case TWAI_ERROR_WARNING: return 1; case TWAI_ERROR_PASSIVE: return 2; default: return 3; }
}
#if REIS_ROLE_SIM
bool canSend(const rc_frame_t *f) {
  if (!node) return false;
  static uint8_t ring[64][8]; static uint8_t ri = 0;         // буфер має жити, доки кадр у черзі передачі
  uint8_t *d = ring[ri++ & 63]; memcpy(d, f->d, 8);
  twai_frame_t t = {}; t.header.id = f->id; t.header.ide = f->ext; t.header.dlc = f->dlc; t.buffer = d; t.buffer_len = f->dlc;
  return twai_node_transmit(node, &t, 0) == ESP_OK;
}
#endif

// ---- датчик руху (MPU-6050 / MPU-6500 і клони) ----
static uint8_t imuA = 0, imuW = 0x68;
static bool i2cWrite(uint8_t a, uint8_t reg, uint8_t v) { Wire.beginTransmission(a); Wire.write(reg); Wire.write(v); return Wire.endTransmission() == 0; }
static bool i2cRead(uint8_t a, uint8_t reg, uint8_t *b, size_t n) {
  Wire.beginTransmission(a); Wire.write(reg); if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(a, (uint8_t)n) != n) return false;
  for (size_t i = 0; i < n; i++) b[i] = (uint8_t)Wire.read();
  return true;
}
bool imuDetect(uint8_t *addr, uint8_t *who) {
  Wire.begin(PIN_SDA, PIN_SCL, I2C_HZ); Wire.setTimeOut(20);
  for (uint8_t a : { (uint8_t)IMU_ADDR_A, (uint8_t)IMU_ADDR_B }) {
    Wire.beginTransmission(a); if (Wire.endTransmission() != 0) continue;
    uint8_t w = 0xFF; if (!i2cRead(a, 0x75, &w, 1)) continue;                  // WHO_AM_I: MPU-6050 0x68, MPU-6500 0x70, клони — інше
    // невідомий WHO_AM_I не відкидаємо: у клонів GY-521 буває що завгодно; перевіряємо, що відповідають регістри даних
    i2cWrite(a, 0x6B, 0x80); delay(50);                                         // скидання
    i2cWrite(a, 0x6B, 0x01);                                                    // прокинутись, такт від гіроскопа X
    i2cWrite(a, 0x1A, 0x03);                                                    // фільтр ≈44 Гц
    i2cWrite(a, 0x19, 0x04);                                                    // 200 вимірювань/с
    i2cWrite(a, 0x1B, 0x08);                                                    // гіроскоп ±500 °/с
    i2cWrite(a, 0x1C, 0x08);                                                    // прискорення ±4 g
    uint8_t raw[14]; if (!i2cRead(a, 0x3B, raw, sizeof raw)) continue;
    imuA = a; imuW = w; *addr = a; *who = w; return true;
  }
  return false;
}
bool imuRead(rc_imu_sample_t *s) {
  uint8_t raw[14];
  if (!imuA || !i2cRead(imuA, 0x3B, raw, sizeof raw)) return false;
  rc_mpu_parse(raw, imuW, 4, 500, s); return true;
}

// ---- живлення ----
uint16_t vbatMv() {
  uint32_t s = 0; for (int i = 0; i < 8; i++) s += analogReadMilliVolts(PIN_VBAT);
  const float mv = (float)s / 8.0f * VBAT_DIV; return (uint16_t)(mv > 65535.0f ? 65535.0f : mv);
}
void sleepNow(uint32_t timer_s) {
  canClose();
  // будить перший домінантний біт на шині (CRX опускається в нуль); без модуля CAN ніжку тримає підтяжка
  rtc_gpio_pullup_en((gpio_num_t)PIN_CAN_RX); rtc_gpio_pulldown_dis((gpio_num_t)PIN_CAN_RX);
  esp_sleep_enable_ext1_wakeup_io(1ULL << PIN_CAN_RX, ESP_EXT1_WAKEUP_ANY_LOW);
  if (timer_s) esp_sleep_enable_timer_wakeup((uint64_t)timer_s * 1000000ULL);
  Serial.flush();
  esp_deep_sleep_start();
}
uint8_t resetCode() { return (uint8_t)esp_reset_reason(); }
const char *resetReason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "живлення"; case ESP_RST_SW: return "перезапуск"; case ESP_RST_PANIC: return "збій";
    case ESP_RST_INT_WDT: case ESP_RST_TASK_WDT: case ESP_RST_WDT: return "сторож"; case ESP_RST_DEEPSLEEP: return "після сну";
    case ESP_RST_BROWNOUT: return "просіла напруга"; default: return "інше";
  }
}
}  // namespace hw
