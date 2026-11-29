package ua.reis.nav

import android.content.Intent
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder

/**
 * (оболонка №11) «Поділитись» → «Рейс». Диспетчер прислав у Viber чи Telegram адресу або посилання Google Maps — водій
 * тисне «Поділитись» → «Рейс» (або відкриває посилання geo: / Google Maps «Рейсом»), і веб-частина отримує подію
 * __reis('share', { text, url, lat, lon, … }): відкриває пошук із цим текстом або одразу точку на карті.
 *
 * Координати шукаємо в самому посиланні й тексті, без мережі: geo:50.45,30.52 · geo:0,0?q=50.45,30.52(Назва) ·
 * google.com/maps/place/…/@50.45,30.52,17z/data=…!3d50.4501!4d30.5234 · maps.google.com/?q=50.45,30.52 ·
 * …/maps/search/?api=1&query=50.45,30.52 · …/maps/dir/?api=1&destination=… · «50.4501, 30.5234» · 50°27'00.4"N 30°31'24.4"E.
 * Коротке посилання (maps.app.goo.gl/…, goo.gl/maps/…) координат не має: якщо є інтернет, розгортаємо його — читаємо
 * лише адреси переадресації (до 5 кроків, до 6 с, тільки сайти Google), сторінку не завантажуємо.
 */
object Share {
    private const val MAX = 2000
    private const val NUM = "(-?\\d{1,3}(?:\\.\\d+)?)"
    private val URL_RX = Regex("(?i)(?:https?://|geo:)[^\\s<>\"']+")
    private val PLAIN = Regex("(?<![\\d.])(-?\\d{1,2}\\.\\d{3,})\\s*[,;]\\s*\\+?(-?\\d{1,3}\\.\\d{3,})(?![\\d.])")
    // 50°27'00.4"N 30°31'24.4"E — так Google Maps показує й пересилає «скинуту шпильку»
    private val DMS = Regex("(\\d{1,2})\\s*°\\s*(\\d{1,2})\\s*['′’]\\s*(\\d{1,2}(?:[.,]\\d+)?)\\s*(?:\"|″|”|'')?\\s*([NSns])[\\s,;+]{0,4}" +
        "(\\d{1,3})\\s*°\\s*(\\d{1,2})\\s*['′’]\\s*(\\d{1,2}(?:[.,]\\d+)?)\\s*(?:\"|″|”|'')?\\s*([EWew])")
    private val PIN = Regex("!3d$NUM!4d$NUM")
    private val AT = Regex("/@$NUM,$NUM")
    private val PATH_PT = Regex("/(?:place|search|dir)/$NUM,\\s*\\+?$NUM")

    class Item(val src: String, var raw: String, var url: String) {
        var text = ""
        var lat: Double? = null
        var lon: Double? = null
        var how = ""          // звідки координати: geo · pin · q · path · at · text · dms
        var full = ""         // розгорнуте коротке посилання
        fun json(): JSONObject {
            val o = JSONObject().put("src", src).put("text", text).put("url", url)
            if (raw.isNotEmpty() && raw != text) o.put("raw", raw)
            if (lat != null && lon != null) o.put("lat", lat).put("lon", lon).put("how", how)
            if (full.isNotEmpty()) o.put("full", full)
            return o
        }
    }

    /** Що прийшло в застосунок: «Поділитись» (ACTION_SEND, текст) чи відкрите посилання (ACTION_VIEW). null — не наше. */
    fun from(intent: Intent?): Item? {
        val i = intent ?: return null
        val item = when (i.action) {
            Intent.ACTION_SEND -> {
                if (i.type?.startsWith("text/") != true) return null
                val t = i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().trim()
                val s = i.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString().orEmpty().trim()
                // Google Maps кладе назву місця в тему, а в текст — посилання (іноді й назву) — беремо обидва без повтору
                val raw = if (s.isNotEmpty() && !t.contains(s)) (s + "\n" + t).trim() else t
                Item("send", raw.take(MAX), "")
            }
            Intent.ACTION_VIEW -> Item("view", "", i.dataString.orEmpty().take(MAX))
            else -> return null
        }
        if (item.raw.isBlank() && item.url.isBlank()) return null
        if (item.url.isEmpty()) item.url = URL_RX.find(item.raw)?.value?.trimEnd('.', ',', ')', ';', '!', '?').orEmpty()
        item.text = cleanText(item.raw)
        parse(item, item.url)
        if (item.lat == null) point(item, item.raw, "text")
        return item
    }

    /** Текст для пошуку: без посилань, порожніх рядків і зайвих пробілів (рядки — через «\n», веб-частина вибере потрібний). */
    fun cleanText(raw: String): String =
        raw.replace(URL_RX, " ").lineSequence().map { it.replace(Regex("\\s+"), " ").trim().trim(',', '·', '-', '—', ':').trim() }
            .filter { it.isNotEmpty() }.joinToString("\n").take(500)

    private fun dec(s: String): String = try { URLDecoder.decode(s, "UTF-8") } catch (_: Exception) { s }

    /** Значення параметра з адреси (до декодування ділимо по &, щоб закодоване «%26» у назві не розірвало значення). */
    fun param(url: String, key: String): String? {
        val qi = url.indexOf('?'); if (qi < 0) return null
        for (p in url.substring(qi + 1).substringBefore('#').split('&')) {
            val k = p.substringBefore('=')
            if (k.equals(key, ignoreCase = true) && p.contains('=')) return dec(p.substringAfter('='))
        }
        return null
    }

    private fun ok(la: Double, lo: Double) = la in -90.0..90.0 && lo in -180.0..180.0 && !(la == 0.0 && lo == 0.0)

    private fun set(it: Item, la: Double?, lo: Double?, how: String): Boolean {
        if (la == null || lo == null || !ok(la, lo)) return false
        it.lat = la; it.lon = lo; it.how = how; return true
    }

    private fun num(s: String) = s.replace(',', '.').toDoubleOrNull()

    /** Координати в довільному рядку: «50.4501, 30.5234» або 50°27'00.4"N 30°31'24.4"E. */
    fun point(it: Item, s: String, how: String): Boolean {
        PLAIN.find(s)?.let { m -> if (set(it, num(m.groupValues[1]), num(m.groupValues[2]), how)) return true }
        DMS.find(s)?.let { m ->
            val g = m.groupValues
            var la = (g[1].toDouble() + g[2].toDouble() / 60 + (num(g[3]) ?: 0.0) / 3600)
            var lo = (g[5].toDouble() + g[6].toDouble() / 60 + (num(g[7]) ?: 0.0) / 3600)
            if (g[4].uppercase() == "S") la = -la
            if (g[8].uppercase() == "W") lo = -lo
            if (set(it, la, lo, "dms")) return true
        }
        return false
    }

    /** Координати й текст для пошуку з посилання geo: чи Google Maps. */
    fun parse(it: Item, url: String) {
        if (url.isEmpty()) return
        val d = dec(url)
        if (url.startsWith("geo:", ignoreCase = true)) {
            val q = param(url, "q")
            if (q != null) {
                if (point(it, q, "geo")) return
                val name = q.replace(Regex("\\(.*\\)\\s*$"), "").trim()
                if (name.isNotEmpty() && it.text.isEmpty()) it.text = name
            }
            Regex("^geo:\\s*$NUM\\s*,\\s*$NUM", RegexOption.IGNORE_CASE).find(d)?.let { m -> set(it, num(m.groupValues[1]), num(m.groupValues[2]), "geo") }
            return
        }
        // точна шпилька місця (…!3d<широта>!4d<довгота>) — точніша за середину карти «@…»
        PIN.find(d)?.let { m -> if (set(it, num(m.groupValues[1]), num(m.groupValues[2]), "pin")) return }
        for (k in listOf("q", "query", "destination", "daddr", "ll", "center", "sll")) {
            val v = param(url, k) ?: continue
            if (point(it, v, "q")) return
            if (it.text.isEmpty() && k in setOf("q", "query", "destination", "daddr") && v.isNotBlank()) it.text = cleanText(v)
        }
        PATH_PT.find(d)?.let { m -> if (set(it, num(m.groupValues[1]), num(m.groupValues[2]), "path")) return }
        // назва місця в шляху: /maps/place/<назва>/@… — для пошуку, якщо тексту немає
        Regex("/maps/(?:place|search)/([^/@?]+)").find(d)?.let { m ->
            val name = m.groupValues[1].replace('+', ' ').trim()
            if (point(it, name, "dms")) return
            if (it.text.isEmpty() && name.isNotEmpty()) it.text = name
        }
        AT.find(d)?.let { m -> set(it, num(m.groupValues[1]), num(m.groupValues[2]), "at") }
    }

    private fun host(u: String): String = try { URL(u).host.lowercase() } catch (_: Exception) { "" }
    private fun googleHost(h: String) = h == "goo.gl" || h.endsWith(".goo.gl") ||
        Regex("^(?:[a-z0-9-]+\\.)*google\\.(?:com|[a-z]{2}|com\\.[a-z]{2}|co\\.[a-z]{2})$").matches(h)

    fun isShort(u: String): Boolean {
        val h = host(u)
        return h == "maps.app.goo.gl" || (h == "goo.gl" && (try { URL(u).path } catch (_: Exception) { "" }).startsWith("/maps"))
    }

    /** Розгорнути коротке посилання й дістати з нього координати. Лише адреси переадресації; повертає, чи вийшло. */
    fun expand(it: Item, userAgent: String): Boolean {
        var cur = it.url
        val until = System.currentTimeMillis() + 6000
        for (step in 0 until 5) {
            if (System.currentTimeMillis() > until) break
            val u = try { URL(cur) } catch (_: Exception) { break }
            if (u.protocol != "https" || !googleHost(u.host.lowercase())) break
            val c = u.openConnection() as HttpURLConnection
            try {
                c.instanceFollowRedirects = false
                c.connectTimeout = 4000; c.readTimeout = 4000
                c.setRequestProperty("User-Agent", userAgent)
                val code = c.responseCode
                if (code !in 300..399) break
                val loc = c.getHeaderField("Location") ?: break
                cur = URL(u, loc).toString()
                // сторінка згоди Google: справжня адреса — у параметрі continue
                if (host(cur).startsWith("consent.")) param(cur, "continue")?.let { cur = it }
                if (!isShort(cur)) break
            } catch (_: Exception) {
                break
            } finally {
                try { c.disconnect() } catch (_: Exception) {}
            }
        }
        if (cur == it.url) return false
        it.full = cur.take(MAX)
        val hadText = it.text
        parse(it, cur)
        if (hadText.isNotEmpty()) it.text = hadText
        return it.lat != null
    }
}
