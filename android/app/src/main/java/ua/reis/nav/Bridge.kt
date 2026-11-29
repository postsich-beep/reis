package ua.reis.nav

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import android.util.Log
import android.view.WindowManager
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Місток між інтерфейсом (JavaScript) і телефоном. У JS це об'єкт window.ReisNative.
 * Відповіді й події йдуть назад через MainActivity.emit → window.__reis(type, data).
 * (оболонка №11) Спільна частина обох варіантів; встановлення APK — лише у варіанті github (src/github/…/AppBridge.kt),
 * у варіанті play AppBridge нічого не додає.
 */
open class Bridge(protected val act: MainActivity) {

    protected val main = Handler(Looper.getMainLooper())
    protected val io = Executors.newFixedThreadPool(4)

    // Запити через місток дозволені лише до цих сайтів (вони не віддають дані сторінкам напряму).
    private val httpHosts = setOf("t.me", "api.alerts.in.ua", "alerts.in.ua", "api.anthropic.com")

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var ttsFailed = false
    private var ttsQueued: (() -> Unit)? = null
    private var ttsLang = ""
    private var notifId = 100
    private var update: JSONObject? = null

    /** Чи вміє ця збірка сама завантажити й поставити новий APK (github — так; play — ні: оновлює Google Play). */
    protected open val canInstall: Boolean get() = false
    /** Новішого APK немає — прибрати завантажений раніше файл (лише github). */
    protected open fun dropApk() {}

    protected fun emit(type: String, o: JSONObject) {
        // гучне попередження договорене — гучність будильника повертаємо, щойно фраза скінчилась
        if (type == "tts" && urgentId.isNotEmpty() && o.optString("id") == urgentId && o.optString("state") != "") main.postDelayed({ restoreVolume() }, 700)
        act.emit(type, o.toString())
    }

    // Якісний голос із завантажуваного пакета (sherpa-onnx, Piper). Не вибрано чи не вдалося — системний голос телефону.
    private val neural = NeuralTts(act.applicationContext) { t, o -> emit(t, o) }
    private class VoiceSel(val pack: String, val sid: Int, val lang: String)
    @Volatile private var voiceSel: VoiceSel? = null

    /* ---------- загальне ---------- */
    // (оболонка №11) store — варіант збірки; inst — сама ставить APK (лише github); bt — є Bluetooth LE для модуля;
    // share — приймає «Поділитись»; urgent — гучні попередження; sig — перевірка підпису оновлень: on · off (ключів немає) · broken
    @JavascriptInterface
    fun info(): String = JSONObject()
        .put("native", true).put("app", BuildConfig.VERSION_NAME).put("code", BuildConfig.VERSION_CODE)
        .put("web", WebStore.activeVersion).put("bundledWeb", WebStore.bundledVersion)
        .put("sdk", Build.VERSION.SDK_INT).put("model", Build.MANUFACTURER + " " + Build.MODEL)
        .put("repo", BuildConfig.UPDATE_REPO).put("nativeRev", BuildConfig.NATIVE_REV).put("inst", canInstall).put("voices", 1)
        .put("store", if (BuildConfig.SELF_UPDATE) "github" else "play").put("bt", ModLink.supported(act)).put("share", true)
        .put("urgent", true).put("alertVol", true).put("sig", WebSig.state(act)).put("files", true).toString()

    @JavascriptInterface
    fun ready() { act.onJsReady() }

    @JavascriptInterface
    fun startTracking() { main.post { act.startTracking() } }

    @JavascriptInterface
    fun stopTracking() { main.post { act.stopTracking() } }

    @JavascriptInterface
    fun keepAwake(on: Boolean) {
        main.post {
            if (on) act.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else act.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** Вікно поверх інших програм, коли водій іде з «Рейсу» під час рейсу. Повертає, чи телефон це вміє. */
    @JavascriptInterface
    fun setPip(on: Boolean): Boolean = try { act.setPip(on) } catch (_: Exception) { false }

    /** (оболонка №11) https:// і http:// — браузер (лише перегляд, ACTION_VIEW), tel: — набір номера (дзвонить водій сам). */
    @JavascriptInterface
    fun openUrl(url: String) {
        if (Links.intentFor(url) == null) return
        main.post { Links.open(act, url) }
    }

    /** Системні налаштування геолокації (кнопка «Увімкнути геолокацію»). */
    @JavascriptInterface
    fun openLocationSettings() {
        main.post { try { act.startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) } catch (_: Exception) {} }
    }

    /** Сторінка застосунку в налаштуваннях: дозволи, батарея, автозапуск. */
    @JavascriptInterface
    fun openAppSettings() {
        main.post {
            try { act.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + act.packageName))) } catch (_: Exception) {}
        }
    }

    @JavascriptInterface
    fun vibrate(ms: Int) {
        try {
            @Suppress("DEPRECATION")
            val v = act.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            v.vibrate(VibrationEffect.createOneShot(ms.coerceIn(10, 2000).toLong(), VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: Exception) {}
    }

    @JavascriptInterface
    fun postNotice(title: String, text: String) {
        try {
            NavService.ensureChannels(act)
            val pi = PendingIntent.getActivity(act, 0, Intent(act, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val n = Notification.Builder(act, NavService.CH_ALERT)
                .setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(text)
                .setStyle(Notification.BigTextStyle().bigText(text)).setContentIntent(pi).setAutoCancel(true).build()
            (act.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(notifId++, n)
        } catch (_: Exception) {}
    }

    /* ---------- синтез мови ---------- */
    private val ttsListener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) {
            emit("voice", JSONObject().put("state", "spoke").put("eng", "system"))
            emit("tts", JSONObject().put("id", utteranceId ?: "").put("state", "done"))
        }
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) { emit("tts", JSONObject().put("id", utteranceId ?: "").put("state", "error")) }
    }

    private fun withTts(then: () -> Unit) {
        if (ttsReady) { then(); return }
        ttsQueued = then
        if (tts != null || ttsFailed) return
        tts = TextToSpeech(act.applicationContext) { status ->
            main.post {
                if (status == TextToSpeech.SUCCESS) {
                    ttsReady = true
                    tts?.setOnUtteranceProgressListener(ttsListener)
                    val q = ttsQueued
                    ttsQueued = null
                    q?.invoke()
                } else {
                    ttsFailed = true
                    tts = null
                    emit("ttsLang", JSONObject().put("ok", false).put("reason", "engine"))
                }
            }
        }
    }

    @JavascriptInterface
    fun speak(text: String, lang: String, rate: Float, id: String) {
        val v = voiceSel
        if (v != null && lang.lowercase().startsWith(v.lang)) {
            if (neural.installed(v.pack)) {
                main.post { try { tts?.stop() } catch (_: Exception) {} }
                neural.speak(v.pack, v.sid, text, rate, id) { err ->
                    emit("voice", JSONObject().put("state", "fallback").put("error", err))
                    systemSpeak(text, lang, rate, id)
                }
                return
            }
            // якісний голос вибрано, а пакета в телефоні немає — кажемо голосом телефону й не мовчимо про причину
            emit("voice", JSONObject().put("state", "fallback").put("error", "nopack"))
        }
        neural.stop()
        systemSpeak(text, lang, rate, id)
    }

    private fun systemSpeak(text: String, lang: String, rate: Float, id: String, alarm: Boolean = false) {
        main.post {
            if (ttsFailed) { emit("tts", JSONObject().put("id", id).put("state", "error")); return@post }
            withTts {
                val t = tts
                if (t == null) { emit("tts", JSONObject().put("id", id).put("state", "error")); return@withTts }
                if (lang != ttsLang) {
                    ttsLang = lang
                    val r = try { t.setLanguage(Locale.forLanguageTag(lang)) } catch (_: Exception) { TextToSpeech.LANG_NOT_SUPPORTED }
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED)
                        emit("ttsLang", JSONObject().put("ok", false).put("lang", lang).put("reason", "voice"))
                }
                t.setSpeechRate(rate.coerceIn(0.5f, 2.0f))
                // гучне попередження — потоком будильника: звучить і тоді, коли звук мультимедіа на нулі
                val p = Bundle()
                if (alarm) p.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM)
                val res = t.speak(text, TextToSpeech.QUEUE_FLUSH, p, id)
                if (res != TextToSpeech.SUCCESS) emit("tts", JSONObject().put("id", id).put("state", "error"))
            }
        }
    }

    @JavascriptInterface
    fun stopSpeak() { neural.stop(); main.post { try { tts?.stop() } catch (_: Exception) {} } }

    /* ---------- (оболонка №11, просьба Діми) гучне попередження ----------
       Обмеження висоти попереду: звучить завжди — навіть коли звук програми вимкнено кнопкою, а звук мультимедіа на нулі.
       Звук іде потоком будильника (USAGE_ALARM): тон, потім фраза (якісним голосом, якщо вибрано, інакше голосом телефону),
       вібрація з тими ж правами. level — ступінь, відстань у метрах: 5000, 1000, 100. На ступені 100 м і ближче гучність
       будильника на час фрази піднімаємо до 80 % (якщо була тихіша) і потім повертаємо, як була. */
    @Volatile private var urgentId = ""
    private var volSaved = -1
    private val volBack = Runnable { restoreVolume() }

    @JavascriptInterface
    fun urgentAlert(level: Int, text: String) {
        val say = text.take(300)
        main.post {
            val am = act.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val near = level in 0..150
            if (near) {
                try {
                    val max = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
                    val cur = am.getStreamVolume(AudioManager.STREAM_ALARM)
                    val want = Math.ceil(max * 0.8).toInt()
                    if (cur < want) { if (volSaved < 0) volSaved = cur; am.setStreamVolume(AudioManager.STREAM_ALARM, want, 0) }
                } catch (e: Exception) { Log.w("Reis", "alarm volume", e) }
                main.removeCallbacks(volBack); main.postDelayed(volBack, 25_000)      // запасне повернення, якщо фраза «загубилась»
            }
            urgentBuzz(level)
            val ms = urgentTone(level)
            if (say.isBlank()) { if (near) { main.removeCallbacks(volBack); main.postDelayed(volBack, ms + 800L) }; return@post }
            val id = "urgent-" + SystemClock.uptimeMillis()
            urgentId = id
            main.postDelayed({ urgentSpeak(say, id) }, ms + 150L)
        }
    }

    private fun urgentSpeak(text: String, id: String) {
        val lang = if (ttsLang.isNotEmpty()) ttsLang else "uk-UA"
        val v = voiceSel
        if (v != null && lang.lowercase().startsWith(v.lang) && neural.installed(v.pack)) {
            main.post { try { tts?.stop() } catch (_: Exception) {} }
            neural.speak(v.pack, v.sid, text, 1.0f, id, AudioAttributes.USAGE_ALARM) { systemSpeak(text, lang, 1.0f, id, alarm = true) }
            return
        }
        neural.stop()
        systemSpeak(text, lang, 1.0f, id, alarm = true)
    }

    /** Тон потоком будильника; повертає, скільки він триває, мс. */
    private fun urgentTone(level: Int): Int {
        val (tone, ms) = when {
            level in 0..150 -> ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD to 700
            level in 151..1500 -> ToneGenerator.TONE_PROP_BEEP2 to 400
            else -> ToneGenerator.TONE_PROP_BEEP to 250
        }
        try {
            val tg = ToneGenerator(AudioManager.STREAM_ALARM, 100)
            tg.startTone(tone, ms)
            main.postDelayed({ try { tg.release() } catch (_: Exception) {} }, ms + 300L)
        } catch (e: Exception) { Log.w("Reis", "tone", e) }
        return ms
    }

    @Suppress("DEPRECATION")          // вібрація з правами будильника (і в беззвучному режимі): з Android 13 є новіший виклик, старий працює
    private fun urgentBuzz(level: Int) {
        val pat = when {
            level in 0..150 -> longArrayOf(0, 600, 200, 600, 200, 600)
            level in 151..1500 -> longArrayOf(0, 300, 150, 300)
            else -> longArrayOf(0, 250)
        }
        try {
            val vb = act.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
            vb.vibrate(VibrationEffect.createWaveform(pat, -1), attrs)
        } catch (_: Exception) {}
    }

    /* ---------- (оболонка №11, п. 56) гучність телефона на час важливого попередження — так її кличе веб-частина (hzwarn.js):
       ReisNative.alertVolume(1…3) — ступінь (5 км, 1 км, 100 м): звук мультимедіа (ним ідуть і сигнал WebView, і голос підказок)
       не нижче 50 % · 65 % · 80 %; голосніше, ніж уже стоїть, не робимо тихіше. alertVolume(0) — повернути, як було (якщо водій
       сам за цей час не міняв гучність). Забули повернути — повертаємо самі за 3 хв. */
    private var musicSaved = -1
    private var musicSet = -1
    private val musicBack = Runnable { setAlertVolume(0) }

    @JavascriptInterface
    fun alertVolume(level: Int) { main.post { setAlertVolume(level) } }

    private fun setAlertVolume(level: Int) {
        val am = act.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val s = AudioManager.STREAM_MUSIC
        try {
            if (level <= 0) {
                main.removeCallbacks(musicBack)
                if (musicSaved >= 0 && am.getStreamVolume(s) == musicSet) am.setStreamVolume(s, musicSaved, 0)
                musicSaved = -1; musicSet = -1
                return
            }
            val max = am.getStreamMaxVolume(s)
            val want = Math.ceil(max * when (level) { 1 -> 0.5; 2 -> 0.65; else -> 0.8 }).toInt().coerceIn(1, max)
            val cur = am.getStreamVolume(s)
            if (cur < want) {
                if (musicSaved < 0) musicSaved = cur
                am.setStreamVolume(s, want, 0)
                musicSet = want
            }
            main.removeCallbacks(musicBack); main.postDelayed(musicBack, 180_000)
        } catch (e: Exception) { Log.w("Reis", "alertVolume", e) }
    }

    private fun restoreVolume() {
        main.removeCallbacks(volBack)
        urgentId = ""
        if (volSaved < 0) return
        try { (act.getSystemService(Context.AUDIO_SERVICE) as AudioManager).setStreamVolume(AudioManager.STREAM_ALARM, volSaved, 0) } catch (_: Exception) {}
        volSaved = -1
    }

    /* ---------- голоси: системний або якісний із пакета ---------- */
    /** pack = "" — системний голос; інакше пакет (напр. "uk") і диктор sid; lang — для якої мови інтерфейсу (напр. "uk"). */
    @JavascriptInterface
    fun setVoice(pack: String, sid: Int, lang: String) {
        if (pack.isEmpty()) { voiceSel = null; neural.unload(); return }
        voiceSel = VoiceSel(pack, sid, lang.lowercase())
        neural.preload(pack)
    }

    @JavascriptInterface
    fun voiceStatus(): String = neural.status().toString()

    @JavascriptInterface
    fun voiceDownload(pack: String) {
        if (BuildConfig.UPDATE_REPO.isEmpty()) return
        val safe = pack.filter { it.isLetterOrDigit() || it == '-' || it == '_' }
        neural.download(safe, "https://github.com/" + BuildConfig.UPDATE_REPO + "/releases/download/voices/voice-" + safe + ".zip") { u -> open(u, 30000) }
    }

    @JavascriptInterface
    fun voiceCancel() = neural.cancelDownload()

    @JavascriptInterface
    fun voiceDelete(pack: String) = neural.delete(pack.filter { it.isLetterOrDigit() || it == '-' || it == '_' })

    /* ---------- розпізнавання мови (з 1.1.38 — з вибором мікрофона, див. Stt.kt) ---------- */
    private val stt = Stt(act.applicationContext) { t, o -> emit(t, o) }

    @JavascriptInterface
    fun listen(lang: String) {
        main.post { act.withMic { stt.start(lang) } }
    }

    @JavascriptInterface
    fun stopListen() { main.post { stt.stop() } }

    /** "auto" · "headset" · "phone" — який мікрофон слухати, коли підключена гарнітура. */
    @JavascriptInterface
    fun setMic(mode: String) { stt.mode = if (mode == "headset" || mode == "phone") mode else "auto" }

    /** Що підключено зараз і що вміє телефон (для «Налаштування → Мікрофон»). */
    @JavascriptInterface
    fun micInfo(): String = stt.info().toString()

    /** Завантажити мову для розпізнавання без інтернету (Android 13+). */
    @JavascriptInterface
    fun micLangDownload(lang: String): Boolean {
        var ok = false
        val done = java.util.concurrent.CountDownLatch(1)
        main.post { ok = stt.langDownload(lang); done.countDown() }
        try { done.await(3, java.util.concurrent.TimeUnit.SECONDS) } catch (_: InterruptedException) {}
        return ok
    }

    /* ---------- мережа ---------- */
    protected fun readLimited(c: HttpURLConnection, limit: Int): ByteArray {
        val stream = (if (c.responseCode >= 400) c.errorStream else c.inputStream) ?: return ByteArray(0)
        val out = ByteArrayOutputStream()
        stream.use { s ->
            val buf = ByteArray(16384)
            while (true) {
                val n = s.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                if (out.size() > limit) throw IOException("response too large")
            }
        }
        return out.toByteArray()
    }

    protected fun open(url: String, timeout: Int): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = timeout.coerceIn(3000, 30000)
        c.readTimeout = timeout.coerceIn(3000, 90000)
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", act.userAgent)
        return c
    }

    @JavascriptInterface
    fun http(id: String, method: String, url: String, headersJson: String, body: String, timeout: Int) {
        io.execute {
            val out = JSONObject().put("id", id)
            var c: HttpURLConnection? = null
            try {
                val u = URL(url)
                if (u.protocol != "https" || !httpHosts.contains(u.host)) throw IOException("host not allowed: " + u.host)
                c = open(url, timeout)
                c.requestMethod = if (method == "POST") "POST" else "GET"
                if (headersJson.isNotEmpty()) {
                    val h = JSONObject(headersJson)
                    val keys = h.keys()
                    while (keys.hasNext()) { val k = keys.next(); c.setRequestProperty(k, h.optString(k)) }
                }
                if (method == "POST") {
                    c.doOutput = true
                    c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
                val code = c.responseCode
                out.put("status", code).put("body", String(readLimited(c, 4 * 1024 * 1024), Charsets.UTF_8))
            } catch (e: Exception) {
                out.put("error", e.javaClass.simpleName + (e.message?.let { ": $it" } ?: ""))
            } finally {
                try { c?.disconnect() } catch (_: Exception) {}
            }
            emit("http", out)
        }
    }

    /* ---------- файли ---------- */
    @JavascriptInterface
    fun saveFile(name: String, mime: String, text: String) {
        io.execute {
            val o = JSONObject().put("name", name)
            try {
                val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
                if (Build.VERSION.SDK_INT >= 29) {
                    val cv = ContentValues()
                    cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safe)
                    cv.put(MediaStore.MediaColumns.MIME_TYPE, if (mime.isEmpty()) "application/octet-stream" else mime)
                    cv.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/Reis")
                    val uri = act.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv) ?: throw IOException("no uri")
                    val os = act.contentResolver.openOutputStream(uri) ?: throw IOException("no stream")
                    os.use { it.write(text.toByteArray(Charsets.UTF_8)) }
                    o.put("path", "Download/Reis/$safe")
                } else {
                    val dir = act.getExternalFilesDir(null) ?: act.filesDir
                    val f = File(dir, safe)
                    f.writeText(text, Charsets.UTF_8)
                    o.put("path", f.absolutePath)
                }
            } catch (e: Exception) { o.put("error", e.javaClass.simpleName) }
            emit("saved", o)
        }
    }

    /* ---------- офлайн-карта України ---------- */
    private var offlineRemote: JSONObject? = null

    @JavascriptInterface
    fun offlineStatus(): String = OfflineMap.status(act).toString()

    /** Що лежить у релізі offline-map (дата і розмір карти). Відповідь — подія offline. */
    @JavascriptInterface
    fun offlineCheck() {
        io.execute {
            val o = JSONObject()
            var c: HttpURLConnection? = null
            try {
                if (BuildConfig.UPDATE_REPO.isEmpty()) throw IOException("norepo")
                c = open(OfflineMap.url(BuildConfig.UPDATE_REPO, "offline.json"), 15000)
                if (c.responseCode != 200) throw IOException("HTTP " + c.responseCode)
                val r = JSONObject(String(readLimited(c, 65536), Charsets.UTF_8))
                offlineRemote = r
                o.put("remote", r)
            } catch (e: Exception) {
                o.put("error", e.message ?: e.javaClass.simpleName)
            } finally {
                try { c?.disconnect() } catch (_: Exception) {}
            }
            emit("offline", o)
        }
    }

    @JavascriptInterface
    fun offlineDownload(wifiOnly: Boolean) {
        main.post {
            try {
                val r = offlineRemote
                OfflineMap.start(act, BuildConfig.UPDATE_REPO, wifiOnly, r?.optString("date") ?: "", r?.optLong("size") ?: 0L)
                emit("offline", JSONObject().put("started", true))
            } catch (e: Exception) { emit("offline", JSONObject().put("error", e.javaClass.simpleName)) }
        }
    }

    @JavascriptInterface
    fun offlineCancel() { OfflineMap.cancel(act) }

    @JavascriptInterface
    fun offlineDelete() { OfflineMap.delete(act) }

    /* ---------- оновлення: версія на сторінці останнього релізу GitHub ---------- */
    protected fun releaseUrl(file: String) = "https://github.com/" + BuildConfig.UPDATE_REPO + "/releases/latest/download/" + file

    @JavascriptInterface
    fun checkUpdate() {
        io.execute {
            val o = JSONObject()
            var c: HttpURLConnection? = null
            try {
                if (BuildConfig.UPDATE_REPO.isEmpty()) throw IOException("norepo")
                c = open(releaseUrl("version.json"), 15000)
                if (c.responseCode != 200) throw IOException("HTTP " + c.responseCode)
                val v = JSONObject(String(readLimited(c, 65536), Charsets.UTF_8))
                update = v
                // Новий APK пропонуємо, лише коли змінилася сама оболонка (native); інтерфейс приходить окремо, без перевстановлення
                val apkNewer = v.optInt("apkCode", 0) > BuildConfig.VERSION_CODE
                val needApk = if (v.has("native")) v.optInt("native", 0) > BuildConfig.NATIVE_REV else apkNewer
                // варіант play новий APK не пропонує: його ставить Google Play
                if (canInstall && apkNewer && needApk)
                    o.put("apk", JSONObject().put("code", v.optInt("apkCode")).put("name", v.optString("apkName")))
                if (v.optInt("web", 0) > WebStore.activeVersion)
                    o.put("web", JSONObject().put("ver", v.optInt("web")).put("name", v.optString("name")))
                if (!apkNewer) dropApk()
            } catch (e: Exception) {
                o.put("error", e.message ?: e.javaClass.simpleName)
            } finally {
                try { c?.disconnect() } catch (_: Exception) {}
            }
            emit("update", o)
        }
    }

    /** (оболонка №11) Підпис web.zip не зійшовся або його немає. kind: missing · bad · nokey (ключі в APK не читаються). */
    private class SigError(val kind: String) : IOException("sig:$kind")

    /** Невеликий файл випуску (підпис); null — його немає (404). */
    private fun fetchSmall(url: String, limit: Int): ByteArray? {
        var c: HttpURLConnection? = null
        try {
            c = open(url, 15000)
            val code = c.responseCode
            if (code == 404) return null
            if (code != 200) throw IOException("HTTP $code")
            return readLimited(c, limit)
        } finally {
            try { c?.disconnect() } catch (_: Exception) {}
        }
    }

    /**
     * Оновлення інтерфейсу. (оболонка №11) Спершу підпис, потім web.zip — у тимчасовий файл; підпис перевіряємо відкритими
     * ключами з APK (WebSig) і лише тоді розпаковуємо (WebStore.install). Не зійшлося — лишаємось на поточній версії й кажемо
     * інтерфейсу: webUpdated { ok:false, error:"sig:…", sig }. Ключів в APK немає — перевірки немає (як до №11), це в журналі.
     */
    @JavascriptInterface
    fun applyWebUpdate() {
        io.execute {
            val o = JSONObject()
            var c: HttpURLConnection? = null
            val dir = File(act.cacheDir, "upd").apply { mkdirs() }
            val tmp = File(dir, "web.zip.part")
            val want = update?.optInt("web", 0) ?: 0
            try {
                if (BuildConfig.UPDATE_REPO.isEmpty()) throw IOException("norepo")
                val keys = WebSig.keys(act)
                var sig: ByteArray? = null
                if (keys.required) {
                    if (keys.list.isEmpty()) throw SigError("nokey")
                    if (WebSig.recentlyFailed(act, want)) throw SigError("bad")          // цю версію вже відкинули — не качаємо знову
                    sig = fetchSmall(releaseUrl("web.zip.sig"), 4096) ?: throw SigError("missing")
                } else Log.w("ReisSig", "оновлення інтерфейсу без перевірки підпису: у цьому APK немає відкритих ключів")
                c = open(releaseUrl("web.zip"), 60000)
                if (c.responseCode != 200) throw IOException("HTTP " + c.responseCode)
                c.inputStream.use { inp ->
                    tmp.outputStream().use { out ->
                        val buf = ByteArray(65536); var total = 0L
                        while (true) {
                            val n = inp.read(buf); if (n < 0) break
                            total += n; if (total > 64L * 1024 * 1024) throw IOException("zip too large")
                            out.write(buf, 0, n)
                        }
                    }
                }
                try { c.disconnect() } catch (_: Exception) {}
                c = null
                if (sig != null) {
                    if (!WebSig.verify(tmp, sig, keys.list)) { WebSig.markFailed(act, want); throw SigError("bad") }
                    o.put("sig", "ok")
                } else o.put("sig", "off")
                val ver = tmp.inputStream().use { WebStore.install(act, it) }
                o.put("ok", true).put("ver", ver)
            } catch (e: SigError) {
                Log.e("ReisSig", "оновлення інтерфейсу ${if (want > 0) "№$want " else ""}НЕ прийнято: підпис ${e.kind}")
                o.put("ok", false).put("error", e.message).put("sig", e.kind)
                if (want > 0) o.put("ver", want)
            } catch (e: Exception) {
                o.put("ok", false).put("error", e.message ?: e.javaClass.simpleName)
            } finally {
                try { c?.disconnect() } catch (_: Exception) {}
                try { tmp.delete() } catch (_: Exception) {}
            }
            emit("webUpdated", o)
        }
    }

    /* ---------- (оболонка №11) модуль OBD по Bluetooth (ModLink) — назви за firmware/PROTOCOL.md ---------- */
    /** «Знайти модуль»: дозвіл Bluetooth і «Увімкнути Bluetooth?» — саме тут і більше ніде; далі 12 с пошуку; подія modScan. */
    @JavascriptInterface
    fun modScan() { main.post { act.withBt(true) { ModLink.scan(act) } } }

    @JavascriptInterface
    fun modStop() { main.post { ModLink.stopScan() } }

    /** Підключитись і запам'ятати (веб-частина кличе й на старті — для запам'ятованого модуля). Нічого не питає:
     *  дозволу немає — obdLink { state: err, msg: perm }; Bluetooth вимкнено — { err, off }, увімкнуть — підключимось самі. */
    @JavascriptInterface
    fun modConnect(id: String) {
        val a = id.trim().uppercase()
        if (!Regex("^[0-9A-F]{2}(:[0-9A-F]{2}){5}$").matches(a)) { ModLink.linkFail("addr"); return }
        main.post {
            ModLink.connect(act, a)
            if (ModLink.missingPerms(act, false).isEmpty()) act.ensureService()
        }
    }

    @JavascriptInterface
    fun modForget() { ModLink.forget(act) }

    private fun hexBytes(h: String): ByteArray? {
        val s = h.filter { !it.isWhitespace() }
        if (s.isEmpty() || s.length % 2 != 0 || s.length > 1024 || !s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
        return ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
    }

    /** Команда модулю: запис у CTRL (напр., '0501' — «приклад із модуля»). */
    @JavascriptInterface
    fun modWrite(hex: String): Boolean { val d = hexBytes(hex) ?: return false; return ModLink.write("ctrl", d) }

    /** Шматок оновлення прошивки в OTA: [зміщення u32][дані]. false — уже 16 шматків без відповіді модуля (зачекати сповіщення ota). */
    @JavascriptInterface
    fun modOta(hex: String): Boolean { val d = hexBytes(hex) ?: return false; return ModLink.writeOta(d) }

    /** Стан зв'язку (те саме, що остання подія obdLink). */
    @JavascriptInterface
    fun modStatus(): String = ModLink.status().toString()

    /** Запис усієї шини у файл (Download/Reis) — пише служба, не JS. Відповідь — busRec { state, path, bytes }. */
    @JavascriptInterface
    fun modRecord(on: Boolean) { ModLink.record(act, on) }

    @JavascriptInterface
    fun reloadUi() = act.reloadUi()

    fun shutdown() {
        try { tts?.stop(); tts?.shutdown() } catch (_: Exception) {}
        try { neural.unload() } catch (_: Throwable) {}
        try { stt.destroy() } catch (_: Exception) {}
        io.shutdownNow()
    }
}
