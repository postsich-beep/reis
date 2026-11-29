package ua.reis.nav

import android.Manifest
import android.annotation.SuppressLint
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/**
 * (оболонка №11) Модуль OBD по Bluetooth LE — «тонка» оболонка: пакети модуля передаємо у веб-частину як є, розбір — там
 * (новий параметр шини додається оновленням інтерфейсу, без нового APK).
 *
 * Як працює (назви й події — за firmware/PROTOCOL.md, розділ «Що бачить веб-частина»):
 *  • modScan — пошук по кнопці «Знайти модуль» (дозвіл і «Увімкнути Bluetooth?» питає MainActivity саме в цю мить
 *    і більше ніде): 12 с шукаємо пристрої, що оголошують службу модуля; подія modScan { state: scan · done · err,
 *    list: [{ id, name, rssi, known }], msg }.
 *  • modConnect(id) — запам'ятовуємо модуль і підключаємось; нічого не питає (без дозволу — err/perm). Зв'язок
 *    (GATT) живе у фоновій службі NavService: тримається з погашеним екраном і сам відновлюється — спершу пряме підключення
 *    з паузами 1–2–5 с, далі «чекати, поки модуль з'явиться» (autoConnect) з перезапуском раз на 10 хв. Вимкнули й увімкнули
 *    Bluetooth — підключаємось знову.
 *  • modForget — забути модуль і відключитись.
 *  • Стан — obdLink { state, dev, addr, msg, code }: none — модуль не вибрано · search — підключаюсь · conn — підключено,
 *    шукаємо служби · ok — підключено, підписались на сповіщення ·
 *    lost — зв'язок перервався, підключаюсь знову (msg lost) · err — не вдалося: msg perm (немає дозволу) · off (Bluetooth
 *    вимкнено) · інакше — текст для водія; code — короткий код (nobt, locoff, noservice, gatt<код>, scan<код>) для журналу.
 *  • Пакети — mod { c, h }: c — назва характеристики (info · stat · can · imu · wifi · ota), h — байти пакета hex-рядком.
 *  • modWrite(hex) — команда в CTRL; modOta(hex) — шматок прошивки в OTA (не більше 16 без відповіді). У шину машини модуль не пише.
 *  • modRecord(on) — запис «усієї шини» у файл прямо зі служби (не через JS): Download/Reis/reis-bus-<дата>.txt.
 *  • Сполучення (bonding) не робимо — відкрите питання PROTOCOL.md.
 */
@SuppressLint("MissingPermission")          // кожен виклик Bluetooth — після перевірки дозволу (canConnect / canScan) і в try
object ModLink {
    private const val TAG = "ReisMod"

    // UUID служби й характеристик — протокол v1, firmware/PROTOCOL.md: 7e15000N-9d1b-4b6a-9f7e-52656973a001 («52656973» — «Reis»).
    val SERVICE: UUID = UUID.fromString("7e150001-9d1b-4b6a-9f7e-52656973a001")
    private val CHARS: Map<UUID, String> = mapOf(
        UUID.fromString("7e150002-9d1b-4b6a-9f7e-52656973a001") to "info",    // читання: версія, плата, що знайдено
        UUID.fromString("7e150003-9d1b-4b6a-9f7e-52656973a001") to "stat",    // сповіщення 1 Гц: шина, напруга, помилки
        UUID.fromString("7e150004-9d1b-4b6a-9f7e-52656973a001") to "can",     // сповіщення: пачка кадрів раз на 100 мс
        UUID.fromString("7e150005-9d1b-4b6a-9f7e-52656973a001") to "imu",     // сповіщення 1 Гц: датчик руху
        UUID.fromString("7e150006-9d1b-4b6a-9f7e-52656973a001") to "wifi",    // сповіщення: скан Wi-Fi (прикурювач)
        UUID.fromString("7e150007-9d1b-4b6a-9f7e-52656973a001") to "ctrl",    // запис: команди модулю
        UUID.fromString("7e150008-9d1b-4b6a-9f7e-52656973a001") to "ota"      // запис / сповіщення: оновлення прошивки
    )
    private val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
    private const val SCAN_MS = 12_000L
    private const val MTU = 247

    private val h = Handler(Looper.getMainLooper())       // свій Handler: усе зі станом — у головному потоці
    private var app: Context? = null
    private var svc: Service? = null
    private var gatt: BluetoothGatt? = null
    private var link = "none"
    private var msg = ""
    private var addr = ""
    private var name = ""
    private var tries = 0
    private var discovering = false
    private var scanCb: ScanCallback? = null
    private var devsAt = 0L
    private val found = LinkedHashMap<String, JSONObject>()
    private val chars = HashMap<String, BluetoothGattCharacteristic>()
    private val ops = ArrayDeque<() -> Boolean>()
    private var opBusy = false
    private var btRx: BroadcastReceiver? = null

    /* ---------- дозволи й адаптер ---------- */
    private fun has(ctx: Context, p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    /** Підключатись до модуля можна (Android 12+ — дозвіл «Пристрої поблизу»; раніше — дозвіл без питання). */
    fun canConnect(ctx: Context) = Build.VERSION.SDK_INT < 31 || has(ctx, Manifest.permission.BLUETOOTH_CONNECT)

    /** Яких дозволів бракує: для підключення, а з scan — ще й для пошуку (Android 8–11 — через дозвіл на місце). */
    fun missingPerms(ctx: Context, scan: Boolean): List<String> {
        val need = ArrayList<String>()
        if (Build.VERSION.SDK_INT >= 31) {
            if (!has(ctx, Manifest.permission.BLUETOOTH_CONNECT)) need.add(Manifest.permission.BLUETOOTH_CONNECT)
            if (scan && !has(ctx, Manifest.permission.BLUETOOTH_SCAN)) need.add(Manifest.permission.BLUETOOTH_SCAN)
        } else if (scan && !has(ctx, Manifest.permission.ACCESS_FINE_LOCATION)) need.add(Manifest.permission.ACCESS_FINE_LOCATION)
        return need
    }

    fun adapter(ctx: Context): BluetoothAdapter? = try {
        if (!ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) null
        else (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter
    } catch (_: Exception) { null }

    fun supported(ctx: Context) = adapter(ctx) != null

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("mod", Context.MODE_PRIVATE)

    /** Модуль вибрано (служба тоді тримає тип connectedDevice). */
    fun remembered(ctx: Context) = !prefs(ctx).getString("addr", "").isNullOrEmpty()

    /* ---------- стан для веб-частини ---------- */
    private fun emit(type: String, o: JSONObject) { MainActivity.instance?.emit(type, o.toString()) }

    private var code = ""

    /** Код → msg для веб-частини: perm, off, lost вона знає сама; решту показує як є — тож решта одразу текстом. */
    private fun msgOf(c: String): String = when {
        c.isEmpty() -> ""
        c == "perm" || c == "off" || c == "lost" -> c
        c == "nobt" -> "У телефоні немає Bluetooth LE — модуль підключити не вийде."
        c == "locoff" -> "Щоб знайти модуль, на цьому телефоні (Android 9–11) увімкніть геолокацію."
        c == "noservice" -> "Цей пристрій — не модуль «Рейсу». Забудьте його й знайдіть модуль ще раз."
        c == "addr" -> "Неправильна адреса модуля — знайдіть його ще раз."
        c.startsWith("gatt") -> "Помилка зв'язку з модулем (код ${c.removePrefix("gatt")}) — підключаюсь знову."
        c.startsWith("scan") -> "Пошук не запустився" + (if (c.length > 4) " (код ${c.removePrefix("scan")})" else "") + " — спробуйте ще раз."
        else -> c
    }

    fun status(): JSONObject = JSONObject().put("state", link).put("dev", name).put("addr", addr).put("msg", msgOf(code)).put("code", code)
        .put("scan", scanCb != null).put("rec", rec != null)

    private fun publish() = emit("obdLink", status())

    private fun setLink(s: String, c: String = "") { link = s; code = c; publish() }

    /** Пошук не вдався (немає дозволу, Bluetooth вимкнено…): лише подія modScan — зв'язку з модулем це не стосується. */
    fun scanFail(c: String) = h.post { emitDevs(true, c) }

    /** Підключитись не вийшло ще до зв'язку (немає дозволу тощо): підключений модуль це не «відключає». */
    fun linkFail(c: String) = h.post { if (link == "ok") { code = c; publish() } else setLink("err", c) }

    /* ---------- пошук ---------- */
    private fun emitDevs(done: Boolean, err: String = "") {
        val list = JSONArray()
        for (o in found.values.sortedByDescending { it.optInt("rssi", -127) }) list.put(o)
        val o = JSONObject().put("state", if (err.isNotEmpty()) "err" else if (done) "done" else "scan").put("list", list)
        if (err.isNotEmpty()) o.put("msg", msgOf(err)).put("code", err)
        emit("modScan", o)
    }

    private fun onFound(r: ScanResult) {
        val a = r.device?.address ?: return
        val nm = r.scanRecord?.deviceName ?: (try { r.device.name } catch (_: Exception) { null }) ?: ""
        found[a] = JSONObject().put("id", a).put("name", nm).put("rssi", r.rssi).put("known", a == addr)
        val now = System.currentTimeMillis()
        if (now - devsAt > 400) { devsAt = now; emitDevs(false) }
    }

    private val scanEnd = Runnable { stopScan() }

    fun scan(ctx: Context) = h.post {
        app = app ?: ctx.applicationContext
        if (missingPerms(ctx, true).isNotEmpty()) { emitDevs(true, "perm"); return@post }
        val ad = adapter(ctx) ?: run { emitDevs(true, "nobt"); return@post }
        if (!ad.isEnabled) { emitDevs(true, "off"); return@post }
        if (Build.VERSION.SDK_INT < 31) {
            // Android 8–11 шукає пристрої лише з увімкненою геолокацією (інакше мовчки нічого не знаходить)
            val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
            val on = try { if (Build.VERSION.SDK_INT >= 28) lm.isLocationEnabled else lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { true }
            if (!on) { emitDevs(true, "locoff"); return@post }
        }
        val sc = ad.bluetoothLeScanner ?: run { emitDevs(true, "off"); return@post }
        stopScan()
        found.clear()
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) { h.post { if (scanCb === this) onFound(result) } }
            override fun onBatchScanResults(results: MutableList<ScanResult>) { h.post { if (scanCb === this) results.forEach { onFound(it) } } }
            override fun onScanFailed(errorCode: Int) { h.post { if (scanCb === this) { scanCb = null; h.removeCallbacks(scanEnd); emitDevs(true, "scan$errorCode") } } }
        }
        try {
            val filters = listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build())
            val st = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
            sc.startScan(filters, st, cb)
        } catch (e: Exception) {
            Log.w(TAG, "scan", e); emitDevs(true, if (e is SecurityException) "perm" else "scan"); return@post
        }
        scanCb = cb
        emitDevs(false)
        h.postDelayed(scanEnd, SCAN_MS)
    }

    /** Зупинити пошук (кнопкою, після вибору модуля чи за 12 с): подія modScan { state: done } зі знайденим. */
    fun stopScan() {
        h.removeCallbacks(scanEnd)
        val cb = scanCb ?: return
        scanCb = null
        try { app?.let { adapter(it)?.bluetoothLeScanner?.stopScan(cb) } } catch (_: Exception) {}
        emitDevs(true)
    }

    /* ---------- підключення ---------- */
    /** Модуль вибрали в списку: запам'ятати й підключитись (якщо служба ще не працює — підключиться, щойно стартує). */
    fun connect(ctx: Context, a: String) {
        // запам'ятати одразу (не в черзі): служба, яку MainActivity запускає слідом, уже бачить вибраний модуль (тип connectedDevice)
        val p = prefs(ctx)
        if (p.getString("addr", "") != a) p.edit().putString("addr", a).putString("name", "").apply()
        h.post { connectNow(ctx, a) }
    }

    private fun connectNow(ctx: Context, a: String) {
        app = app ?: ctx.applicationContext
        val nm = found[a]?.optString("name").orEmpty().ifEmpty { if (a == addr) name else "" }
        prefs(ctx).edit().putString("addr", a).putString("name", nm).apply()
        addr = a; name = nm
        stopScan(); closeGatt(); h.removeCallbacks(reconnect)
        tries = 0
        setLink("search")
        if (svc != null) open(true)
    }

    fun forget(ctx: Context) {
        prefs(ctx).edit().clear().apply()
        h.post { forgetNow(ctx) }
    }

    private fun forgetNow(ctx: Context) {
        if (rec != null) record(ctx, false)
        h.removeCallbacks(reconnect); h.removeCallbacks(watchdog)
        closeGatt()
        addr = ""; name = ""; tries = 0
        setLink("none")
    }

    /** Служба стартувала: підключаємось до запам'ятованого модуля без жодних запитів дозволу. */
    fun attach(s: Service) = h.post {
        if (svc === s) { publish(); return@post }
        svc = s; app = s.applicationContext
        val p = prefs(s)
        addr = p.getString("addr", "").orEmpty(); name = p.getString("name", "").orEmpty()
        watchBt(s)
        if (addr.isEmpty()) { setLink("none"); return@post }
        if (gatt == null) { tries = 0; setLink("search"); open(true) }
    }

    fun detach() = h.post {
        svc?.let { s -> btRx?.let { try { s.unregisterReceiver(it) } catch (_: Exception) {} } }
        btRx = null
        stopScan(); h.removeCallbacks(reconnect); h.removeCallbacks(watchdog)
        app?.let { record(it, false) }
        closeGatt()
        svc = null
        link = if (addr.isEmpty()) "none" else "lost"; code = ""
    }

    private fun watchBt(s: Service) {
        if (btRx != null) return
        val rx = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                when (i.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1)) {
                    BluetoothAdapter.STATE_TURNING_OFF, BluetoothAdapter.STATE_OFF -> h.post {
                        h.removeCallbacks(reconnect); h.removeCallbacks(watchdog); stopScan(); closeGatt()
                        if (addr.isNotEmpty()) setLink("err", "off")
                    }
                    BluetoothAdapter.STATE_ON -> h.post { if (addr.isNotEmpty() && gatt == null && svc != null) { tries = 0; setLink("search"); open(true) } }
                }
            }
        }
        try {
            val f = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
            if (Build.VERSION.SDK_INT >= 33) s.registerReceiver(rx, f, Context.RECEIVER_NOT_EXPORTED) else s.registerReceiver(rx, f)
            btRx = rx
        } catch (e: Exception) { Log.w(TAG, "bt receiver", e) }
    }

    private val reconnect = Runnable { if (gatt == null && addr.isNotEmpty() && svc != null) open(tries <= 3) }

    // пряме підключення Android сам обриває за ~30 с; «чекати модуль» (autoConnect) перезапускаємо раз на 10 хв
    private val watchdog = Runnable {
        if (link != "ok" && gatt != null) { Log.i(TAG, "watchdog: перепідключення"); closeGatt(); retryLater() }
    }

    private fun retryLater() {
        tries++
        val s = longArrayOf(1, 2, 5, 10, 20, 30)[minOf(tries - 1, 5)]
        h.removeCallbacks(reconnect); h.postDelayed(reconnect, s * 1000)
    }

    private fun open(direct: Boolean) {
        val ctx = app ?: return
        if (!canConnect(ctx)) { setLink("err", "perm"); return }
        val ad = adapter(ctx) ?: run { setLink("err", "nobt"); return }
        if (!ad.isEnabled) { setLink("err", "off"); return }            // увімкнуть Bluetooth — підключимось самі (watchBt)
        val dev: BluetoothDevice = try { ad.getRemoteDevice(addr) } catch (_: Exception) { setLink("err", "addr"); return }
        closeGatt()
        discovering = false
        val g = try { dev.connectGatt(ctx, !direct, cb, BluetoothDevice.TRANSPORT_LE) } catch (e: Exception) { Log.w(TAG, "connectGatt", e); null }
        if (g == null) { retryLater(); return }
        gatt = g
        h.removeCallbacks(watchdog); h.postDelayed(watchdog, if (direct) 40_000L else 600_000L)
    }

    private fun closeGatt() {
        otaOut = 0
        val g = gatt ?: return
        gatt = null
        chars.clear(); ops.clear(); opBusy = false; h.removeCallbacks(opTimeout)
        try { g.disconnect() } catch (_: Exception) {}
        try { g.close() } catch (_: Exception) {}
    }

    /* ---------- черга операцій GATT: Android виконує лише одну за раз ---------- */
    private val opTimeout = Runnable { opBusy = false; runOps() }

    /** op повертає true, якщо операцію запущено й треба чекати відповіді. */
    private fun op(o: () -> Boolean) { ops.addLast(o) }

    private fun runOps() {
        while (!opBusy && ops.isNotEmpty()) {
            val o = ops.removeFirst()
            val started = try { o() } catch (e: Exception) { Log.w(TAG, "gatt op", e); false }
            if (started) { opBusy = true; h.removeCallbacks(opTimeout); h.postDelayed(opTimeout, 3000) }
        }
    }

    private fun opDone() { opBusy = false; h.removeCallbacks(opTimeout); runOps() }

    private fun discover(g: BluetoothGatt) {
        if (g !== gatt || discovering) return
        discovering = true
        if (!(try { g.discoverServices() } catch (_: Exception) { false })) { try { g.disconnect() } catch (_: Exception) {} }
    }

    private fun subscribe(g: BluetoothGatt, c: BluetoothGattCharacteristic): Boolean {
        if (!g.setCharacteristicNotification(c, true)) return false
        val d = c.getDescriptor(CCCD) ?: return false
        val v = if (c.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY != 0) BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                else BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
        return if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(d, v) == BluetoothStatusCodes.SUCCESS else oldWriteDescriptor(g, d, v)
    }

    // Android 8–12: значення кладемо в сам дескриптор / характеристику (з Android 13 — параметром)
    @Suppress("DEPRECATION")
    private fun oldWriteDescriptor(g: BluetoothGatt, d: BluetoothGattDescriptor, v: ByteArray): Boolean { d.value = v; return g.writeDescriptor(d) }

    @Suppress("DEPRECATION")
    private fun oldWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, v: ByteArray, type: Int): Boolean { c.writeType = type; c.value = v; return g.writeCharacteristic(c) }

    private fun onConn(g: BluetoothGatt, status: Int, st: Int) {
        if (g !== gatt) { try { g.close() } catch (_: Exception) {}; return }
        if (st == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
            h.removeCallbacks(watchdog)
            setLink("conn")                                                    // підключено, служби ще шукаємо
            // більший пакет — пачка кадрів CAN за 100 мс влазить в одне сповіщення; не відповів телефон — шукаємо служби й так
            val asked = try { g.requestMtu(MTU) } catch (_: Exception) { false }
            if (!asked) discover(g) else h.postDelayed({ discover(g) }, 1500)
            h.postDelayed(watchdog, 20_000L)                                   // служби не знайшлись за 20 с — підключаємось наново
        } else {
            // відключилось: вимкнули модуль, вийшли з машини, телефон «приспав» Bluetooth — відновлюємо самі
            closeGatt()
            if (addr.isNotEmpty() && svc != null) {
                // зв'язок був — «перервався, підключаюсь знову»; не встиг з'явитись — далі «підключаюсь» (з кодом помилки, якщо є)
                val was = link == "ok" || link == "lost" || link == "conn"
                val why = if (code == "noservice") code else if (was) "lost" else if (status != BluetoothGatt.GATT_SUCCESS) "gatt$status" else ""
                setLink(if (was) "lost" else "search", why)
                retryLater()
            }
        }
    }

    private fun onServices(g: BluetoothGatt, status: Int) {
        if (g !== gatt) return
        val s = if (status == BluetoothGatt.GATT_SUCCESS) g.getService(SERVICE) else null
        if (s == null) {
            code = if (status == BluetoothGatt.GATT_SUCCESS) "noservice" else "gatt$status"
            try { g.disconnect() } catch (_: Exception) {}
            return
        }
        chars.clear(); ops.clear(); opBusy = false
        for (c in s.characteristics) CHARS[c.uuid]?.let { chars[it] = c }
        chars["info"]?.let { c -> if (c.properties and BluetoothGattCharacteristic.PROPERTY_READ != 0) op { g.readCharacteristic(c) } }
        for (c in chars.values) if (c.properties and (BluetoothGattCharacteristic.PROPERTY_NOTIFY or BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0) op { subscribe(g, c) }
        op { h.removeCallbacks(watchdog); tries = 0; setLink("ok"); false }
        runOps()
    }

    private fun packet(c: BluetoothGattCharacteristic, v: ByteArray) {
        val nm = CHARS[c.uuid] ?: return
        if (nm == "ota") otaOut = 0                                            // модуль відповів станом оновлення
        emit("mod", JSONObject().put("c", nm).put("h", hex(v)))
        recWrite(nm, v)
    }

    private val cb = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) { h.post { onConn(g, status, newState) } }
        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) { h.post { discover(g) } }
        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) { h.post { onServices(g, status) } }

        // Android 13+: значення приходить параметром; старіші — лише через characteristic.value (тоді викликається інший метод)
        override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
            val v = value.copyOf(); h.post { if (g === gatt) { if (status == BluetoothGatt.GATT_SUCCESS) packet(c, v); opDone() } }
        }
        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) {
            val v = c.value?.copyOf() ?: ByteArray(0)
            h.post { if (g === gatt) { if (status == BluetoothGatt.GATT_SUCCESS) packet(c, v); opDone() } }
        }
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) {
            val v = value.copyOf(); h.post { if (g === gatt) packet(c, v) }
        }
        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            val v = c.value?.copyOf() ?: return
            h.post { if (g === gatt) packet(c, v) }
        }
        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) { h.post { if (g === gatt) opDone() } }
        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) { h.post { if (g === gatt) opDone() } }
    }

    /* OTA: не більше 16 шматків без відповіді модуля (сповіщення ota приходить кожні 4 КБ) — PROTOCOL.md, «Оновлення по повітрю» */
    @Volatile private var otaOut = 0
    private const val OTA_MAX = 16

    fun writeOta(data: ByteArray): Boolean {
        if (otaOut >= OTA_MAX || link != "ok") return false
        otaOut++
        return write("ota", data)
    }

    /** Запис у модуль (ctrl — команди, ota — шматки прошивки). Повертає, чи прийнято в чергу. */
    fun write(nm: String, data: ByteArray): Boolean {
        if (data.isEmpty() || data.size > 512) return false
        h.post {
            val g = gatt ?: return@post
            val c = chars[nm] ?: return@post
            val p = c.properties
            if (p and (BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) == 0) return@post
            val type = if (p and BluetoothGattCharacteristic.PROPERTY_WRITE != 0) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                       else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
            op {
                if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(c, data, type) == BluetoothStatusCodes.SUCCESS
                else oldWrite(g, c, data, type)
            }
            runOps()
        }
        return link == "ok"
    }

    /* ---------- запис «усієї шини» у файл: прямо зі служби, не через JS ---------- */
    private var rec: OutputStream? = null
    private var recPath = ""
    private var recBytes = 0L
    private var recT0 = 0L
    private const val REC_MAX = 200L * 1024 * 1024

    private val HEX = "0123456789ABCDEF".toCharArray()
    private fun hex(v: ByteArray): String {
        val out = CharArray(v.size * 2)
        for (i in v.indices) { val b = v[i].toInt() and 0xFF; out[2 * i] = HEX[b ushr 4]; out[2 * i + 1] = HEX[b and 15] }
        return String(out)
    }

    /** Рядок файлу: «мс від початку запису · характеристика · байти (hex)». Відповідь — подія busRec { state, path, bytes }. */
    fun record(ctx: Context, on: Boolean) = h.post {
        if (on == (rec != null)) { emit("busRec", JSONObject().put("state", if (on) "on" else "off").put("path", recPath).put("bytes", recBytes)); return@post }
        if (!on) {
            try { rec?.close() } catch (_: Exception) {}
            rec = null
            emit("busRec", JSONObject().put("state", "saved").put("path", recPath).put("bytes", recBytes))
            return@post
        }
        val nm = "reis-bus-" + SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date()) + ".txt"
        try {
            val os: OutputStream
            if (Build.VERSION.SDK_INT >= 29) {
                val cv = ContentValues()
                cv.put(MediaStore.MediaColumns.DISPLAY_NAME, nm)
                cv.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain")
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Reis")
                val uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv) ?: throw IllegalStateException("no uri")
                os = ctx.contentResolver.openOutputStream(uri) ?: throw IllegalStateException("no stream")
                recPath = "Download/Reis/$nm"
            } else {
                val f = File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, nm)
                os = f.outputStream(); recPath = f.absolutePath
            }
            rec = os.buffered(65536); recBytes = 0; recT0 = System.currentTimeMillis()
            recLine("# Рейс ${BuildConfig.VERSION_NAME} · ${Build.MANUFACTURER} ${Build.MODEL} · модуль $name $addr · " +
                SimpleDateFormat("yyyy-MM-dd HH:mm:ss Z", Locale.US).format(Date()) + "\n# мс\tхарактеристика\tбайти (hex)\n")
            emit("busRec", JSONObject().put("state", "on").put("path", recPath))
        } catch (e: Exception) {
            rec = null
            emit("busRec", JSONObject().put("state", "error").put("error", e.javaClass.simpleName))
        }
    }

    private fun recLine(s: String) {
        val r = rec ?: return
        try {
            val b = s.toByteArray(Charsets.UTF_8); r.write(b); recBytes += b.size
            if (recBytes > REC_MAX) { app?.let { record(it, false) } }
        } catch (_: Exception) { try { r.close() } catch (_: Exception) {}; rec = null; emit("busRec", JSONObject().put("state", "error").put("error", "write")) }
    }

    private fun recWrite(nm: String, v: ByteArray) {
        if (rec == null) return
        recLine((System.currentTimeMillis() - recT0).toString() + "\t" + nm + "\t" + hex(v) + "\n")
    }
}
