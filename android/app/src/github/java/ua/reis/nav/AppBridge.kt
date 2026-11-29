package ua.reis.nav

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection

/**
 * (оболонка №11) Варіант «github»: місток + оновлення застосунку з плашки — завантажуємо reis.apk у телефон і відкриваємо
 * системне встановлення (дозвіл REQUEST_INSTALL_PACKAGES і ApkProvider — у src/github/AndroidManifest.xml).
 * У варіанті «play» цього класу немає зовсім: там AppBridge без установлення (Google Play оновлює застосунок сам).
 */
class AppBridge(act: MainActivity) : Bridge(act) {

    override val canInstall: Boolean get() = true

    override fun dropApk() { try { apkFile().delete() } catch (_: Exception) {} }

    private fun apkFile(): File = File(File(act.cacheDir, "upd").apply { mkdirs() }, "reis.apk")
    @Volatile private var apkBusy = false

    /** Завантажений файл — справді наш застосунок і новіший за встановлений. */
    private fun apkReady(f: File): Boolean {
        if (!f.exists() || f.length() < 100_000) return false
        @Suppress("DEPRECATION")
        val pi = act.packageManager.getPackageArchiveInfo(f.path, 0) ?: return false
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong()
        return pi.packageName == act.packageName && code > BuildConfig.VERSION_CODE.toLong()
    }

    @JavascriptInterface
    fun installApk() {
        if (BuildConfig.UPDATE_REPO.isEmpty() || apkBusy) return
        apkBusy = true
        io.execute {
            try {
                val f = apkFile()
                if (!apkReady(f)) {
                    val tmp = File(f.parentFile, "reis.apk.part")
                    var c: HttpURLConnection? = null
                    try {
                        c = open(releaseUrl("reis.apk"), 30000)
                        if (c.responseCode != 200) throw IOException("HTTP " + c.responseCode)
                        val total = c.contentLengthLong
                        var got = 0L
                        var lastPct = -1
                        emit("apk", JSONObject().put("state", "dl").put("pct", 0))
                        c.inputStream.use { inp ->
                            tmp.outputStream().use { out ->
                                val buf = ByteArray(65536)
                                while (true) {
                                    val n = inp.read(buf)
                                    if (n < 0) break
                                    out.write(buf, 0, n)
                                    got += n
                                    val pct = if (total > 0) (got * 100 / total).toInt() else -1
                                    if (pct >= lastPct + 2 || (pct == 100 && lastPct != 100)) {
                                        lastPct = pct
                                        emit("apk", JSONObject().put("state", "dl").put("pct", pct).put("got", got))
                                    }
                                }
                            }
                        }
                    } finally {
                        try { c?.disconnect() } catch (_: Exception) {}
                    }
                    if (f.exists()) f.delete()
                    if (!tmp.renameTo(f)) throw IOException("rename")
                    if (!apkReady(f)) { f.delete(); throw IOException("bad apk") }
                }
                main.post { launchInstall() }
            } catch (e: Exception) {
                emit("apk", JSONObject().put("state", "error").put("error", e.message ?: e.javaClass.simpleName))
            } finally {
                apkBusy = false
            }
        }
    }

    private fun launchInstall() {
        try {
            if (Build.VERSION.SDK_INT >= 26 && !act.packageManager.canRequestPackageInstalls()) {
                // перший раз Android просить дозволити «встановлення з цього джерела» — відкриваємо цей перемикач
                emit("apk", JSONObject().put("state", "perm"))
                act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.packageName)))
                return
            }
            val uri = Uri.parse("content://" + act.packageName + ".apk/reis.apk")
            val i = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            act.startActivity(i)
            emit("apk", JSONObject().put("state", "install"))
        } catch (e: Exception) {
            emit("apk", JSONObject().put("state", "error").put("error", e.message ?: e.javaClass.simpleName))
        }
    }

    /** Запасний шлях: завантажити reis.apk браузером (як раніше). */
    @JavascriptInterface
    fun apkInBrowser() {
        if (BuildConfig.UPDATE_REPO.isEmpty()) return
        openUrl(releaseUrl("reis.apk"))
    }
}
