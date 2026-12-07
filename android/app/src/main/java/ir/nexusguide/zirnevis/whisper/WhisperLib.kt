package ir.nexusguide.zirnevis.whisper

import android.os.Build
import java.io.File

/** JNI entry points of libzfwhisper(_v82).so (src/main/cpp/zfwhisper.cpp) */
object WhisperLib {
    fun interface Progress { fun onProgress(p: Int) }

    @Volatile var variant: String? = null
        private set
    @Volatile var loadError: String? = null
        private set

    private val cpuinfo: String by lazy { try { File("/proc/cpuinfo").readText() } catch (e: Exception) { "" } }

    /** true when every core lists the feature (big.LITTLE phones can differ per cluster) */
    fun cpuHas(feature: String): Boolean {
        val lines = cpuinfo.lines().filter { it.startsWith("Features") }
        if (lines.isEmpty()) return false
        return lines.all { l -> l.substringAfter(':').trim().split(Regex("\\s+")).contains(feature) }
    }

    fun abi(): String = Build.SUPPORTED_ABIS.firstOrNull() ?: ""

    @Synchronized
    fun ensure(): Boolean {
        if (variant != null) return true
        val names = ArrayList<String>()
        if (abi() == "arm64-v8a" && cpuHas("asimddp") && cpuHas("fphp") && cpuHas("asimdhp")) names.add("zfwhisper_v82")
        names.add("zfwhisper")
        for (n in names) {
            try { System.loadLibrary(n); variant = n; loadError = null; return true }
            catch (t: Throwable) { loadError = (t.message ?: t.toString()).take(200) }
        }
        return false
    }

    @JvmStatic external fun nInit(path: String): Long
    @JvmStatic external fun nFree(handle: Long)
    @JvmStatic external fun nAbort(handle: Long, on: Boolean)
    @JvmStatic external fun nSystemInfo(): String
    @JvmStatic external fun nFull(handle: Long, samples: FloatArray, lang: String, threads: Int, translate: Boolean, prompt: String?, cb: Progress?): ByteArray?
}
