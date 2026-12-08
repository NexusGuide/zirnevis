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
import androidx.work.WorkInfo
import ir.nexusguide.zirnevis.bg.BgJobService
import ir.nexusguide.zirnevis.whisper.ModelDownloadWorker
import ir.nexusguide.zirnevis.whisper.WhisperEngine
import java.util.concurrent.ConcurrentHashMap

/**
 * «ZfBg»: background work + notifications + on-device Whisper for the web app (zf-bg.js).
 *  - start/update/stop {tag}: the foreground service around long work (the WebView keeps running while the screen is off).
 *    It is held by tags ("op", "queue", "tg", …) and stops only when the last one is released, so a batch queue keeps it
 *    between items: Android 12+ refuses to start a foreground service again while the app is in the background.
 *  - reset: a fresh page drops the tags of the page before it (reload, renderer crash)
 *  - notify: completion / error notifications (tap opens the app on a page)
 *  - notifState/requestNotif (POST_NOTIFICATIONS on Android 13+), battery/requestBattery (battery-optimization exemption)
 *  - w*: on-device speech to text with whisper.cpp
 * Events: "cancel" (notification «لغو»), "open" {page}, "tick", "wdl" {id, got, total, waiting}, "wprog" {id, pct},
 *         "renderGone" {crashed, job} (retained: the page was reloaded after its renderer died)
 */
@CapacitorPlugin(
    name = "ZfBg",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notif")]
)
class ZfBgPlugin : Plugin() {

    companion object {
        @Volatile private var instance: ZfBgPlugin? = null
        /* the job counter: who holds the foreground service (tag → count) */
        private val holds = ConcurrentHashMap<String, Int>()
        private val pendingOpen = ArrayList<String>()
        @Volatile private var pendingGone: JSObject? = null

        @JvmStatic fun isJobActive(): Boolean = holds.isNotEmpty()

        /** the renderer died: forget the holds of the dead page, tell the next page once it is up */
        @JvmStatic
        fun rendererGone(crashed: Boolean) {
            val job = BgJobService.title
            val active = holds.isNotEmpty()
            holds.clear()
            pendingGone = JSObject().put("crashed", crashed).put("job", if (active) job else "")
        }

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
        pendingGone?.let { notifyListeners("renderGone", it, true); pendingGone = null }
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
        val tag = call.getString("tag") ?: "op"
        holds.merge(tag, 1) { a, b -> a + b }
        keepRenderer(true)
        /* already up (another tag holds it): only repainted, never started again from the background */
        val ok = BgJobService.start(context)
        call.resolve(JSObject().put("ok", ok).put("holds", holds.size))
    }

    @PluginMethod
    fun update(call: PluginCall) {
        setFields(call)
        BgJobService.update(context)
        call.resolve()
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val tag = call.getString("tag") ?: "op"
        holds.computeIfPresent(tag) { _, n -> if (n <= 1) null else n - 1 }
        if (holds.isEmpty()) {
            keepRenderer(false)
            BgJobService.stop(context, (call.getInt("grace") ?: 2500).toLong())
        } else BgJobService.update(context)
        call.resolve(JSObject().put("holds", holds.size))
    }

    /** a fresh page: nothing of the page before it is running any more */
    @PluginMethod
    fun reset(call: PluginCall) {
        if (holds.isNotEmpty()) {
            holds.clear()
            keepRenderer(false)
            BgJobService.stop(context, 500)
        }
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
            try {
                val o = JSObject.fromJSONObject(WhisperEngine.info(context))
                ModelDownloadWorker.active(context)?.let { o.put("downloading", it) }
                call.resolve(o)
            } catch (e: Exception) { call.reject(e.message ?: "info failed") }
        }.start()
    }

    /** queues the model download in WorkManager (or re-attaches to the one already running) and resolves when it ends */
    @PluginMethod
    fun wDownload(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        try { ModelDownloadWorker.enqueue(context, m.id) } catch (e: Exception) { return call.reject("WorkManager: " + (e.message ?: e.toString())) }
        Thread({
            var lastGot = -1L; var lastWait: Boolean? = null; var seen = false; val t0 = System.currentTimeMillis()
            while (true) {
                val wi = ModelDownloadWorker.info(context, m.id)
                if (wi == null) {
                    if (!seen && System.currentTimeMillis() - t0 < 10_000) { Thread.sleep(500); continue }
                    if (WhisperEngine.ready(context, m)) call.resolve(JSObject().put("ok", true)) else call.reject("download disappeared")
                    return@Thread
                }
                seen = true
                when (wi.state) {
                    WorkInfo.State.SUCCEEDED -> {
                        notifyListeners("wdl", JSObject().put("id", m.id).put("got", m.bytes).put("total", m.bytes))
                        call.resolve(JSObject().put("ok", true)); return@Thread
                    }
                    WorkInfo.State.FAILED, WorkInfo.State.CANCELLED -> {
                        val code = wi.outputData.getString(ModelDownloadWorker.KEY_CODE) ?: if (wi.state == WorkInfo.State.CANCELLED) "CANCELLED" else "FAILED"
                        val err = wi.outputData.getString(ModelDownloadWorker.KEY_ERR) ?: if (code == "CANCELLED") "cancelled" else "download failed"
                        call.reject(err, code); return@Thread
                    }
                    else -> {
                        val got = wi.progress.getLong(ModelDownloadWorker.KEY_GOT, -1L)
                        val waiting = wi.state != WorkInfo.State.RUNNING
                        if ((got >= 0 && got != lastGot) || waiting != lastWait) {
                            lastGot = got; lastWait = waiting
                            val part = java.io.File(WhisperEngine.fileOf(context, m).path + ".part")
                            val g = if (got >= 0) got else if (part.exists()) part.length() else 0L
                            notifyListeners("wdl", JSObject().put("id", m.id).put("got", g).put("total", m.bytes).put("waiting", waiting))
                        }
                    }
                }
                try { Thread.sleep(700) } catch (e: InterruptedException) { return@Thread }
            }
        }, "wdl-watch-" + m.id).start()
    }

    @PluginMethod
    fun wCancelDownload(call: PluginCall) { ModelDownloadWorker.cancel(context, call.getString("id")); call.resolve() }

    @PluginMethod
    fun wDelete(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        Thread { WhisperEngine.delete(context, m); call.resolve() }.start()
    }

    /** path = a temp file in the cache (written by NativeOcr.tempWrite) */
    @PluginMethod
    fun wImport(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("id") ?: "") ?: return call.reject("unknown model")
        val f = SafePath.under(context.cacheDir, call.getString("path")) ?: return call.reject("bad path")
        Thread {
            try { WhisperEngine.importFile(context, m, f); call.resolve() } catch (e: Exception) { f.delete(); call.reject(e.message ?: "import failed") }
        }.start()
    }

    @PluginMethod
    fun wTranscribe(call: PluginCall) {
        val m = WhisperEngine.model(call.getString("model") ?: "") ?: return call.reject("unknown model")
        val f = SafePath.under(context.cacheDir, call.getString("path")) ?: return call.reject("bad path")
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
