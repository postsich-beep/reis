// Bluetooth LE на NimBLE (ESP-IDF). НЕ перевірено на залізі — лише збирається.
#include <Arduino.h>
#include <string.h>
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include "ble.h"

namespace ble {

// 7e15000N-9d1b-4b6a-9f7e-52656973a001 («52656973» — «Reis»); у NimBLE байти UUID ідуть молодшим уперед
#define REIS_UUID(n) BLE_UUID128_INIT(0x01, 0xa0, 0x73, 0x69, 0x65, 0x52, 0x7e, 0x9f, 0x6a, 0x4b, 0x1b, 0x9d, (n), 0x00, 0x15, 0x7e)
static const ble_uuid128_t U_SVC = REIS_UUID(0x01);
static const ble_uuid128_t U_CHR[NCHR] = { REIS_UUID(0x02), REIS_UUID(0x03), REIS_UUID(0x04), REIS_UUID(0x05), REIS_UUID(0x06), REIS_UUID(0x07), REIS_UUID(0x08) };
static const uint16_t FLAGS[NCHR] = {
  BLE_GATT_CHR_F_READ,                              // INFO
  BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY,      // STAT
  BLE_GATT_CHR_F_NOTIFY,                            // CAN
  BLE_GATT_CHR_F_NOTIFY,                            // IMU
  BLE_GATT_CHR_F_NOTIFY,                            // WIFI
  BLE_GATT_CHR_F_WRITE,                             // CTRL
  BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP | BLE_GATT_CHR_F_NOTIFY,   // OTA: шматки й стан
};

static uint16_t hVal[NCHR];
static struct ble_gatt_chr_def chrs[NCHR + 1];
static struct ble_gatt_svc_def svcs[2];
static volatile uint16_t conn = BLE_HS_CONN_HANDLE_NONE;
static volatile uint16_t mtu = 23;
static volatile bool sub[NCHR];
static uint8_t own = BLE_OWN_ADDR_PUBLIC;
static char devName[20];
static QueueHandle_t q = nullptr;
static volatile uint32_t nDrop = 0;
static uint8_t val[2][RC_INFO_LEN > RC_STAT_LEN ? RC_INFO_LEN : RC_STAT_LEN]; static uint16_t valLen[2];
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

static void advertise();

static int access(uint16_t, uint16_t, struct ble_gatt_access_ctxt *ctxt, void *arg) {
  const int i = (int)(intptr_t)arg;
  if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
    if (i > STAT) return BLE_ATT_ERR_READ_NOT_PERMITTED;
    uint8_t tmp[sizeof val[0]]; uint16_t n;
    portENTER_CRITICAL(&mux); n = valLen[i]; memcpy(tmp, val[i], n); portEXIT_CRITICAL(&mux);
    return os_mbuf_append(ctxt->om, tmp, n) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
  }
  if (ctxt->op == BLE_GATT_ACCESS_OP_WRITE_CHR) {
    if (i != CTRL && i != OTA) return BLE_ATT_ERR_WRITE_NOT_PERMITTED;
    Msg m; m.chr = (uint8_t)i; uint16_t n = OS_MBUF_PKTLEN(ctxt->om);
    if (n > sizeof m.d) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    if (ble_hs_mbuf_to_flat(ctxt->om, m.d, sizeof m.d, &n) != 0) return BLE_ATT_ERR_UNLIKELY;
    m.len = n;
    if (xQueueSend(q, &m, 0) != pdTRUE) { nDrop = nDrop + 1; return BLE_ATT_ERR_INSUFFICIENT_RES; }
    return 0;
  }
  return BLE_ATT_ERR_UNLIKELY;
}

static int gapEvent(struct ble_gap_event *ev, void *) {
  switch (ev->type) {
    case BLE_GAP_EVENT_CONNECT:
      if (ev->connect.status == 0) { conn = ev->connect.conn_handle; mtu = 23; } else advertise();
      break;
    case BLE_GAP_EVENT_DISCONNECT:
      conn = BLE_HS_CONN_HANDLE_NONE; for (int i = 0; i < NCHR; i++) sub[i] = false; advertise();
      break;
    case BLE_GAP_EVENT_SUBSCRIBE:
      for (int i = 0; i < NCHR; i++) if (ev->subscribe.attr_handle == hVal[i]) sub[i] = ev->subscribe.cur_notify;
      break;
    case BLE_GAP_EVENT_MTU: mtu = ev->mtu.value; break;
    case BLE_GAP_EVENT_ADV_COMPLETE: advertise(); break;
    default: break;
  }
  return 0;
}

// реклама: у пакеті — служба «Рейс» (телефон шукає саме її), у відповіді на запит — назва «Reis-XXXXXX»
static void advertise() {
  if (conn != BLE_HS_CONN_HANDLE_NONE) return;
  struct ble_hs_adv_fields f; memset(&f, 0, sizeof f);
  f.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP; f.uuids128 = &U_SVC; f.num_uuids128 = 1; f.uuids128_is_complete = 1;
  if (ble_gap_adv_set_fields(&f) != 0) return;
  struct ble_hs_adv_fields r; memset(&r, 0, sizeof r);
  r.name = (const uint8_t *)devName; r.name_len = (uint8_t)strlen(devName); r.name_is_complete = 1; r.tx_pwr_lvl_is_present = 1; r.tx_pwr_lvl = BLE_HS_ADV_TX_PWR_LVL_AUTO;
  ble_gap_adv_rsp_set_fields(&r);
  struct ble_gap_adv_params p; memset(&p, 0, sizeof p);
  p.conn_mode = BLE_GAP_CONN_MODE_UND; p.disc_mode = BLE_GAP_DISC_MODE_GEN; p.itvl_min = 160; p.itvl_max = 320;   // 100…200 мс
  ble_gap_adv_start(own, NULL, BLE_HS_FOREVER, &p, gapEvent, NULL);
}
static void onSync() { ble_hs_util_ensure_addr(0); ble_hs_id_infer_auto(0, &own); advertise(); }
static void onReset(int) {}
static void hostTask(void *) { nimble_port_run(); nimble_port_freertos_deinit(); }

bool begin(const char *name) {
  strncpy(devName, name, sizeof devName - 1);
  if (!q) q = xQueueCreate(24, sizeof(Msg));
  if (nimble_port_init() != ESP_OK) return false;
  ble_hs_cfg.sync_cb = onSync; ble_hs_cfg.reset_cb = onReset;
  ble_svc_gap_init(); ble_svc_gatt_init();
  memset(chrs, 0, sizeof chrs); memset(svcs, 0, sizeof svcs);
  for (int i = 0; i < NCHR; i++) { chrs[i].uuid = &U_CHR[i].u; chrs[i].access_cb = access; chrs[i].arg = (void *)(intptr_t)i; chrs[i].flags = FLAGS[i]; chrs[i].val_handle = &hVal[i]; }
  svcs[0].type = BLE_GATT_SVC_TYPE_PRIMARY; svcs[0].uuid = &U_SVC.u; svcs[0].characteristics = chrs;
  if (ble_gatts_count_cfg(svcs) != 0 || ble_gatts_add_svcs(svcs) != 0) return false;
  ble_svc_gap_device_name_set(devName);
  ble_att_set_preferred_mtu(247);
  nimble_port_freertos_init(hostTask);
  return true;
}
bool connected() { return conn != BLE_HS_CONN_HANDLE_NONE; }
uint16_t payloadMax() { const uint16_t m = mtu > 3 ? mtu - 3 : 20; return m > RC_PKT_MAX ? RC_PKT_MAX : m; }
bool subscribed(Chr c) { return connected() && sub[c]; }
bool notify(Chr c, const uint8_t *b, size_t n) {
  const uint16_t h = conn; if (h == BLE_HS_CONN_HANDLE_NONE || !sub[c]) return false;
  struct os_mbuf *om = ble_hs_mbuf_from_flat(b, (uint16_t)n); if (!om) { nDrop = nDrop + 1; return false; }
  if (ble_gatts_notify_custom(h, hVal[c], om) != 0) { nDrop = nDrop + 1; return false; }
  return true;
}
void setValue(Chr c, const uint8_t *b, size_t n) {
  if (c > STAT) return;
  if (n > sizeof val[0]) n = sizeof val[0];
  portENTER_CRITICAL(&mux); memcpy(val[c], b, n); valLen[c] = (uint16_t)n; portEXIT_CRITICAL(&mux);
}
bool pop(Msg *m) { return q && xQueueReceive(q, m, 0) == pdTRUE; }
uint32_t drops() { return nDrop; }
void disconnect() { const uint16_t h = conn; if (h != BLE_HS_CONN_HANDLE_NONE) ble_gap_terminate(h, BLE_ERR_REM_USER_CONN_TERM); }
}  // namespace ble
