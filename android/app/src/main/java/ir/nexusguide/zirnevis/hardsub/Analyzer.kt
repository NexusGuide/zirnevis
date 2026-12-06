package ir.nexusguide.zirnevis.hardsub

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Thresholds, same formulas as the web app's hsThr(). */
class Thr(sens: Int, adaptive: Boolean) {
    val d: Int = (if (adaptive) 26 else 34) + (10 - sens) * 3
    val pres: Double = 0.0035 * (1.6 - sens * 0.1)
    val diff: Double = 0.62 - sens * 0.035
    val minB: Int = if (adaptive) 70 else 110
    val keep: Double = min(0.85, 0.35 + diff)
}

class Analysis(
    val st: ByteArray,      // stroke map of this frame
    val sig: ByteArray,     // strokes also present (±1 px) in the previous analysed frame
    val sigN: Int,
    val present: Boolean,
    val lines: Int,
    val bbox: FloatArray?   // x, y, w, h normalised to the region
)

/** Port of the web app's stroke detector (hsStrokes / hsAnalyze / hsCont) on a luma region (text bright). */
object Analyzer {
    private const val GX = 48
    private const val GY = 8

    fun strokes(L: ByteArray, W: Int, H: Int, t: Thr): ByteArray {
        val st = ByteArray(W * H)
        val maxS = max(3, (H * 0.1).roundToInt())
        val d = t.d
        for (y in 0 until H) {
            val r = y * W
            var x = 2
            while (x < W - 3) {
                val v = L[r + x].toInt() and 255
                if (v - min(L[r + x - 1].toInt() and 255, L[r + x - 2].toInt() and 255) <= d) { x++; continue }
                val e = min(W - 3, x + maxS)
                var sum = 0
                var j = x
                var hit = -1
                while (j <= e) {
                    val q = L[r + j].toInt() and 255
                    sum += q
                    if (q - min(L[r + j + 1].toInt() and 255, L[r + j + 2].toInt() and 255) > d) { hit = j; break }
                    j++
                }
                if (hit < 0 || sum / (hit - x + 1) < t.minB) { x++; continue }
                for (k in x..hit) st[r + k] = 1
                x = hit + 1
            }
        }
        return st
    }

    fun analyze(L: ByteArray, W: Int, H: Int, t: Thr, stat: ByteArray?, prev: ByteArray?): Analysis {
        val n = W * H
        val st = strokes(L, W, H, t)
        if (stat != null && stat.size == n) for (p in 0 until n) if (stat[p].toInt() != 0) st[p] = 0
        var use = st
        if (prev != null && prev.size == n) {
            use = ByteArray(n)
            for (p in W until n - W) if (st[p].toInt() != 0 && (prev[p].toInt() != 0 || prev[p - 1].toInt() != 0 || prev[p + 1].toInt() != 0 || prev[p - W].toInt() != 0 || prev[p + W].toInt() != 0)) use[p] = 1
        }
        val cells = IntArray(GX * GY)
        val rows = IntArray(H)
        var bx0 = W; var bx1 = -1; var by0 = H; var by1 = -1; var cnt = 0
        for (y in 0 until H) {
            val cy = min(GY - 1, y * GY / H)
            val r = y * W
            for (x in 0 until W) {
                if (use[r + x].toInt() == 0) continue
                cells[cy * GX + min(GX - 1, x * GX / W)]++
                cnt++; rows[y]++
                if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y
            }
        }
        val cellA = (W.toDouble() / GX) * (H.toDouble() / GY)
        var on = 0
        for (c in cells) if (c > cellA * 0.05) on++
        var rmax = 0
        for (y in 0 until H) rmax = max(rmax, rows[y])
        val rmin = max(2.0, max(W * 0.01, rmax * 0.25))
        var lines = 0; var inL = false; var ty0 = -1; var ty1 = -1
        for (y in 0 until H) {
            val a = rows[y] > rmin
            if (a && !inL) lines++
            inL = a
            if (a) { if (ty0 < 0) ty0 = y; ty1 = y }
        }
        if (ty0 >= 0 && bx1 >= 0) { by0 = max(by0, ty0 - 2); by1 = min(by1, ty1 + 2) }
        val pres = cnt.toDouble() / n
        val bbox = if (bx1 >= 0 && by1 >= by0) floatArrayOf(bx0.toFloat() / W, by0.toFloat() / H, (bx1 - bx0 + 1).toFloat() / W, (by1 - by0 + 1).toFloat() / H) else null
        return Analysis(st, use, cnt, pres > t.pres && on >= 2, max(1, min(4, lines)), bbox)
    }

    /** share of sig's stroke pixels that also appear (±1 px) in map */
    fun cont(sig: ByteArray?, map: ByteArray?, W: Int): Double {
        if (sig == null || map == null || sig.size != map.size) return 0.0
        val n = sig.size
        var c = 0; var h = 0
        for (p in W + 1 until n - W - 1) {
            if (sig[p].toInt() == 0) continue
            c++
            if (map[p].toInt() != 0 || map[p - 1].toInt() != 0 || map[p + 1].toInt() != 0 || map[p - W].toInt() != 0 || map[p + W].toInt() != 0) h++
        }
        return if (c > 0) h.toDouble() / c else 0.0
    }

    /** box-average downscale of a luma image */
    fun downscale(src: ByteArray, sw: Int, sh: Int, dw: Int, dh: Int): ByteArray {
        if (sw == dw && sh == dh) return src.copyOf()
        val out = ByteArray(dw * dh)
        for (y in 0 until dh) {
            val y0 = y * sh / dh
            val y1 = max(y0 + 1, (y + 1) * sh / dh)
            for (x in 0 until dw) {
                val x0 = x * sw / dw
                val x1 = max(x0 + 1, (x + 1) * sw / dw)
                var s = 0; var k = 0
                var yy = y0
                while (yy < y1) {
                    val r = yy * sw
                    var xx = x0
                    while (xx < x1) { s += src[r + xx].toInt() and 255; k++; xx++ }
                    yy++
                }
                out[y * dw + x] = (s / max(1, k)).toByte()
            }
        }
        return out
    }
}
