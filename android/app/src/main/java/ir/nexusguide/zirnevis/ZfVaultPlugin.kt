package ir.nexusguide.zirnevis

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/**
 * «ZfVault»: small secrets of the web app (API keys of the remembered providers, the Telegram bot token, the link secret)
 * encrypted with an AES-256-GCM key that lives in the Android Keystore. The key never leaves the Keystore (hardware-backed
 * where the phone has it), so a copy of the app's files, a backup or a rooted file browser only finds ciphertext.
 *  - get {key} → {value | null} · set {key, value} · remove {key}
 *  - info → {versionCode, versionName} for the in-app update notice
 */
@CapacitorPlugin(name = "ZfVault")
class ZfVaultPlugin : Plugin() {

    private val alias = "zirnevis-vault-v1"
    private val prefs by lazy { context.getSharedPreferences("zf_vault", Context.MODE_PRIVATE) }

    @Synchronized
    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun enc(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, secretKey())
        val ct = c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
    }

    private fun dec(stored: String): String {
        val parts = stored.split(":", limit = 2)
        require(parts.size == 2) { "bad record" }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
        return String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
    }

    private fun name(call: PluginCall): String? {
        val k = call.getString("key")
        if (k.isNullOrBlank() || k.length > 64) { call.reject("key required"); return null }
        return "v_$k"
    }

    @PluginMethod
    fun get(call: PluginCall) {
        val k = name(call) ?: return
        val stored = prefs.getString(k, null)
        val out = JSObject()
        if (stored == null) { out.put("value", JSONObject.NULL); call.resolve(out); return }
        try {
            out.put("value", dec(stored)); call.resolve(out)
        } catch (e: Exception) {
            // the Keystore key is gone (device reset of credentials, restore onto another phone): the record is useless
            prefs.edit().remove(k).apply()
            out.put("value", JSONObject.NULL); out.put("lost", true); call.resolve(out)
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val k = name(call) ?: return
        val v = call.getString("value")
        try {
            if (v == null) prefs.edit().remove(k).apply() else prefs.edit().putString(k, enc(v)).apply()
            call.resolve()
        } catch (e: Exception) {
            call.reject("vault: " + (e.message ?: e.javaClass.simpleName))
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) {
        val k = name(call) ?: return
        prefs.edit().remove(k).apply()
        call.resolve()
    }

    @PluginMethod
    fun info(call: PluginCall) {
        val out = JSObject()
        try {
            val pi = context.packageManager.getPackageInfo(context.packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
            out.put("versionCode", code)
            out.put("versionName", pi.versionName ?: "")
        } catch (e: Exception) {
            out.put("versionCode", 0)
            out.put("versionName", "")
        }
        call.resolve(out)
    }
}
