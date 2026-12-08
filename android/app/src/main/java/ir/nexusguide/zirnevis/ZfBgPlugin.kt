package ir.nexusguide.zirnevis

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import ir.nexusguide.zirnevis.bg.BgJobService
import ir.nexusguide.zirnevis.whisper.WhisperEngine
import java.io.File

/**
 * «ZfBg»: background work + notifications + on-device Whisper for the web app (zf-bg.js).
 *  - start/update/stop: the foreground service around a long job (the WebView keeps running while the screen is off)
 *  - notify: completion / error notifications (tap opens the app on a page)
 *  - notifState/requestNotif (POST_NOTIFICATIONS on Android 13+), battery/requestBattery (battery-optimization exemption)
 *  - w*: on-device speech to text with whisper.cpp
 * Events: "cancel" (notification «لغو»), "open" {page}, "tick", "wdl" {id, got, total}, "wprog" {id, pct}
 */
@CapacitorPlugin(
    name = "ZfBg",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notif")]
)
class ZfBgPlugin : Plugin() {

    companion object {
        @Volatile private var instance: ZfBgPlugin? = null
        @Volatile private var jobActive = false
        private val pendingOpen = ArrayList<String>()

        @JvmStatic fun isJobActive(): Boolean = jobActive

        /** a notification was tapped: tell the page (now, or when the plugin loads) */
        @JvmStatic
        fun deliverOpen(page: String) {
            val p = instance
            if (p != null) p.emit("open", JSObject().put("page", page), true)
            else synchronized(pendingOpen) { pendingOpen.add(page) }
        }
    }

    fun emit(name: String, data: JSObject, retain: Boolean = false) { notifyListeners(name, data, retain) }

    override fun load() {
        instance = this
        BgJobService.ensureChannels(context)
        BgJobService.onCancel = { notifyListeners("cancel", JSObject()) }
        BgJobService.onTick = {
            try {
                val wv: WebView? = bridge?.webView
                wv?.post { try { wv.evaluateJavascript("window.zfBgTick&&window.zfBgTick()", null) } catch (e: Exception) {} }
            } catch (e: Exception) {}
        }
        synchronized(pendingOpen) { for (p in pendingOpen) notifyListeners("open", JSObject().put("page", p), true); pendingOpen.clear() }
    }

    /* the page needs to know when the app is really in the background (the WebView can stay "visible" during a job) */
    override fun handleOnResume() { super.handleOnResume(); notifyListeners("fg", JSObject().put("on", true)) }
    override fun handleOnPause() { super.handleOnPause(); notifyListeners("fg", JSObject().put("on", false)) }

    private fun setFields(call: PluginCall) {
        call.getString("title")?.let { BgJobService.title = it.take(120) }
        call.getString("text")?.let { BgJobService.text = it.take(300) }
        call.getString("sub")?.let { BgJobService.sub = it.take(80) }
        call.getInt("pct")?.let { BgJobService.pct = it }
        call.getString("kind")?.let { BgJobService.kind = it }
        call.getBoolean("cancellable")?.let { BgJobService.cancellable = it }
    }

    /** the WebView keeps its renderer at full priority while a job runs (MainActivity also keeps timers running on pause) */
    private fun keepRenderer(on: Boolean) {
        try {
            activity?.runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= 26) bridge.webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !on)
                } catch (e: Exception) {}
            }
        } catch (e: Exception) {}
    }

    @PluginMethod
    fun start(call: PluginCall) {
        setFields(call)
        jobActive = true
        keepRenderer(true)
        val ok = BgJobService.start(context)
        call.resolve(JSObject().put("ok", ok))
    }

    @PluginMethod
    fun update(call: PluginCall) {
        setFields(call)
        BgJobService.update(context)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        jobActive = false
        keepRenderer(false)
        BgJobService.stop(context, (call.getInt("grace") ?: 2500).toLong())
        call.resolve()
    }

    @PluginMethod
    fun notify(call: PluginCall) {
        BgJobService.post(context, call.getString("type") == "error", call.getString("title") ?: "زیرنویس", call.getString("body") ?: "", call.getString("page") ?: "")
        call.resolve()
    }

    private fun notifObj(): JSObject {
        val en = try { NotificationManagerCompat.from(context).areNotificationsEnabled() } catch (e: Exception) { false }
        val st = if (Build.VERSION.SDK_INT >= 33) getPermissionState("notif") else null
        return JSObject().put("granted", en).put("sdk", Build.VERSION.SDK_INT)
            .put("canAsk", Build.VERSION.SDK_INT >= 33 && st != PermissionState.GRANTED)
            .put("ignoringBattery", ignoringBattery())
    }

    @PluginMethod
    fun notifState(call: PluginCall) { call.resolve(notifObj()) }

    @PluginMethod
    fun requestNotif(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notif") == PermissionState.GRANTED) {
            if (notifObj().getBool("granted") != true) openNotifSettings()
            call.resolve(notifObj()); return
        }
        requestPermissionForAlias("notif", call, "notifCb")
    }

    @PermissionCallback
    private fun notifCb(call: PluginCall) {
        val o = notifObj()
        if (o.getBool("granted") != true && getPermissionState("notif") == PermissionState.DENIED && call.getBoolean("settings", false) == true) openNotifSettings()
        call.resolve(o)
    }

    private fun openNotifSettings() {
        try {
            val i = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(i)
        } catch (e: Exception) {}
    }

    private fun ignoringBattery(): Boolean = try {
        (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(context.packageName)
    } catch (e: Exception) { false }

    @PluginMethod
    fun battery(call: PluginCall) { call.resolve(JSObject().put("ignoring", ignoringBattery())) }

    @PluginMethod
    fun requestBattery(call: PluginCall) {
        if (ignoringBattery()) { call.resolve(JSObject().put("ignoring", true)); return }
        try {
            context.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + context.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            try { context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e2: Exception) {}
        }
        call.resolve(JSObject().put("ignoring", ignoringBattery()))
    }

    /* ---------------- on-device Whisper ---------------- */

    @PluginMethod
    fun wInfo(call: PluginCall) {
        Thread {
            try { call.resolve(JSObject.fromJSONObject(WhisperEngine.info(context))) } catch (e: Exception) { call.reject(e.message ?: "info failed") }
        }.start()
    }

    @PluginMethod
    fun wDownload(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        Thread {
            try {
                WhisperEngine.download(context, m) { got, total ->
                    notifyListeners("wdl", JSObject().put("id", m.id).put("got", got).put("total", total))
                }
                call.resolve(JSObject().put("ok", true))
            } catch (e: InterruptedException) { call.reject("cancelled", "CANCELLED")
            } catch (e: Exception) { call.reject(e.message ?: "download failed") }
        }.start()
    }

    @PluginMethod
    fun wCancelDownload(call: PluginCall) { WhisperEngine.cancelDownload(); call.resolve() }

    @PluginMethod
    fun wDelete(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        Thread { WhisperEngine.delete(context, m); call.resolve() }.start()
    }

    /** path = a temp file in the cache (written by NativeOcr.tempWrite) */
    @PluginMethod
    fun wImport(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        val f = File(call.getString("path") ?: "")
        if (!f.absolutePath.startsWith(context.cacheDir.absolutePath) || !f.exists()) return call.reject("bad path")
        Thread {
            try { WhisperEngine.importFile(context, m, f); call.resolve() } catch (e: Exception) { f.delete(); call.reject(e.message ?: "import failed") }
        }.start()
    }

    @PluginMethod
    fun wTranscribe(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("model") ?: "") ?: return call.reject("unknown model")
        val f = File(call.getString("path") ?: "")
        if (!f.absolutePath.startsWith(context.cacheDir.absolutePath) || !f.exists()) return call.reject("bad path")
        val id = call.getString("id") ?: ""
        WhisperEngine.transcribe(context, m, f, call.getString("lang") ?: "auto", call.getInt("threads") ?: 0, call.getString("prompt"),
            { p -> notifyListeners("wprog", JSObject().put("id", id).put("pct", p)) },
            { res, err ->
                if (res != null) {
                    try { call.resolve(JSObject.fromJSONObject(res)) } catch (e: Exception) { call.reject(e.message ?: "json") }
                } else if (err == "cancelled") call.reject("cancelled", "CANCELLED")
                else call.reject(err ?: "failed")
            })
    }

    @PluginMethod
    fun wCancel(call: PluginCall) { WhisperEngine.cancel(); call.resolve() }
}
