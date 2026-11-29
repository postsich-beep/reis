package ua.reis.nav

import android.content.Context
import android.util.Base64
import android.util.Log
import java.io.File
import java.security.KeyFactory
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.X509EncodedKeySpec

/**
 * (оболонка №11) Підпис оновлень інтерфейсу (web.zip).
 *
 * Збірка на GitHub підписує web.zip закритим ключем (секрет WEB_SIGN_KEY): ECDSA P-256 із SHA-256, файл web.zip.sig —
 * підпис у форматі DER, як його пише `openssl dgst -sha256 -sign`. Телефон перевіряє підпис відкритими ключами, вшитими в APK:
 * assets/webkeys/<назва>.pem (робочий і запасний). Папка ключів лежить поза assets/web — оновлення інтерфейсу підмінити
 * ключі не може.
 *
 * Правило: ключів у APK немає — перевірки немає (як до оболонки №11), про це пишемо в журнал. Є хоч один файл *.pem —
 * перевірка обов'язкова, вимкнути її нічим не можна; якщо жоден ключ не прочитався — не приймаємо жодного оновлення
 * (краще лишитися на поточній версії, ніж мовчки пустити неперевірений код).
 */
object WebSig {
    private const val DIR = "webkeys"
    private const val TAG = "ReisSig"
    /** Підпис цієї версії вже не зійшовся — не завантажуємо її знову 3 години (інакше web.zip качався б кожні 30 хв). */
    private const val FAIL_HOLD_MS = 3 * 3600_000L

    class Keys(val required: Boolean, val list: List<PublicKey>, val names: List<String>)

    @Volatile private var cached: Keys? = null

    fun keys(ctx: Context): Keys {
        cached?.let { return it }
        val files = try { ctx.assets.list(DIR)?.filter { it.endsWith(".pem") }?.sorted() ?: emptyList() } catch (_: Exception) { emptyList() }
        val list = ArrayList<PublicKey>()
        val names = ArrayList<String>()
        for (n in files) {
            try {
                val text = ctx.assets.open("$DIR/$n").bufferedReader().use { it.readText() }
                list.add(parsePem(text)); names.add(n)
            } catch (e: Exception) {
                Log.e(TAG, "ключ $n не прочитався: ${e.javaClass.simpleName} ${e.message ?: ""}")
            }
        }
        val k = Keys(files.isNotEmpty(), list, names)
        if (!k.required) Log.w(TAG, "assets/$DIR: відкритих ключів немає — підпис оновлень інтерфейсу НЕ перевіряється")
        else if (list.isEmpty()) Log.e(TAG, "assets/$DIR: файли ключів є, але жоден не прочитався — оновлення інтерфейсу не приймаються")
        else Log.i(TAG, "перевірка підпису оновлень увімкнена, ключі: " + names.joinToString())
        cached = k
        return k
    }

    /** Стан для info(): off — ключів немає; on — перевіряємо; broken — ключі є, але не читаються. */
    fun state(ctx: Context): String { val k = keys(ctx); return if (!k.required) "off" else if (k.list.isEmpty()) "broken" else "on" }

    /** Відкритий ключ у форматі PEM «BEGIN PUBLIC KEY» (SubjectPublicKeyInfo), лише крива P-256. */
    fun parsePem(text: String): PublicKey {
        if (!text.contains("BEGIN PUBLIC KEY")) throw IllegalArgumentException("not a PUBLIC KEY pem")
        val b64 = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("-----") }.joinToString("")
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.decode(b64, Base64.DEFAULT)))
        if ((key as? ECPublicKey)?.params?.curve?.field?.fieldSize != 256) throw IllegalArgumentException("not P-256")
        return key
    }

    /** Підпис — DER (так пише openssl); на всяк випадок приймаємо й той самий DER, записаний base64. */
    private fun sigBytes(raw: ByteArray): ByteArray {
        if (raw.isNotEmpty() && raw[0] == 0x30.toByte()) return raw
        return try { Base64.decode(String(raw, Charsets.US_ASCII).trim(), Base64.DEFAULT) } catch (_: Exception) { raw }
    }

    /** true — файл підписано одним із ключів. */
    fun verify(file: File, sigRaw: ByteArray, keys: List<PublicKey>): Boolean {
        val sig = sigBytes(sigRaw)
        if (sig.size < 8 || sig.size > 160) return false
        for (k in keys) {
            try {
                val s = Signature.getInstance("SHA256withECDSA")
                s.initVerify(k)
                file.inputStream().use { ins ->
                    val buf = ByteArray(65536)
                    while (true) { val n = ins.read(buf); if (n < 0) break; s.update(buf, 0, n) }
                }
                if (s.verify(sig)) return true
            } catch (e: Exception) {
                Log.w(TAG, "перевірка підпису: ${e.javaClass.simpleName}")
            }
        }
        return false
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("websig", Context.MODE_PRIVATE)

    fun markFailed(ctx: Context, ver: Int) {
        if (ver > 0) prefs(ctx).edit().putInt("failVer", ver).putLong("failAt", System.currentTimeMillis()).apply()
    }

    fun recentlyFailed(ctx: Context, ver: Int): Boolean {
        if (ver <= 0) return false
        val p = prefs(ctx)
        return p.getInt("failVer", 0) == ver && System.currentTimeMillis() - p.getLong("failAt", 0L) in 0..FAIL_HOLD_MS
    }
}
