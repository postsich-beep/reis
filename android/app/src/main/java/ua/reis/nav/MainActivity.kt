package ua.reis.nav

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.PictureInPictureParams
import android.bluetooth.BluetoothAdapter
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.util.Rational
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.util.concurrent.Executors

/** Єдиний екран: WebView з інтерфейсом. Уся «залізна» робота — в NavService і Bridge. */
class MainActivity : Activity() {

    companion object {
        @Volatile var instance: MainActivity? = null
        private const val REQ_LOCATION = 11
        private const val REQ_MIC = 12
        private const val REQ_FILE = 13
        private const val REQ_BT = 14
        private const val REQ_BT_SCAN = 15
        private const val REQ_BT_ON = 16
        private const val BG = "#13171C"

        // (оболонка №11) Черга подій до готовності сторінки. Часті (місце, датчики, пакети модуля) до готовності не потрібні —
        // їх не тримаємо: раніше потік кадрів забивав чергу на 50 місць, і губились дозволи, оновлення, стан модуля.
        private val DROP_EARLY = setOf("loc", "sens", "gnss", "gnssq", "mod", "obd")
        // стан — лише останній
        private val LATEST_ONLY = setOf("locstate", "obdLink", "modScan", "pip")
        // ці черга не губить ніколи (їх мало)
        private val MUST_KEEP = setOf("perm", "update", "webUpdated", "share", "obdLink", "modScan", "apk", "saved", "busRec")
        private const val PENDING_MAX = 50
    }

    lateinit var web: WebView
        private set
    private lateinit var bridge: Bridge
    private var jsReady = false
    private val pending = ArrayList<Pair<String, String>>()
    private var micThen: (() -> Unit)? = null
    private var btThen: (() -> Unit)? = null
    private var fileCb: ValueCallback<Array<Uri>>? = null
    private val shareIo = Executors.newSingleThreadExecutor()
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    var userAgent: String = "ReisNav"
        private set

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        instance = this
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = Color.parseColor(BG)
        window.navigationBarColor = Color.parseColor(BG)

        WebStore.init(this)
        web = WebView(this)
        web.setBackgroundColor(Color.parseColor(BG))
        setContentView(web)

        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportZoom(false)
        s.textZoom = 100
        s.cacheMode = WebSettings.LOAD_DEFAULT
        userAgent = s.userAgentString + " ReisNav/" + BuildConfig.VERSION_NAME
        s.userAgentString = userAgent

        bridge = AppBridge(this)          // варіант github — з установленням APK, play — без (src/github, src/play)
        web.addJavascriptInterface(bridge, "ReisNative")

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val u = request.url
                if (u.host != WebStore.HOST) return null
                val path = u.path ?: "/"
                if (path == "/offline/" + OfflineMap.NAME) return OfflineMap.serve(this@MainActivity, request.requestHeaders, u.query)
                return WebStore.serve(this@MainActivity, path)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == WebStore.HOST) return false
                // Чужі сторінки всередині застосунку не відкриваємо: місток ReisNative бачить лише наш інтерфейс.
                // Назовні — лише перегляд сторінки чи набір номера (Links), посилання Google Maps — не в самого себе.
                Links.open(this@MainActivity, u.toString())
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d("ReisWeb", m.message() + " @" + m.sourceId() + ":" + m.lineNumber())
                return true
            }

            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
                callback.invoke(origin, false, false)       // місце дає NavService, не браузер
            }

            // (оболонка №11) <input type="file"> — «Завантажити дані з файлу»: системний вибір файлу (дозволів не треба —
            // Android дає доступ лише до вибраного файлу). Тип не звужуємо: .json у телефонах часто без типу.
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
                fileCb?.onReceiveValue(null)
                fileCb = cb
                val i = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                return try { startActivityForResult(i, REQ_FILE); true } catch (e: Exception) {
                    Log.w("Reis", "file chooser", e); fileCb = null; false
                }
            }
        }
        watchNetwork()
        web.loadUrl("https://" + WebStore.HOST + "/index.html")
        if (savedInstanceState == null) takeShare(intent)
    }

    /* ---------- (оболонка №11) «Поділитись» → «Рейс» ---------- */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        takeShare(intent)
    }

    private fun takeShare(i: Intent?) {
        if (i == null || i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return     // з «Останніх» — уже показували
        val item = try { Share.from(i) } catch (e: Exception) { Log.w("Reis", "share", e); null } ?: return
        Log.i("Reis", "share: " + item.src + " " + (if (item.lat != null) "з координатами" else "текст"))
        // коротке посилання Google Maps — розгортаємо (є інтернет), щоб одразу показати точку
        if (item.lat == null && Share.isShort(item.url) && online()) {
            shareIo.execute {
                try { Share.expand(item, userAgent) } catch (e: Exception) { Log.w("Reis", "share expand", e) }
                emit("share", item.json().toString())
            }
        } else emit("share", item.json().toString())
    }

    private fun online(): Boolean = try { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork != null } catch (_: Exception) { false }

    /** WebView сам не знає, чи є мережа: повідомляємо, щоб інтерфейс перемикався на збережену карту. */
    private fun watchNetwork() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            web.setNetworkAvailable(cm.activeNetwork != null)
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { runOnUiThread { web.setNetworkAvailable(true) } }
                override fun onLost(network: Network) { runOnUiThread { web.setNetworkAvailable(cm.activeNetwork != null) } }
            }
            cm.registerDefaultNetworkCallback(cb)
            netCallback = cb
        } catch (e: Exception) {
            Log.w("Reis", "network watch failed", e)
        }
    }

    /* ---------- події для інтерфейсу ---------- */
    fun emit(type: String, json: String) {
        val js = "window.__reis&&window.__reis('$type',$json)"
        runOnUiThread {
            if (jsReady) { web.evaluateJavascript(js, null); return@runOnUiThread }
            if (type in DROP_EARLY) return@runOnUiThread
            if (type in LATEST_ONLY) pending.removeAll { it.first == type }
            if (pending.size >= PENDING_MAX && type !in MUST_KEEP) return@runOnUiThread
            pending.add(type to js)
        }
    }

    /** Нова версія інтерфейсу вже розпакована: перезавантажуємо сторінку без перезапуску застосунку.
     *  Служба з GPS при цьому працює далі, тож місце не губиться. */
    fun reloadUi() = runOnUiThread {
        jsReady = false
        pending.clear()
        WebStore.init(this)
        web.loadUrl("https://" + WebStore.HOST + "/index.html")
    }

    fun onJsReady() {
        WebStore.bootOk(this)
        runOnUiThread {
            jsReady = true
            for (p in pending) web.evaluateJavascript(p.second, null)
            pending.clear()
        }
    }

    /* ---------- дозволи ---------- */
    private fun has(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    fun startTracking() {
        if (has(Manifest.permission.ACCESS_FINE_LOCATION)) { startNav(); return }
        val list = arrayListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) list.add(Manifest.permission.POST_NOTIFICATIONS)
        requestPermissions(list.toTypedArray(), REQ_LOCATION)
    }

    private fun startNav() {
        try {
            startForegroundService(Intent(this, NavService::class.java))
        } catch (e: Exception) {
            Log.w("Reis", "service start failed", e)
            emit("perm", JSONObject().put("loc", true).put("service", false).put("error", e.javaClass.simpleName).toString())
        }
    }

    fun stopTracking() {
        stopService(Intent(this, NavService::class.java))
    }

    /* ---------- (оболонка №11) Bluetooth для модуля OBD ---------- */
    /** Дозвіл Bluetooth питаємо лише тоді, коли водій сам шукає модуль (modScan). scan — потрібен ще й пошук. */
    fun withBt(scan: Boolean, then: () -> Unit) {
        val need = ModLink.missingPerms(this, scan)
        if (need.isEmpty()) { btOn(then); return }
        btThen = then
        requestPermissions(need.toTypedArray(), if (scan) REQ_BT_SCAN else REQ_BT)
    }

    private fun btOn(then: () -> Unit) {
        val ad = ModLink.adapter(this) ?: run { ModLink.scanFail("nobt"); return }
        if (!ad.isEnabled) {
            btThen = then
            try { startActivityForResult(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE), REQ_BT_ON) }      // системне «Увімкнути Bluetooth?»
            catch (e: Exception) { btThen = null; ModLink.scanFail("off") }
            return
        }
        then()
    }

    /** Служба тримає зв'язок із модулем: запускаємо (чи оновлюємо її тип), якщо є хоч один потрібний дозвіл. */
    fun ensureService() {
        val loc = has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (!loc && !(ModLink.remembered(this) && ModLink.canConnect(this))) return
        try { startForegroundService(Intent(this, NavService::class.java)) } catch (e: Exception) { Log.w("Reis", "service start failed", e) }
    }

    fun withMic(then: () -> Unit) {
        if (has(Manifest.permission.RECORD_AUDIO)) { then(); return }
        micThen = then
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_LOCATION) {
            val ok = has(Manifest.permission.ACCESS_FINE_LOCATION)
            emit("perm", JSONObject().put("loc", ok).toString())
            if (ok) startNav()
        } else if (requestCode == REQ_MIC) {
            val ok = has(Manifest.permission.RECORD_AUDIO)
            val t = micThen
            micThen = null
            if (ok) t?.invoke() else emit("stt", JSONObject().put("state", "error").put("code", "denied").toString())
        } else if (requestCode == REQ_BT || requestCode == REQ_BT_SCAN) {
            val t = btThen
            btThen = null
            val ok = ModLink.missingPerms(this, requestCode == REQ_BT_SCAN).isEmpty()
            // «більше не питати»: системне вікно вже не з'явиться — веб-частина пропонує відкрити налаштування програми
            val again = permissions.any { shouldShowRequestPermissionRationale(it) }
            emit("perm", JSONObject().put("bt", ok).put("ask", again).toString())
            if (ok && t != null) btOn(t) else if (!ok) ModLink.scanFail("perm")
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE) {
            val cb = fileCb
            fileCb = null
            var uris: Array<Uri>? = null
            if (resultCode == RESULT_OK && data != null) {
                val clip = data.clipData
                uris = if (clip != null && clip.itemCount > 0) Array(clip.itemCount) { clip.getItemAt(it).uri }
                       else data.data?.let { arrayOf(it) }
            }
            cb?.onReceiveValue(uris)
        } else if (requestCode == REQ_BT_ON) {
            val t = btThen
            btThen = null
            val on = ModLink.adapter(this)?.isEnabled == true
            if (on && t != null) t() else if (!on) ModLink.scanFail("off")
        }
    }

    /* ---------- вікно поверх інших програм («картинка в картинці», як у Google Maps) ----------
       Інтерфейс каже, чи воно потрібне (рейс іде й у налаштуваннях дозволено). Тоді, щойно водій іде з програми — «Додому»,
       інша програма, дотик до сповіщення про дзвінок чи повідомлення, — «Рейс» не зникає, а лишається маленьким вікном
       поверх усього. Розмір вікна міняє сама система (розтягнути двома пальцями, подвійний дотик), «розгорнути» — назад на весь екран. */
    @Volatile private var pipWanted = false

    private fun pipSupported() = try { packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) } catch (_: Exception) { false }

    private fun pipParams(): PictureInPictureParams {
        val land = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val b = PictureInPictureParams.Builder().setAspectRatio(if (land) Rational(4, 3) else Rational(3, 4))
        if (Build.VERSION.SDK_INT >= 31) {
            b.setAutoEnterEnabled(pipWanted)          // Android 12+: жест «Додому» сам плавно згортає у вікно
            b.setSeamlessResizeEnabled(false)         // у нас не відео, а карта з написами: під час зміни розміру система
                                                      // показує плавний перехід, а не розтягує старий кадр
        }
        return b.build()
    }

    /** Інтерфейс: вікно потрібне / не потрібне. Повертає, чи телефон узагалі це вміє. */
    fun setPip(on: Boolean): Boolean {
        val ok = pipSupported()
        pipWanted = on && ok
        if (ok) runOnUiThread { try { setPictureInPictureParams(pipParams()) } catch (e: Exception) { Log.w("Reis", "pip params failed", e) } }
        return ok
    }

    /** Згорнути у вікно. true — вдалося (або програма вже у вікні). */
    private fun enterPip(): Boolean {
        if (!pipWanted || isFinishing) return false
        if (isInPictureInPictureMode) return true
        return try { enterPictureInPictureMode(pipParams()) } catch (e: Exception) { Log.w("Reis", "enter pip failed", e); false }
    }

    /** Водій сам іде з програми (не вимкнув екран і не закрив її): «Додому», перемикання програм, дотик до сповіщення. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        enterPip()
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        emit("pip", JSONObject().put("on", isInPictureInPictureMode).toString())
    }

    /** Телефон повернули — вікно має стати лежачим чи стоячим відповідно. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (pipWanted && !isInPictureInPictureMode) try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
    }

    /* ---------- життєвий цикл ---------- */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // «Назад» спершу закриває відкриту панель; якщо закривати нічого — згортаємо, навігація триває.
        web.evaluateJavascript("(window.__reisBack&&window.__reisBack())?1:0") { r ->
            // рейс іде й вікно поверх інших програм дозволено — «Назад» із карти теж лишає його на екрані, а не ховає програму
            if (r != "1" && !enterPip()) moveTaskToBack(true)
        }
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        try {
            netCallback?.let { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) }
        } catch (_: Exception) {}
        bridge.shutdown()
        try { shareIo.shutdownNow() } catch (_: Exception) {}
        fileCb?.onReceiveValue(null); fileCb = null
        if (isFinishing) stopTracking()
        web.removeJavascriptInterface("ReisNative")
        web.destroy()
        super.onDestroy()
    }
}
