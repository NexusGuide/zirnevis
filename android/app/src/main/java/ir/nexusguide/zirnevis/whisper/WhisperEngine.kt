package ir.nexusguide.zirnevis.whisper

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** On-device Whisper: model files (downloaded on demand into app storage, never bundled) + one loaded context at a time. */
object WhisperEngine {
    class Model(val id: String, val file: String, val bytes: Long, val sha256: String)

    /** the downloaded file is not the model it claims to be (corrupted, or changed on the way) */
    class BadHashException(msg: String) : Exception(msg)

    /* quantized ggml models from huggingface.co/ggerganov/whisper.cpp (multilingual); size and SHA-256 are the
       Git LFS object of each file there (https://huggingface.co/api/models/ggerganov/whisper.cpp/tree/main) */
    val MODELS = listOf(
        Model("tiny", "ggml-tiny-q5_1.bin", 32152673L, "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7"),
        Model("base", "ggml-base-q5_1.bin", 59707625L, "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898"),
        Model("small", "ggml-small-q5_1.bin", 190085487L, "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"),
        Model("turbo", "ggml-large-v3-turbo-q5_0.bin", 574041195L, "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2")
    )

    fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(f).use { s -> val buf = ByteArray(1 shl 20); while (true) { val n = s.read(buf); if (n < 0) break; md.update(buf, 0, n) } }
        return md.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
    private val HOSTS = listOf("https://huggingface.co", "https://hf-mirror.com")

    fun model(id: String): Model? = MODELS.firstOrNull { it.id == id }
    fun dir(ctx: Context): File = File(ctx.filesDir, "whisper").also { it.mkdirs() }
    fun fileOf(ctx: Context, m: Model) = File(dir(ctx), m.file)
    fun ready(ctx: Context, m: Model): Boolean { val f = fileOf(ctx, m); return f.exists() && f.length() > 1_000_000 && magicOk(f) }

    fun magicOk(f: File): Boolean = try {
        FileInputStream(f).use { s -> val b = ByteArray(4); s.read(b) == 4 && String(b, Charsets.ISO_8859_1) == "lmgg" }
    } catch (e: Exception) { false }

    fun info(ctx: Context): JSONObject {
        val arr = JSONArray()
        for (m in MODELS) {
            val f = fileOf(ctx, m); val part = File(f.path + ".part")
            arr.put(JSONObject().put("id", m.id).put("file", m.file).put("bytes", m.bytes).put("ready", ready(ctx, m))
                .put("have", if (f.exists()) f.length() else 0L).put("part", if (part.exists()) part.length() else 0L))
        }
        val ok = WhisperLib.ensure()
        val free = try { dir(ctx).usableSpace } catch (e: Exception) { -1L }
        return JSONObject().put("models", arr).put("lib", ok).put("variant", WhisperLib.variant ?: "").put("libError", WhisperLib.loadError ?: "")
            .put("abi", WhisperLib.abi()).put("cores", Runtime.getRuntime().availableProcessors()).put("threads", autoThreads()).put("free", free)
    }

    fun autoThreads(): Int {
        val c = Runtime.getRuntime().availableProcessors()
        return when { c >= 6 -> 4; c >= 4 -> 3; else -> maxOf(1, c) }
    }

    /* ---------- download (resumable, two hosts) ---------- */
    @Volatile private var dlCancel = false
    @Volatile var downloading: String? = null
        private set

    fun cancelDownload() { dlCancel = true }

    fun download(ctx: Context, m: Model, onProgress: (Long, Long) -> Unit) {
        if (downloading != null) throw IllegalStateException("دانلود دیگری در جریان است")
        downloading = m.id; dlCancel = false
        try {
            val out = fileOf(ctx, m); val part = File(out.path + ".part")
            var lastErr: Exception? = null
            for (host in HOSTS) {
                try { fetch("$host/ggerganov/whisper.cpp/resolve/main/${m.file}", part, m.bytes, onProgress); lastErr = null; break }
                catch (e: InterruptedException) { throw e }
                catch (e: Exception) { lastErr = e; if (dlCancel) throw InterruptedException("cancelled") }
            }
            if (lastErr != null) throw lastErr
            if (part.length() != m.bytes || !magicOk(part)) { part.delete(); throw IllegalStateException("فایل مدل ناقص یا خراب دانلود شد") }
            /* the whole file against the published SHA-256 before it is ever loaded into the native library */
            val got = sha256(part)
            if (!got.equals(m.sha256, ignoreCase = true)) {
                part.delete()
                android.util.Log.w("zfwhisper", "model " + m.id + " sha256 " + got + " != " + m.sha256)
                throw BadHashException("امضای SHA-256 فایل مدل درست نیست (فایل خراب یا دست‌کاری‌شده بود و پاک شد)")
            }
            out.delete()
            if (!part.renameTo(out)) throw IllegalStateException("ذخیرهٔ فایل مدل ممکن نشد")
        } finally { downloading = null }
    }

    private fun fetch(url: String, part: File, total: Long, onProgress: (Long, Long) -> Unit) {
        var u = URL(url); var redirects = 0
        while (true) {
            val have = if (part.exists()) part.length() else 0L
            if (have >= total) return
            val c = u.openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 20000; c.readTimeout = 30000
            c.setRequestProperty("User-Agent", "zirnevis-android")
            if (have > 0) c.setRequestProperty("Range", "bytes=$have-")
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location") ?: throw IllegalStateException("redirect without location")
                c.disconnect(); u = URL(u, loc)
                if (++redirects > 8) throw IllegalStateException("too many redirects")
                continue
            }
            if (code != 200 && code != 206) { c.disconnect(); throw IllegalStateException("HTTP $code") }
            val append = code == 206 && have > 0
            var got = if (append) have else 0L
            c.inputStream.use { ins ->
                FileOutputStream(part, append).use { os ->
                    val buf = ByteArray(256 * 1024); var last = 0L
                    while (true) {
                        if (dlCancel) throw InterruptedException("cancelled")
                        val n = ins.read(buf); if (n < 0) break
                        os.write(buf, 0, n); got += n
                        val now = System.currentTimeMillis()
                        if (now - last > 400) { last = now; onProgress(got, total) }
                    }
                }
            }
            c.disconnect()
            onProgress(got, total)
            if (got < total) throw IllegalStateException("اتصال قطع شد (" + got + " از " + total + ")")
            return
        }
    }

    fun delete(ctx: Context, m: Model) {
        synchronized(this) { if (loadedPath == fileOf(ctx, m).path) release() }
        fileOf(ctx, m).delete(); File(fileOf(ctx, m).path + ".part").delete()
    }

    /** a model file the user picked (copied to a temp file by the WebView) → the app's model folder */
    fun importFile(ctx: Context, m: Model, src: File) {
        if (!magicOk(src)) throw IllegalStateException("این فایل مدل ggml مربوط به whisper.cpp نیست (باید با «ggml-» شروع شود و پسوند .bin داشته باشد)")
        val out = fileOf(ctx, m)
        synchronized(this) { if (loadedPath == out.path) release() }
        out.delete()
        if (!src.renameTo(out)) { src.copyTo(out, true); src.delete() }
    }

    /* ---------- transcription ---------- */
    private val exec = Executors.newSingleThreadScheduledExecutor()
    private var handle = 0L
    private var loadedPath: String? = null
    private var releaseTask: ScheduledFuture<*>? = null
    @Volatile private var activeHandle = 0L

    fun cancel() { val h = activeHandle; if (h != 0L) WhisperLib.nAbort(h, true) }

    private fun release() {
        if (handle != 0L) { WhisperLib.nFree(handle); handle = 0L; loadedPath = null }
    }

    /** reads a 16-bit PCM WAV (16 kHz mono, as the web app makes it) into floats */
    fun readWav(f: File): FloatArray {
        val all = f.readBytes()
        val bb = ByteBuffer.wrap(all).order(ByteOrder.LITTLE_ENDIAN)
        var off = 12; var start = 44; var len = all.size - 44
        while (off + 8 <= all.size) {
            val id = String(all, off, 4, Charsets.ISO_8859_1); val sz = bb.getInt(off + 4)
            if (id == "data") { start = off + 8; len = minOf(sz.toLong() and 0xffffffffL, (all.size - start).toLong()).toInt(); break }
            off += 8 + sz + (sz and 1)
            if (sz < 0) break
        }
        val n = len / 2; val out = FloatArray(n)
        for (i in 0 until n) out[i] = bb.getShort(start + i * 2) / 32768f
        return out
    }

    /** prompt: the end of the previous chunk's text (whisper initial_prompt), or null */
    fun transcribe(ctx: Context, m: Model, wav: File, lang: String, threads: Int, prompt: String?, onProgress: (Int) -> Unit, done: (JSONObject?, String?) -> Unit) {
        exec.execute {
            try {
                releaseTask?.cancel(false)
                if (!WhisperLib.ensure()) throw IllegalStateException("کتابخانهٔ Whisper روی این گوشی بار نشد: " + (WhisperLib.loadError ?: ""))
                val path = fileOf(ctx, m).path
                if (!ready(ctx, m)) throw IllegalStateException("مدل «" + m.id + "» هنوز دانلود نشده است")
                synchronized(this) {
                    if (loadedPath != path) {
                        release()
                        val t0 = System.currentTimeMillis()
                        handle = WhisperLib.nInit(path)
                        if (handle == 0L) throw IllegalStateException("بارگذاری مدل ممکن نشد (حافظهٔ گوشی کافی نیست یا فایل خراب است)")
                        loadedPath = path
                        android.util.Log.i("zfwhisper", "model " + m.id + " loaded in " + (System.currentTimeMillis() - t0) + " ms")
                    }
                }
                val samples = readWav(wav)
                try { wav.delete() } catch (e: Exception) {}
                activeHandle = handle
                val t0 = System.currentTimeMillis()
                val bytes = WhisperLib.nFull(handle, samples, lang.ifEmpty { "auto" }, if (threads > 0) threads else autoThreads(), false, prompt?.takeLast(400)?.ifBlank { null },
                    WhisperLib.Progress { p -> onProgress(p) })
                activeHandle = 0L
                if (bytes == null) { done(null, "cancelled"); return@execute }
                val o = JSONObject(String(bytes, Charsets.UTF_8))
                o.put("ms", System.currentTimeMillis() - t0).put("sec", samples.size / 16000.0).put("variant", WhisperLib.variant ?: "")
                done(o, null)
            } catch (t: Throwable) {
                activeHandle = 0L
                done(null, (t.message ?: t.toString()).take(300))
            } finally {
                releaseTask = exec.schedule(Runnable { synchronized(this) { release() } }, 120, TimeUnit.SECONDS)
            }
        }
    }
}
