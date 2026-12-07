package ir.nexusguide.zirnevis.hardsub

import android.content.Context
import android.graphics.Bitmap
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.devanagari.DevanagariTextRecognizerOptions
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class OcrRead(val text: String, val conf: Double, val lines: Int)

interface OcrReader : Closeable {
    fun read(bmp: Bitmap): OcrRead
}

/** Google ML Kit Text Recognition v2, bundled model, one recognizer + its own executor per worker thread. */
class MlKitReader(script: String) : OcrReader {
    private val exec: ExecutorService = Executors.newSingleThreadExecutor()
    private val rec: TextRecognizer = when (script) {
        "chinese" -> TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().setExecutor(exec).build())
        "japanese" -> TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().setExecutor(exec).build())
        "korean" -> TextRecognition.getClient(KoreanTextRecognizerOptions.Builder().setExecutor(exec).build())
        "devanagari" -> TextRecognition.getClient(DevanagariTextRecognizerOptions.Builder().setExecutor(exec).build())
        else -> TextRecognition.getClient(TextRecognizerOptions.Builder().setExecutor(exec).build())
    }

    override fun read(bmp: Bitmap): OcrRead {
        val res = Tasks.await(rec.process(InputImage.fromBitmap(bmp, 0)), 30, TimeUnit.SECONDS)
        val lines = ArrayList<com.google.mlkit.vision.text.Text.Line>()
        for (b in res.textBlocks) lines.addAll(b.lines)
        // top-to-bottom, then by x so a line split in two blocks stays in order
        lines.sortWith(compareBy({ (it.boundingBox?.centerY() ?: 0) / 12 }, { it.boundingBox?.left ?: 0 }))
        val out = ArrayList<String>()
        var confSum = 0.0; var confN = 0
        var lastY = Int.MIN_VALUE
        val sb = StringBuilder()
        for (l in lines) {
            val y = (l.boundingBox?.centerY() ?: 0) / 12
            if (y != lastY && sb.isNotEmpty()) { out.add(sb.toString()); sb.setLength(0) }
            if (sb.isNotEmpty()) sb.append(' ')
            sb.append(l.text)
            lastY = y
            val c = l.confidence.toDouble()
            if (c > 0) { confSum += c; confN++ }
        }
        if (sb.isNotEmpty()) out.add(sb.toString())
        val conf = if (confN > 0) confSum / confN * 100.0 else 80.0
        return OcrRead(out.joinToString("\n").trim(), conf, max(1, out.size))
    }

    override fun close() {
        try { rec.close() } catch (_: Exception) {}
        exec.shutdown()
    }
}

/** Tesseract 5 (Tesseract4Android, LSTM "best" models): one instance per worker thread. */
class TessReader(dataPath: String, langs: String) : OcrReader {
    private val api = TessBaseAPI()

    init {
        if (!api.init(dataPath, langs, TessBaseAPI.OEM_LSTM_ONLY)) { api.recycle(); throw IllegalStateException("Tesseract init failed for $langs") }
        api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_BLOCK)
        api.setVariable("preserve_interword_spaces", "1")
        api.setVariable("user_defined_dpi", "300")
    }

    override fun read(bmp: Bitmap): OcrRead {
        api.setImage(bmp)
        val t = (api.getUTF8Text() ?: "").trim()
        val c = api.meanConfidence().toDouble()
        api.clear()
        val lines = t.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
        return OcrRead(lines.joinToString("\n"), c, max(1, lines.size))
    }

    override fun close() { try { api.recycle() } catch (_: Exception) {} }
}

object TessData {
    fun base(ctx: Context): File = File(ctx.filesDir, "tesseract")
    private fun dir(ctx: Context): File = File(base(ctx), "tessdata").also { it.mkdirs() }

    fun bundled(ctx: Context): List<String> = try { (ctx.assets.list("tessdata") ?: arrayOf()).filter { it.endsWith(".traineddata") }.map { it.removeSuffix(".traineddata") } } catch (_: Exception) { listOf() }

    fun ready(ctx: Context): List<String> = (dir(ctx).listFiles() ?: arrayOf()).filter { it.name.endsWith(".traineddata") && it.length() > 1000 }.map { it.name.removeSuffix(".traineddata") }

    /** copies bundled models out of the APK, downloads any other language once (tessdata_best). */
    fun ensure(ctx: Context, langs: List<String>, stage: (String) -> Unit) {
        val d = dir(ctx)
        for (l in langs) {
            val f = File(d, "$l.traineddata")
            if (f.exists() && f.length() > 1000) continue
            val tmp = File(d, "$l.part")
            var ok = false
            try {
                ctx.assets.open("tessdata/$l.traineddata").use { inp -> FileOutputStream(tmp).use { inp.copyTo(it, 1 shl 16) } }
                ok = true
            } catch (_: Exception) {}
            if (!ok) {
                val urls = listOf(
                    "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_best@main/$l.traineddata",
                    "https://github.com/tesseract-ocr/tessdata_best/raw/main/$l.traineddata",
                    "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@main/$l.traineddata"
                )
                for (u in urls) {
                    try {
                        stage("بارگیری مدل Tesseract «$l» (فقط بار اول)…")
                        var c = URL(u).openConnection() as HttpURLConnection
                        c.connectTimeout = 15000; c.readTimeout = 30000; c.instanceFollowRedirects = true
                        var hops = 0
                        while (c.responseCode in 300..399 && hops++ < 5) {
                            val loc = c.getHeaderField("Location") ?: break
                            c.disconnect(); c = URL(URL(u), loc).openConnection() as HttpURLConnection
                        }
                        if (c.responseCode != 200) { c.disconnect(); continue }
                        c.inputStream.use { inp -> FileOutputStream(tmp).use { inp.copyTo(it, 1 shl 16) } }
                        c.disconnect()
                        if (tmp.length() > 1000) { ok = true; break }
                    } catch (_: Exception) {}
                }
            }
            if (!ok) { tmp.delete(); throw IllegalStateException("مدل Tesseract «$l» پیدا نشد و بارگیری هم ممکن نشد.") }
            tmp.renameTo(f)
        }
    }
}

/** A snapshot of the subtitle box (text bright, full resolution) plus where the text sits in it. */
class Snapshot(val img: ByteArray, val w: Int, val h: Int, val bbox: FloatArray?, val lines: Int)

/** Upscale + sharpen + contrast (variant 0) or upscale + Otsu binarisation (variant 1); dark text on white. */
object OcrPrep {
    fun build(s: Snapshot, variant: Int, targetLineH: Int, padFrac: Float = 1f): Bitmap {
        val bb = s.bbox ?: floatArrayOf(0f, 0f, 1f, 1f)
        val padX = 0.04f * s.w * padFrac
        val padY = 0.18f * s.h * padFrac
        val x0 = max(0, (bb[0] * s.w - padX).roundToInt())
        val y0 = max(0, (bb[1] * s.h - padY).roundToInt())
        val x1 = min(s.w, ((bb[0] + bb[2]) * s.w + padX).roundToInt())
        val y1 = min(s.h, ((bb[1] + bb[3]) * s.h + padY).roundToInt())
        val w = max(8, x1 - x0); val h = max(8, y1 - y0)
        val lineH = max(6f, bb[3] * s.h / max(1, s.lines))
        var k = min(4f, max(1f, targetLineH / lineH))
        k = min(k, 3200f / w)
        k = max(k, 0.5f)
        val W = max(8, (w * k).roundToInt()); val H = max(8, (h * k).roundToInt())
        // bilinear resample of the sub-rectangle
        val up = IntArray(W * H)
        for (y in 0 until H) {
            val sy = (y + 0.5f) / k - 0.5f
            val iy = min(h - 1, max(0, sy.toInt())); val iy1 = min(h - 1, iy + 1); val fy = min(1f, max(0f, sy - iy))
            for (x in 0 until W) {
                val sx = (x + 0.5f) / k - 0.5f
                val ix = min(w - 1, max(0, sx.toInt())); val ix1 = min(w - 1, ix + 1); val fx = min(1f, max(0f, sx - ix))
                val a = s.img[(y0 + iy) * s.w + x0 + ix].toInt() and 255
                val b = s.img[(y0 + iy) * s.w + x0 + ix1].toInt() and 255
                val c = s.img[(y0 + iy1) * s.w + x0 + ix].toInt() and 255
                val d = s.img[(y0 + iy1) * s.w + x0 + ix1].toInt() and 255
                up[y * W + x] = ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy).roundToInt()
            }
        }
        val out = IntArray(W * H)
        if (variant == 1) {
            // Otsu over the box: text (bright) → black, everything else → white
            val hist = IntArray(256)
            for (v in up) hist[v]++
            val thr = otsu(hist, W * H)
            for (i in up.indices) out[i] = if (up[i] > thr) 0 else 255
            despeckle(out, W, H)
        } else {
            // unsharp mask (3x3 box), then 1%..99% contrast stretch, then invert → dark text on light
            val sh = IntArray(W * H)
            for (y in 0 until H) for (x in 0 until W) {
                var s2 = 0; var n = 0
                for (dy in -1..1) { val yy = y + dy; if (yy < 0 || yy >= H) continue; for (dx in -1..1) { val xx = x + dx; if (xx < 0 || xx >= W) continue; s2 += up[yy * W + xx]; n++ } }
                val v = up[y * W + x]
                sh[y * W + x] = min(255, max(0, (v * 1.8 - (s2.toDouble() / n) * 0.8).roundToInt()))
            }
            val hist = IntArray(256)
            for (v in sh) hist[v]++
            val lo = pct(hist, W * H, 0.01); val hi = max(lo + 1, pct(hist, W * H, 0.99))
            for (i in sh.indices) { val v = min(255, max(0, (sh[i] - lo) * 255 / (hi - lo))); out[i] = 255 - v }
        }
        // white border so glyphs never touch the edge
        val P = max(8, H / 6)
        val BW = W + 2 * P; val BH = H + 2 * P
        val px = IntArray(BW * BH) { -1 }
        for (y in 0 until H) for (x in 0 until W) { val v = out[y * W + x]; px[(y + P) * BW + x + P] = (0xFF shl 24) or (v shl 16) or (v shl 8) or v }
        return Bitmap.createBitmap(px, BW, BH, Bitmap.Config.ARGB_8888)
    }

    private fun pct(hist: IntArray, n: Int, p: Double): Int {
        val lim = (n * p).toLong(); var acc = 0L
        for (i in 0..255) { acc += hist[i]; if (acc > lim) return i }
        return 255
    }

    private fun otsu(hist: IntArray, n: Int): Int {
        var sum = 0.0
        for (i in 0..255) sum += i.toDouble() * hist[i]
        var sumB = 0.0; var wB = 0.0; var best = 0.0; var thr = 128
        for (t in 0..255) {
            wB += hist[t]; if (wB == 0.0) continue
            val wF = n - wB; if (wF <= 0) break
            sumB += t.toDouble() * hist[t]
            val mB = sumB / wB; val mF = (sum - sumB) / wF
            val between = wB * wF * (mB - mF) * (mB - mF)
            if (between > best) { best = between; thr = t }
        }
        return thr
    }

    /** removes isolated black pixels (salt noise after thresholding) */
    private fun despeckle(a: IntArray, W: Int, H: Int) {
        for (y in 1 until H - 1) for (x in 1 until W - 1) {
            val i = y * W + x
            if (a[i] != 0) continue
            var nb = 0
            if (a[i - 1] == 0) nb++; if (a[i + 1] == 0) nb++; if (a[i - W] == 0) nb++; if (a[i + W] == 0) nb++
            if (nb == 0) a[i] = 255
        }
    }
}
