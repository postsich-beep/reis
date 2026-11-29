package ua.reis.nav

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.util.Log

/**
 * (оболонка №11) Що інтерфейс може відкрити поза застосунком. Назовні йде лише одне з двох:
 *  • ACTION_VIEW сторінки https:// чи http:// з категорією BROWSABLE — відкриває браузер чи Google Maps (так само, як дотик
 *    до посилання в будь-якому месенджері; http:// — для «Сайт» у місць, де сайт без https; WebView застосунку туди не ходить,
 *    і місток ReisNative ця сторінка не бачить);
 *  • ACTION_DIAL для tel: — номер лише з'являється в «Телефоні», дзвонить водій сам (дозволу на дзвінки в застосунку немає).
 * Інші схеми (intent:, file:, content:, javascript:, market: …) — відкидаємо.
 * Посилання Google Maps «Рейс» тепер і сам уміє приймати — щоб «Звірити з Google Maps» не відкрило знову «Рейс», такі
 * посилання віддаємо Google Maps, а без нього — у вибір програм без «Рейсу».
 */
object Links {
    private const val GMAPS = "com.google.android.apps.maps"

    fun intentFor(url: String): Intent? {
        val s = url.trim()
        if (s.isEmpty() || s.length > 8192) return null
        val u = try { Uri.parse(s) } catch (_: Exception) { return null }
        return when (u.scheme?.lowercase()) {
            "https", "http" -> if (u.host.isNullOrEmpty()) null else Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)
            "tel" -> {
                val num = Uri.decode(s.substring(s.indexOf(':') + 1)).filter { it.isDigit() || it == '+' }
                if (num.count { it.isDigit() } in 3..20) Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", num, null)) else null
            }
            else -> null
        }
    }

    /** Посилання, яке «Рейс» приймає сам (фільтри в маніфесті): Google Maps. */
    fun isMaps(u: Uri): Boolean {
        val h = u.host?.lowercase() ?: return false
        val p = u.path ?: ""
        return h == "maps.app.goo.gl" || h.startsWith("maps.google.") || (h == "goo.gl" && p.startsWith("/maps")) ||
            ((h.startsWith("google.") || h.endsWith(".google.com") || h.contains(".google.")) && p.startsWith("/maps"))
    }

    fun open(act: Activity, url: String): Boolean {
        val i = intentFor(url) ?: return false
        val u = i.data
        if (i.action == Intent.ACTION_VIEW && u != null && isMaps(u)) {
            try { act.startActivity(Intent(i).setPackage(GMAPS)); return true } catch (_: ActivityNotFoundException) {} catch (e: Exception) { Log.w("Reis", "gmaps", e) }
            return try {
                act.startActivity(Intent.createChooser(i, null)
                    .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(act, MainActivity::class.java))))
                true
            } catch (_: Exception) { false }
        }
        return try { act.startActivity(i); true } catch (_: Exception) { false }
    }
}
