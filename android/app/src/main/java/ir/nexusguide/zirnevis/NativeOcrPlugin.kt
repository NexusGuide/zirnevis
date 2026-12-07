package ir.nexusguide.zirnevis

import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.WindowManager
import android.widget.Toast
import androidx.core.content.FileProvider
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import ir.nexusguide.zirnevis.hardsub.HardsubJob
import ir.nexusguide.zirnevis.hardsub.HsOptions
import ir.nexusguide.zirnevis.hardsub.TessData
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

@CapacitorPlugin(name = "NativeOcr")
class NativeOcrPlugin : Plugin() {

    companion object {
        @Volatile private var instance: NativeOcrPlugin? = null
        private val pending = ArrayList<JSObject>()

        /** a share/open intent: handed to JS now, or kept until the plugin (and its listener) is there */
        @JvmStatic
        fun deliverShare(o: JSObject) {
            val p = instance
            if (p != null) p.emit("shared", o, true) else synchronized(pending) { pending.add(o) }
        }
    }

    private val jobs = ConcurrentHashMap<String, HardsubJob>()

    override fun load() {
        instance = this
        synchronized(pending) { for (o in pending) emit("shared", o, true); pending.clear() }
    }

    fun emit(name: String, data: JSObject, retain: Boolean = false) {
        notifyListeners(name, data, retain)
    }

    private fun xferDir(): File = File(context.cacheDir, "xfer").also { it.mkdirs() }

    @PluginMethod
    fun info(call: PluginCall) {
        val r = JSObject()
        r.put("cores", Runtime.getRuntime().availableProcessors())
        r.put("sdk", Build.VERSION.SDK_INT)
        r.put("device", Build.MANUFACTURER + " " + Build.MODEL)
        r.put("maxMemMb", Runtime.getRuntime().maxMemory() / (1024 * 1024))
        r.put("tessBundled", JSArray().apply { TessData.bundled(context).forEach { put(it) } })
        r.put("tessReady", JSArray().apply { TessData.ready(context).forEach { put(it) } })
        r.put("mlkit", JSArray().apply { listOf("latin", "chinese", "japanese", "korean", "devanagari").forEach { put(it) } })
        call.resolve(r)
    }

    /** the content:// URI behind a File the user picked in the WebView (matched by name + size) */
    @PluginMethod
    fun findPicked(call: PluginCall) {
        val name = call.getString("name") ?: ""
        val size = (call.getDouble("size") ?: -1.0).toLong()
        val e = PickRegistry.find(name, size)
        val r = JSObject()
        if (e != null) { r.put("uri", e.uri.toString()); r.put("name", e.name); r.put("size", e.size) }
        call.resolve(r)
    }

    /** temp file for chunked transfer from JS (video copy, downloads, shares); reused when a complete copy exists */
    @PluginMethod
    fun tempOpen(call: PluginCall) {
        val name = (call.getString("name") ?: "file").replace(Regex("[\\\\/:*?\"<>|]"), "_").take(120)
        val size = (call.getDouble("size") ?: -1.0).toLong()
        val key = call.getString("key") ?: ""
        val f = if (key.isNotEmpty()) File(xferDir(), "src-" + key.hashCode().toUInt().toString(16) + "-" + name) else File(xferDir(), System.currentTimeMillis().toString() + "-" + name)
        val r = JSObject()
        if (key.isNotEmpty() && size > 0 && f.exists() && f.length() == size) { r.put("path", f.absolutePath); r.put("exists", true); call.resolve(r); return }
        if (key.isNotEmpty()) (xferDir().listFiles() ?: arrayOf()).filter { it.name.startsWith("src-") }.sortedByDescending { it.lastModified() }.drop(2).forEach { it.delete() }
        f.delete(); f.createNewFile()
        r.put("path", f.absolutePath); r.put("exists", false)
        call.resolve(r)
    }

    @PluginMethod
    fun tempWrite(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("path")
        val data = call.getString("data") ?: ""
        try {
            val f = File(path)
            if (!f.absolutePath.startsWith(context.cacheDir.absolutePath)) return call.reject("bad path")
            FileOutputStream(f, true).use { it.write(Base64.decode(data, Base64.DEFAULT)) }
            call.resolve(JSObject().apply { put("size", f.length()) })
        } catch (e: Exception) { call.reject(e.message ?: "write failed") }
    }

    /** a finished temp file → Downloads/Zirnevis (MediaStore), like a browser download */
    @PluginMethod
    fun saveDownload(call: PluginCall) {
        val path = call.getString("path") ?: return call.reject("path")
        val name = call.getString("name") ?: File(path).name
        val mime = call.getString("mime") ?: "application/octet-stream"
        try {
            val src = File(path)
            val r = JSObject()
            if (Build.VERSION.SDK_INT >= 29) {
                val v = ContentValues()
                v.put(MediaStore.Downloads.DISPLAY_NAME, name)
                v.put(MediaStore.Downloads.MIME_TYPE, mime)
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Zirnevis")
                v.put(MediaStore.Downloads.IS_PENDING, 1)
                val res = context.contentResolver
                val uri = res.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v) ?: throw IllegalStateException("MediaStore insert failed")
                res.openOutputStream(uri)!!.use { out -> FileInputStream(src).use { it.copyTo(out, 1 shl 16) } }
                v.clear(); v.put(MediaStore.Downloads.IS_PENDING, 0)
                res.update(uri, v, null, null)
                r.put("uri", uri.toString()); r.put("where", "Download/Zirnevis/$name")
            } else {
                val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Zirnevis").also { it.mkdirs() }
                val dst = File(dir, name)
                FileInputStream(src).use { inp -> FileOutputStream(dst).use { inp.copyTo(it, 1 shl 16) } }
                r.put("uri", Uri.fromFile(dst).toString()); r.put("where", dst.absolutePath)
            }
            src.delete()
            activity?.runOnUiThread { Toast.makeText(context, "ذخیره شد: " + r.getString("where"), Toast.LENGTH_LONG).show() }
            call.resolve(r)
        } catch (e: Exception) { call.reject(e.message ?: "save failed") }
    }

    /** temp files and/or text → Android share sheet */
    @PluginMethod
    fun shareFiles(call: PluginCall) {
        try {
            val paths = call.getArray("paths")?.toList<String>() ?: listOf()
            val mimes = call.getArray("mimes")?.toList<String>() ?: listOf()
            val text = call.getString("text") ?: ""
            val title = call.getString("title") ?: ""
            val auth = context.packageName + ".fileprovider"
            val uris = ArrayList<Uri>(paths.map { FileProvider.getUriForFile(context, auth, File(it)) })
            val i: Intent
            if (uris.size > 1) {
                i = Intent(Intent.ACTION_SEND_MULTIPLE); i.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
            } else {
                i = Intent(Intent.ACTION_SEND)
                if (uris.size == 1) i.putExtra(Intent.EXTRA_STREAM, uris[0])
            }
            i.type = if (uris.isEmpty()) "text/plain" else if (mimes.size == 1 && mimes[0].isNotEmpty()) mimes[0] else "*/*"
            if (text.isNotEmpty()) i.putExtra(Intent.EXTRA_TEXT, text)
            if (title.isNotEmpty()) i.putExtra(Intent.EXTRA_SUBJECT, title)
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(Intent.createChooser(i, if (title.isNotEmpty()) title else "اشتراک‌گذاری"))
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "share failed") }
    }

    private fun keepScreen(on: Boolean) {
        activity?.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else if (jobs.isEmpty()) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** starts a hard-subtitle extraction; resolves when it ends (done, preview, cancelled); streams "progress" and "cue" */
    @PluginMethod
    fun start(call: PluginCall) {
        val src = call.getString("uri") ?: return call.reject("uri")
        val uri = if (src.startsWith("/")) Uri.fromFile(File(src)) else Uri.parse(src)
        val reg = call.getObject("region") ?: JSObject()
        val ranges = ArrayList<DoubleArray>()
        call.getArray("ranges")?.let { arr ->
            for (i in 0 until arr.length()) {
                val r = arr.getJSONArray(i)
                ranges.add(doubleArrayOf(r.getDouble(0), r.getDouble(1)))
            }
        }
        val o = HsOptions(
            uri = uri,
            rx = reg.optDouble("x", 0.05), ry = reg.optDouble("y", 0.78), rw = reg.optDouble("w", 0.9), rh = reg.optDouble("h", 0.16),
            ranges = ranges,
            engine = call.getString("engine") ?: "mlkit",
            script = call.getString("script") ?: "latin",
            tessLangs = call.getString("tessLangs") ?: "eng",
            preset = call.getString("preset") ?: "max",
            pol = call.getString("pol") ?: "light",
            sens = call.getInt("sens") ?: 6,
            adaptive = call.getBoolean("adaptive") ?: false,
            logo = call.getBoolean("logo") ?: true,
            logoPct = call.getDouble("logoPct") ?: 60.0,
            maxCues = call.getInt("maxCues") ?: 0,
            workers = call.getInt("workers") ?: 0,
            decoders = call.getInt("decoders") ?: 0
        )
        val id = call.getString("id") ?: ("hs" + System.currentTimeMillis())
        val job = HardsubJob(context, id, o) { name, data -> notifyListeners(name, data) }
        jobs[id] = job
        keepScreen(true)
        Thread({
            try {
                val res = job.run()
                res.put("id", id)
                call.resolve(res)
            } catch (e: Throwable) {
                call.reject(e.message ?: e.toString())
            } finally {
                jobs.remove(id)
                keepScreen(false)
            }
        }, "hardsub-$id").start()
    }

    private fun job(call: PluginCall): HardsubJob? {
        val id = call.getString("id")
        return if (id != null) jobs[id] else jobs.values.firstOrNull()
    }

    @PluginMethod
    fun pause(call: PluginCall) { job(call)?.ctl?.pause?.set(true); call.resolve() }

    @PluginMethod
    fun resume(call: PluginCall) { job(call)?.ctl?.pause?.set(false); call.resolve() }

    @PluginMethod
    fun cancel(call: PluginCall) { job(call)?.ctl?.let { it.cancel.set(true); it.pause.set(false) }; call.resolve() }
}
