package ir.nexusguide.zirnevis.hardsub

import android.content.Context
import android.net.Uri
import android.os.Process
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class JobControl {
    val cancel = AtomicBoolean(false)
    val pause = AtomicBoolean(false)
    val enough = AtomicBoolean(false)
    fun stopped(): Boolean = cancel.get() || enough.get()
    fun waitIfPaused() { while (pause.get() && !stopped()) try { Thread.sleep(60) } catch (_: InterruptedException) { return } }
}

class HsOptions(
    val uri: Uri,
    val rx: Double, val ry: Double, val rw: Double, val rh: Double,
    val ranges: List<DoubleArray>,
    val engine: String,      // "mlkit" | "tess"
    val script: String,      // latin | chinese | japanese | korean | devanagari
    val tessLangs: String,   // e.g. "fas+eng"
    val preset: String,      // max | balanced | fast
    val pol: String,         // light | dark
    val sens: Int,
    val adaptive: Boolean,
    val logo: Boolean,
    val logoPct: Double,
    val maxCues: Int,
    val workers: Int,
    val decoders: Int
)

private class Read(val text: String, val conf: Double, val w: Double)

private class NCue(val key: Int) {
    var start = 0.0
    var end = -1.0
    var last = 0.0
    var n = 0
    var sig: ByteArray? = null
    var sigN = 0
    var fused: ByteArray? = null
    var fusedN = 0
    var snaps = 0
    var firstSnap: Snapshot? = null
    var bbox: FloatArray? = null
    var lines = 1
    var pos: DoubleArray? = null
    val reads = ArrayList<Read>()
    @Volatile var closed = false
}

private class Seg(val a: Double, val b: Double) {
    @Volatile var done = a
    @Volatile var finished = false
    @Volatile var codec = ""
}

/**
 * Native hard-subtitle extraction:
 *  - N parallel MediaCodec decoders, each on its own slice of the video, every frame decoded in order (no seeking);
 *  - per analysed frame: subtitle box cut from the luma plane, stroke map (same detector as the web app), change detection;
 *  - per subtitle line: frames fused (pixel-wise min, the moving background fades, the text stays), upscaled, sharpened
 *    or binarised, and read by a pool of OCR workers (ML Kit v2 or Tesseract 5), several reads per line for voting.
 */
class HardsubJob(private val ctx: Context, val id: String, private val o: HsOptions, private val emit: (String, JSObject) -> Unit) {
    val ctl = JobControl()
    private val cues = Collections.synchronizedList(ArrayList<NCue>())
    private val keyGen = AtomicInteger(0)
    private val framesDecoded = AtomicLong(0)
    private val framesAnalyzed = AtomicLong(0)
    private val ocrQueued = AtomicInteger(0)
    private val ocrDone = AtomicInteger(0)
    private val ocrErrors = AtomicInteger(0)
    private val closedWithText = AtomicInteger(0)
    @Volatile private var lastErr = ""
    @Volatile private var stageText = ""
    private val thr = Thr(o.sens, o.adaptive)
    private var segs: List<Seg> = listOf()
    private lateinit var pool: ExecutorService
    private val readers = Collections.synchronizedList(ArrayList<OcrReader>())
    private val local = ThreadLocal<OcrReader?>()
    private var slots = Semaphore(16)
    private var nWorkers = 2
    private var nDec = 1
    private var rate = 0.0
    private var videoFps = 25.0
    @Volatile private var staticMask: ByteArray? = null
    private var t0 = 0L
    private var dispW = 0
    private var dispH = 0
    private var durSec = 0.0

    private fun reader(): OcrReader {
        local.get()?.let { return it }
        val r: OcrReader = if (o.engine == "tess") TessReader(TessData.base(ctx).absolutePath, o.tessLangs) else MlKitReader(o.script)
        readers.add(r); local.set(r)
        return r
    }

    private fun stage(t: String) { stageText = t; progress(true) }

    fun run(): JSObject {
        t0 = System.currentTimeMillis()
        val cores = Runtime.getRuntime().availableProcessors()
        stage("آماده‌سازی موتور بومی…")
        val info: VideoInfo = FrameDecoder(ctx, o.uri, false).use { d ->
            val vi = d.info
            if (vi.fps > 1) videoFps = vi.fps
            if (o.logo) {
                stage("بررسی لوگو و نوشته‌های ثابت…")
                try { staticMask = computeStatic(d, vi) } catch (_: Exception) {}
            }
            vi
        }
        dispW = if (info.rotation == 90 || info.rotation == 270) info.height else info.width
        dispH = if (info.rotation == 90 || info.rotation == 270) info.width else info.height
        val dur = if (info.durationUs > 0) info.durationUs / 1e6 else (o.ranges.maxOfOrNull { it[1] } ?: 0.0)
        val ranges = (if (o.ranges.isEmpty()) listOf(doubleArrayOf(0.0, dur)) else o.ranges)
            .map { doubleArrayOf(max(0.0, it[0]), if (it[1] <= 0 || (dur > 0 && it[1] > dur)) dur else it[1]) }
            .filter { it[1] - it[0] > 0.05 }
        durSec = dur
        rate = when (o.preset) { "fast" -> 6.0; "balanced" -> 12.0; else -> 0.0 }

        if (o.engine == "tess") {
            stage("آماده کردن Tesseract بومی…")
            TessData.ensure(ctx, o.tessLangs.split('+').filter { it.isNotBlank() }) { stage(it) }
        }
        val decWant = if (o.decoders > 0) o.decoders else when (o.preset) { "fast" -> 3; "balanced" -> 2; else -> 3 }
        nDec = max(1, min(decWant, max(1, cores / 3)))
        nWorkers = if (o.workers > 0) o.workers else if (o.engine == "tess") max(2, min(6, cores - 1)) else max(2, min(6, cores - nDec))
        slots = Semaphore(nWorkers * 4)
        pool = Executors.newFixedThreadPool(nWorkers) { r -> Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_DEFAULT); r.run() }, "ocr-worker").apply { isDaemon = true } }
        // one reader per worker thread, created in parallel up front
        stage(if (o.engine == "tess") "بارگذاری Tesseract روی " + nWorkers + " رشته…" else "بارگذاری ML Kit روی " + nWorkers + " رشته…")
        val latch = CountDownLatch(nWorkers)
        val warm = (0 until nWorkers).map { pool.submit(Runnable { try { reader() } catch (e: Exception) { lastErr = e.message ?: e.toString() } finally { latch.countDown() }; try { latch.await(20, TimeUnit.SECONDS) } catch (_: Exception) {} }) }
        warm.forEach { try { it.get(60, TimeUnit.SECONDS) } catch (_: Exception) {} }
        if (readers.isEmpty()) { pool.shutdownNow(); throw IllegalStateException("OCR engine failed: $lastErr") }

        // slices: each decoder gets one continuous part (≥ 30 s) of the requested ranges
        val total = ranges.sumOf { it[1] - it[0] }
        val pieces = ArrayList<Seg>()
        val per = max(30.0, total / nDec)
        for (r in ranges) {
            var a = r[0]
            while (r[1] - a > 0.05) {
                val b = if (r[1] - a < per * 1.5) r[1] else a + per
                pieces.add(Seg(a, b)); a = b
            }
        }
        segs = pieces
        nDec = max(1, min(nDec, segs.size))
        stage("")
        val decPool = Executors.newFixedThreadPool(nDec) { r -> Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_DISPLAY); r.run() }, "decoder").apply { isDaemon = true } }
        val futs: List<Future<*>> = segs.map { s -> decPool.submit(Runnable { scanSeg(s) }) }
        var fatal: Throwable? = null
        while (futs.any { !it.isDone }) { try { Thread.sleep(250) } catch (_: Exception) {}; progress(false) }
        for (f in futs) try { f.get() } catch (e: Exception) { fatal = e.cause ?: e }
        decPool.shutdown()
        if (fatal != null && framesDecoded.get() == 0L) { pool.shutdownNow(); closeReaders(); throw RuntimeException(fatal.message ?: fatal.toString(), fatal) }
        // OCR still running
        while (ocrDone.get() < ocrQueued.get() && !ctl.cancel.get()) { try { Thread.sleep(120) } catch (_: Exception) {}; progress(false) }
        pool.shutdown()
        try { pool.awaitTermination(if (ctl.cancel.get()) 2 else 30, TimeUnit.SECONDS) } catch (_: Exception) {}
        closeReaders()
        progress(true)
        return result(fatal)
    }

    private fun closeReaders() { synchronized(readers) { readers.forEach { try { it.close() } catch (_: Exception) {} }; readers.clear() } }

    private fun result(fatal: Throwable?): JSObject {
        val out = JSObject()
        val arr = JSArray()
        val list = synchronized(cues) { cues.toList() }.sortedBy { it.start }
        for (c in list) arr.put(cueJson(c))
        out.put("cues", arr)
        val rem = JSArray()
        for (s in segs) if (!s.finished && s.b - s.done > 0.05) rem.put(JSArray().apply { put(s.done); put(s.b) })
        out.put("remaining", rem)
        out.put("status", if (ctl.cancel.get()) "cancelled" else if (ctl.enough.get()) "preview" else "done")
        val sec = (System.currentTimeMillis() - t0) / 1000.0
        out.put("sec", sec)
        out.put("frames", framesDecoded.get())
        out.put("analyzed", framesAnalyzed.get())
        out.put("decodeFps", if (sec > 0) framesDecoded.get() / sec else 0.0)
        out.put("ocrReads", ocrDone.get())
        out.put("ocrErrors", ocrErrors.get())
        out.put("workers", nWorkers)
        out.put("decoders", nDec)
        out.put("engine", o.engine)
        out.put("width", dispW)
        out.put("height", dispH)
        out.put("duration", durSec)
        out.put("analysisFps", if (rate > 0) rate else videoFps)
        out.put("codecs", JSArray().apply { segs.map { it.codec }.distinct().forEach { put(it) } })
        if (fatal != null) out.put("warning", fatal.message ?: fatal.toString())
        if (lastErr.isNotEmpty()) out.put("lastError", lastErr)
        return out
    }

    private var lastProg = 0L
    private fun progress(force: Boolean) {
        val now = System.currentTimeMillis()
        if (!force && now - lastProg < 250) return
        lastProg = now
        val total = segs.sumOf { it.b - it.a }
        val done = segs.sumOf { (if (it.finished) it.b else it.done) - it.a }
        val sec = (now - t0) / 1000.0
        val p = JSObject()
        p.put("id", id)
        p.put("frac", if (total > 0) min(1.0, done / total) else 0.0)
        p.put("stage", stageText)
        p.put("frames", framesDecoded.get())
        p.put("decodeFps", if (sec > 0) framesDecoded.get() / sec else 0.0)
        p.put("ocrDone", ocrDone.get())
        p.put("ocrQueued", ocrQueued.get())
        p.put("cues", cues.size)
        p.put("workers", nWorkers)
        p.put("decoders", nDec)
        p.put("paused", ctl.pause.get())
        p.put("elapsed", sec)
        emit("progress", p)
    }

    private fun cueJson(c: NCue): JSObject {
        val j = JSObject()
        j.put("id", id); j.put("key", c.key); j.put("start", c.start)
        j.put("end", if (c.end >= 0) c.end else c.last); j.put("closed", c.closed)
        val rs = JSArray()
        synchronized(c) { for (r in c.reads) rs.put(JSObject().apply { put("text", r.text); put("conf", r.conf); put("w", r.w) }) }
        j.put("reads", rs)
        c.pos?.let { p -> j.put("pos", JSObject().apply { put("x", p[0]); put("y", p[1]); put("h", p[2]); put("lines", p[3].toInt()) }) }
        return j
    }

    private fun analysisDims(cw: Int, ch: Int): IntArray {
        val aw = min(640, cw)
        return intArrayOf(aw, max(8, (ch.toDouble() * aw / cw).roundToInt()))
    }

    private fun computeStatic(d: FrameDecoder, info: VideoInfo): ByteArray? {
        val dur = info.durationUs / 1e6
        if (dur <= 0) return null
        val cutter = RegionCutter(info.rotation, o.rx, o.ry, o.rw, o.rh, o.pol == "dark")
        val k = min(30, max(10, (dur / 4).roundToInt()))
        var freq: IntArray? = null
        var aw = 0; var ah = 0; var n = 0
        for (i in 0 until k) {
            if (ctl.cancel.get()) return null
            val t = dur * (0.03 + 0.94 * i / max(1, k - 1))
            d.grab((t * 1e6).toLong()) { img, _ ->
                val crop = cutter.cut(img)
                val dims = analysisDims(cutter.outW, cutter.outH)
                if (freq == null) { aw = dims[0]; ah = dims[1]; freq = IntArray(aw * ah) }
                if (dims[0] == aw && dims[1] == ah) {
                    val st = Analyzer.strokes(Analyzer.downscale(crop, cutter.outW, cutter.outH, aw, ah), aw, ah, thr)
                    val f = freq!!
                    for (p in st.indices) if (st[p].toInt() != 0) f[p]++
                    n++
                }
            }
        }
        val f = freq ?: return null
        if (n < 4) return null
        val lim = max(o.logoPct / 100.0, 0.5) * n
        val st = ByteArray(f.size)
        var m = 0
        for (p in f.indices) if (f[p] > lim) { st[p] = 1; m++ }
        if (m <= 8) return null
        val out = st.copyOf()
        for (p in aw until st.size - aw) if (st[p].toInt() == 0 && (st[p - 1].toInt() != 0 || st[p + 1].toInt() != 0 || st[p - aw].toInt() != 0 || st[p + aw].toInt() != 0)) out[p] = 1
        return out
    }

    private fun scanSeg(s: Seg) {
        if (ctl.stopped()) return
        var dec: FrameDecoder? = null
        try {
            dec = try { FrameDecoder(ctx, o.uri, false) } catch (e: Exception) { FrameDecoder(ctx, o.uri, true) }
            s.codec = dec.codecName
            try {
                scanWith(dec, s)
            } catch (e: NoImageException) {
                dec.close()
                dec = FrameDecoder(ctx, o.uri, true)
                s.codec = dec.codecName
                scanWith(dec, s)
            }
        } catch (e: Exception) {
            lastErr = e.message ?: e.toString()
            throw e
        } finally {
            dec?.close()
        }
    }

    private fun scanWith(dec: FrameDecoder, s: Seg) {
        val info = dec.info
        val cutter = RegionCutter(info.rotation, o.rx, o.ry, o.rw, o.rh, o.pol == "dark")
        val step = if (rate > 0) 1.0 / rate else 0.0
        val fps = if (rate > 0) rate else videoFps
        val fuseN = max(2, min(8, (fps * 0.25).roundToInt()))
        val second = o.preset == "max"
        var cur: NCue? = null
        var prevSt: ByteArray? = null
        var prevT = -1.0
        var lastA = -1e9
        var aw = 0; var ah = 0

        fun posOf(bb: FloatArray?, lines: Int): DoubleArray? {
            if (bb == null) return null
            var cx = o.rx + (bb[0] + bb[2] / 2) * o.rw
            if (abs(cx - 0.5) < 0.08) cx = 0.5
            return doubleArrayOf(cx, o.ry + (bb[1] + bb[3]) * o.rh, bb[3] * o.rh, lines.toDouble())
        }

        fun snapshot(c: NCue, snap: Snapshot, weight: Double) {
            c.snaps++
            val variants = when {
                o.preset == "fast" -> intArrayOf(if (o.engine == "tess") 1 else 0)
                o.engine == "tess" -> intArrayOf(1, 0)
                else -> intArrayOf(0, 1)
            }
            val target = if (o.engine == "tess") 52 else 44
            for ((vi, v) in variants.withIndex()) {
                while (!slots.tryAcquire(100, TimeUnit.MILLISECONDS)) { if (ctl.cancel.get()) return; ctl.waitIfPaused() }
                ocrQueued.incrementAndGet()
                val w = weight * (if (vi == 0) 1.0 else 0.9)
                try {
                    pool.execute {
                        try {
                            if (!ctl.cancel.get()) {
                                val bmp = OcrPrep.build(snap, v, target)
                                val r = reader().read(bmp)
                                bmp.recycle()
                                val text = r.text.trim()
                                if (text.isNotEmpty()) {
                                    synchronized(c) { c.reads.add(Read(text, r.conf, w)) }
                                    if (r.lines > 0) { c.lines = r.lines; c.pos?.let { it[3] = r.lines.toDouble() } }
                                }
                            }
                        } catch (e: Throwable) {
                            ocrErrors.incrementAndGet(); lastErr = e.message ?: e.toString()
                        } finally {
                            slots.release()
                            ocrDone.incrementAndGet()
                            if (c.closed) {
                                emit("cue", cueJson(c))
                                if (o.maxCues > 0 && synchronized(c) { c.reads.isNotEmpty() } && c.snaps > 0) checkEnough()
                            }
                        }
                    }
                } catch (e: Exception) { slots.release(); ocrDone.incrementAndGet() }
            }
        }

        fun fuse(c: NCue, crop: ByteArray, bb: FloatArray?) {
            if (c.snaps >= 2 || (c.snaps >= 1 && !second)) return
            val f = c.fused
            if (f == null || f.size != crop.size) { c.fused = crop.copyOf(); c.fusedN = 1 }
            else {
                for (i in f.indices) { val a = f[i].toInt() and 255; val b = crop[i].toInt() and 255; if (b < a) f[i] = crop[i] }
                c.fusedN++
            }
            if (bb != null) c.bbox = bb
            if (c.fusedN >= fuseN && (c.snaps == 0 || (second && c.snaps == 1))) {
                snapshot(c, Snapshot(c.fused!!, cutter.outW, cutter.outH, c.bbox, c.lines), if (c.snaps == 0) 1.2 else 1.0)
                c.fused = null; c.fusedN = 0
            }
        }

        fun close(c: NCue) {
            if (c.snaps == 0) {
                val f = c.fused
                val snap = if (f != null) Snapshot(f, cutter.outW, cutter.outH, c.bbox, c.lines) else c.firstSnap
                if (snap != null) snapshot(c, snap, 1.0)
            }
            c.fused = null; c.firstSnap = null; c.sig = null
            c.closed = true
            emit("cue", cueJson(c))
        }

        fun open(a: Analysis, t: Double, crop: ByteArray): NCue {
            val c = NCue(keyGen.incrementAndGet())
            c.start = if (prevT >= 0) (prevT + t) / 2 else t
            c.last = t; c.n = 1; c.sig = a.sig; c.sigN = a.sigN
            c.bbox = a.bbox; c.lines = a.lines
            c.firstSnap = Snapshot(crop, cutter.outW, cutter.outH, a.bbox, a.lines)
            c.pos = posOf(a.bbox, a.lines)
            cues.add(c)
            return c
        }

        val startUs = (s.a * 1e6).toLong()
        val endUs = (s.b * 1e6).toLong()
        dec.scan(startUs, endUs, ctl) { img, pts ->
            framesDecoded.incrementAndGet()
            val t = pts / 1e6
            s.done = t
            if (step > 0 && t - lastA < step - 0.004) return@scan true
            lastA = t
            val crop = cutter.cut(img)
            val cw = cutter.outW; val ch = cutter.outH
            if (aw == 0) { val d = analysisDims(cw, ch); aw = d[0]; ah = d[1] }
            val L = Analyzer.downscale(crop, cw, ch, aw, ah)
            val sm = staticMask
            val a = Analyzer.analyze(L, aw, ah, thr, if (sm != null && sm.size == aw * ah) sm else null, prevSt)
            framesAnalyzed.incrementAndGet()
            val c = cur
            if (c != null) {
                val keeps = Analyzer.cont(c.sig, a.st, aw) >= thr.keep
                val extra = a.present && Analyzer.cont(a.sig, c.sig, aw) < 0.55
                if (keeps && !extra) {
                    c.last = t; c.n++
                    if (c.n == 2) {
                        // drop strokes of the first sample that did not stay (background)
                        val sig = c.sig!!
                        val keep = ByteArray(sig.size); var kc = 0
                        for (p in aw until sig.size - aw) if (sig[p].toInt() != 0 && (a.st[p].toInt() != 0 || a.st[p - 1].toInt() != 0 || a.st[p + 1].toInt() != 0 || a.st[p - aw].toInt() != 0 || a.st[p + aw].toInt() != 0)) { keep[p] = 1; kc++ }
                        if (kc > max(1, c.sigN) * 0.5) { c.sig = keep; c.sigN = kc }
                    }
                    fuse(c, crop, a.bbox)
                } else {
                    c.end = (prevT + t) / 2
                    close(c); cur = null
                    if (a.present) cur = open(a, t, crop)
                }
            } else if (a.present && prevSt != null) cur = open(a, t, crop)
            prevT = t; prevSt = a.st
            !ctl.stopped()
        }
        val c = cur
        if (c != null) { c.end = c.last + (if (step > 0) step else 1.0 / videoFps); close(c) }
        if (!ctl.stopped()) { s.finished = true; s.done = s.b }
    }

    private fun checkEnough() {
        if (o.maxCues <= 0) return
        var n = 0
        synchronized(cues) { for (c in cues) if (c.closed && synchronized(c) { c.reads.isNotEmpty() }) n++ }
        if (n >= o.maxCues) ctl.enough.set(true)
    }
}
