package ir.nexusguide.zirnevis.hardsub

import android.content.Context
import android.media.Image
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import java.io.Closeable
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class VideoInfo(val durationUs: Long, val width: Int, val height: Int, val rotation: Int, val fps: Double, val mime: String)

class NoImageException : RuntimeException("decoder gives no YUV images")

/** Sequential hardware (MediaCodec) decoding to YUV Images; the caller reads only the luma plane. */
class FrameDecoder(ctx: Context, uri: Uri, softwareOnly: Boolean) : Closeable {
    private val ex = MediaExtractor()
    private val codec: MediaCodec
    val info: VideoInfo
    val codecName: String
    private val bi = MediaCodec.BufferInfo()

    init {
        ex.setDataSource(ctx, uri, null)
        var track = -1
        var fmt: MediaFormat? = null
        for (i in 0 until ex.trackCount) {
            val f = ex.getTrackFormat(i)
            if ((f.getString(MediaFormat.KEY_MIME) ?: "").startsWith("video/")) { track = i; fmt = f; break }
        }
        if (track < 0 || fmt == null) { ex.release(); throw IllegalStateException("no video track") }
        ex.selectTrack(track)
        val mime = fmt.getString(MediaFormat.KEY_MIME)!!
        val rot = if (fmt.containsKey("rotation-degrees")) fmt.getInteger("rotation-degrees") else 0
        val dur = if (fmt.containsKey(MediaFormat.KEY_DURATION)) fmt.getLong(MediaFormat.KEY_DURATION) else 0L
        val fps = try { if (fmt.containsKey(MediaFormat.KEY_FRAME_RATE)) fmt.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble() else 0.0 } catch (_: Exception) { try { fmt.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble() } catch (_: Exception) { 0.0 } }
        info = VideoInfo(dur, fmt.getInteger(MediaFormat.KEY_WIDTH), fmt.getInteger(MediaFormat.KEY_HEIGHT), ((rot % 360) + 360) % 360, fps, mime)
        val name = if (softwareOnly) softwareDecoder(mime) else null
        codec = if (name != null) MediaCodec.createByCodecName(name) else MediaCodec.createDecoderByType(mime)
        codecName = codec.name
        fmt.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
        try { fmt.setInteger(MediaFormat.KEY_PRIORITY, 1) } catch (_: Exception) {}
        try { fmt.setInteger(MediaFormat.KEY_OPERATING_RATE, Short.MAX_VALUE.toInt()) } catch (_: Exception) {}
        try {
            codec.configure(fmt, null, null, 0)
        } catch (e: Exception) {
            // some decoders refuse the operating-rate hint
            fmt.setInteger(MediaFormat.KEY_OPERATING_RATE, 0)
            codec.configure(fmt, null, null, 0)
        }
        codec.start()
    }

    /** Decodes [startUs, endUs) in display order; onFrame returns false to stop. Returns the last pts handed out. */
    fun scan(startUs: Long, endUs: Long, ctl: JobControl, onFrame: (Image, Long) -> Boolean): Long {
        if (startUs > 0) ex.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        var inEos = false
        var lastPts = startUs
        var noImg = 0
        var gotImg = 0
        while (true) {
            ctl.waitIfPaused()
            if (ctl.stopped()) break
            if (!inEos) {
                val ii = codec.dequeueInputBuffer(4000)
                if (ii >= 0) {
                    val buf = codec.getInputBuffer(ii)!!
                    val n = ex.readSampleData(buf, 0)
                    val t = ex.sampleTime
                    if (n < 0 || (endUs > 0 && t > endUs + 3_000_000L)) {
                        codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true
                    } else {
                        codec.queueInputBuffer(ii, 0, n, t, 0); ex.advance()
                    }
                }
            }
            val oi = codec.dequeueOutputBuffer(bi, 4000)
            if (oi < 0) continue
            val eos = (bi.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
            val pts = bi.presentationTimeUs
            var stop = false
            if (bi.size > 0 && pts >= startUs) {
                if (endUs > 0 && pts >= endUs) stop = true
                else {
                    val img = try { codec.getOutputImage(oi) } catch (_: Exception) { null }
                    if (img == null) {
                        noImg++
                        if (gotImg == 0 && noImg >= 3) { codec.releaseOutputBuffer(oi, false); throw NoImageException() }
                    } else {
                        gotImg++
                        try { if (!onFrame(img, pts)) stop = true } finally { img.close() }
                        lastPts = pts
                    }
                }
            }
            codec.releaseOutputBuffer(oi, false)
            if (eos || stop) break
        }
        return lastPts
    }

    /** First decodable frame at/before tUs (its keyframe); used for the quick logo/watermark pass. */
    fun grab(tUs: Long, onFrame: (Image, Long) -> Unit): Boolean {
        try { codec.flush() } catch (_: Exception) {}
        ex.seekTo(tUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        val t0 = System.currentTimeMillis()
        var inEos = false
        while (System.currentTimeMillis() - t0 < 3000) {
            if (!inEos) {
                val ii = codec.dequeueInputBuffer(4000)
                if (ii >= 0) {
                    val buf = codec.getInputBuffer(ii)!!
                    val n = ex.readSampleData(buf, 0)
                    if (n < 0) { codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true }
                    else { codec.queueInputBuffer(ii, 0, n, ex.sampleTime, 0); ex.advance() }
                }
            }
            val oi = codec.dequeueOutputBuffer(bi, 4000)
            if (oi < 0) continue
            var ok = false
            if (bi.size > 0) {
                val img = try { codec.getOutputImage(oi) } catch (_: Exception) { null }
                if (img != null) { try { onFrame(img, bi.presentationTimeUs) } finally { img.close() }; ok = true }
            }
            val eos = (bi.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
            codec.releaseOutputBuffer(oi, false)
            if (ok) return true
            if (eos) return false
        }
        return false
    }

    override fun close() {
        try { codec.stop() } catch (_: Exception) {}
        try { codec.release() } catch (_: Exception) {}
        try { ex.release() } catch (_: Exception) {}
    }

    companion object {
        fun softwareDecoder(mime: String): String? {
            val list = MediaCodecList(MediaCodecList.ALL_CODECS)
            for (ci in list.codecInfos) {
                if (ci.isEncoder) continue
                if (!ci.supportedTypes.any { it.equals(mime, ignoreCase = true) }) continue
                val sw = if (Build.VERSION.SDK_INT >= 29) ci.isSoftwareOnly else (ci.name.startsWith("OMX.google.") || ci.name.startsWith("c2.android."))
                if (sw) return ci.name
            }
            return null
        }
    }
}

/**
 * Cuts the subtitle box out of a decoded frame's luma plane and turns it upright (display orientation).
 * Region is normalised to the displayed (rotated) video, as drawn by the user.
 */
class RegionCutter(private val rot: Int, private val rx: Double, private val ry: Double, private val rw: Double, private val rh: Double, private val invert: Boolean) {
    var outW = 0; private set
    var outH = 0; private set
    private var raw = ByteArray(0)
    private var out = ByteArray(0)

    fun cut(img: Image): ByteArray {
        val cr = img.cropRect
        val fw = cr.width(); val fh = cr.height()
        // display rect → buffer rect
        val bx: Double; val by: Double; val bw: Double; val bh: Double
        when (rot) {
            90 -> { bx = ry; by = 1 - (rx + rw); bw = rh; bh = rw }
            180 -> { bx = 1 - (rx + rw); by = 1 - (ry + rh); bw = rw; bh = rh }
            270 -> { bx = 1 - (ry + rh); by = rx; bw = rh; bh = rw }
            else -> { bx = rx; by = ry; bw = rw; bh = rh }
        }
        val x0 = max(0, min(fw - 8, (bx * fw).roundToInt()))
        val y0 = max(0, min(fh - 8, (by * fh).roundToInt()))
        val w = max(8, min(fw - x0, (bw * fw).roundToInt()))
        val h = max(8, min(fh - y0, (bh * fh).roundToInt()))
        if (raw.size != w * h) raw = ByteArray(w * h)
        val plane = img.planes[0]
        val buf = plane.buffer
        val rs = plane.rowStride
        val ps = plane.pixelStride
        val hi = if (img.format == 0x36 /* YCBCR_P010 */ || ps == 2) 1 else 0
        if (ps == 1) {
            val dup = buf.duplicate()
            for (y in 0 until h) {
                dup.position((cr.top + y0 + y) * rs + cr.left + x0)
                dup.get(raw, y * w, w)
            }
        } else {
            for (y in 0 until h) {
                val base = (cr.top + y0 + y) * rs + (cr.left + x0) * ps + hi
                for (x in 0 until w) raw[y * w + x] = buf.get(base + x * ps)
            }
        }
        val dw: Int; val dh: Int
        if (rot == 90 || rot == 270) { dw = h; dh = w } else { dw = w; dh = h }
        if (out.size != dw * dh) out = ByteArray(dw * dh)
        when (rot) {
            90 -> for (y in 0 until h) { val r = y * w; for (x in 0 until w) out[x * dw + (h - 1 - y)] = raw[r + x] }
            180 -> for (y in 0 until h) { val r = y * w; val o = (h - 1 - y) * w; for (x in 0 until w) out[o + (w - 1 - x)] = raw[r + x] }
            270 -> for (y in 0 until h) { val r = y * w; for (x in 0 until w) out[(w - 1 - x) * dw + y] = raw[r + x] }
            else -> System.arraycopy(raw, 0, out, 0, w * h)
        }
        if (invert) for (i in out.indices) out[i] = (255 - (out[i].toInt() and 255)).toByte()
        outW = dw; outH = dh
        return out.copyOf()
    }
}
