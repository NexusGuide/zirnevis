package ir.nexusguide.zirnevis

import java.io.File

/**
 * Path checks for paths that come from the page (JS): `/data/.../cache/xfer/../../files/whisper/x` starts with the
 * cache path as a string but points outside it. The canonical path resolves `..`, `.` and symlinks first, and the
 * comparison is per path component (".../cache" does not contain ".../cache2/x").
 */
object SafePath {
    /** [f] is [dir] itself or somewhere below it, after resolving `..` and symlinks */
    @JvmStatic
    fun inside(dir: File, f: File): Boolean = try {
        val d = dir.canonicalFile.path.trimEnd(File.separatorChar)
        val c = f.canonicalFile.path
        c == d || c.startsWith(d + File.separator)
    } catch (e: Exception) { false }

    /** the canonical file for [path] when it lies inside [dir] (and, when [mustExist], is an existing file), else null */
    @JvmStatic
    fun under(dir: File, path: String?, mustExist: Boolean = true): File? {
        if (path.isNullOrEmpty() || path.indexOf('\u0000') >= 0) return null
        val f = try { File(path).canonicalFile } catch (e: Exception) { return null }
        if (!inside(dir, f) || f.path == (try { dir.canonicalFile.path } catch (e: Exception) { "" })) return null
        if (mustExist && !f.isFile) return null
        return f
    }

    /**
     * Old temp files in [dir]: names starting with [keepPrefix] (reusable source copies) go after [keepMs], the rest
     * after [tmpMs]; [busy] paths are never touched. Returns how many were deleted.
     */
    @JvmStatic
    fun prune(dir: File, now: Long, tmpMs: Long, keepMs: Long, keepPrefix: String = "src-", busy: Set<String> = emptySet()): Int {
        var n = 0
        val files = dir.listFiles() ?: return 0
        for (f in files) {
            if (!f.isFile || busy.contains(f.path)) continue
            val age = now - f.lastModified()
            val limit = if (f.name.startsWith(keepPrefix)) keepMs else tmpMs
            if (age > limit && f.delete()) n++
        }
        return n
    }
}
