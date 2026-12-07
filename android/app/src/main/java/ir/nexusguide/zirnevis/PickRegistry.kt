package ir.nexusguide.zirnevis

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns

/** Recently picked or shared files: lets the web layer's File (name + size) be matched to its content:// URI. */
object PickRegistry {
    data class Entry(val uri: Uri, val name: String, val size: Long, val mime: String, val at: Long)

    private val list = ArrayList<Entry>()

    @JvmStatic
    @Synchronized
    fun add(ctx: Context, uri: Uri): Entry {
        var name = uri.lastPathSegment ?: "file"
        var size = -1L
        try {
            ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val si = c.getColumnIndex(OpenableColumns.SIZE)
                    if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni)
                    if (si >= 0 && !c.isNull(si)) size = c.getLong(si)
                }
            }
        } catch (_: Exception) {}
        if (size < 0 && uri.scheme == "file") size = java.io.File(uri.path ?: "").length()
        val mime = try { ctx.contentResolver.getType(uri) ?: "" } catch (_: Exception) { "" }
        val e = Entry(uri, name, size, mime, System.currentTimeMillis())
        list.removeAll { it.uri == uri }
        list.add(0, e)
        while (list.size > 64) list.removeAt(list.size - 1)
        return e
    }

    @JvmStatic
    @Synchronized
    fun find(name: String, size: Long): Entry? {
        return list.firstOrNull { it.size == size && it.name == name }
            ?: list.firstOrNull { size > 0 && it.size == size }
            ?: list.firstOrNull { size <= 0 && it.name == name }
    }
}
