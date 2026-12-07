package ir.nexusguide.zirnevis

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject

/** ACTION_SEND / SEND_MULTIPLE / VIEW → {items:[{uri,name,mime,size}], text, title} for the web layer (same as the PWA's ?shared=1). */
object ShareIntake {
    @JvmStatic
    @Suppress("DEPRECATION")
    fun fromIntent(ctx: Context, intent: Intent?): JSObject? {
        if (intent == null) return null
        val action = intent.action ?: return null
        val uris = ArrayList<Uri>()
        when (action) {
            Intent.ACTION_SEND -> {
                val u = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                if (u != null) uris.add(u)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val l = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                if (l != null) uris.addAll(l)
            }
            Intent.ACTION_VIEW -> intent.data?.let { if (it.scheme == "content" || it.scheme == "file") uris.add(it) }
            else -> return null
        }
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: ""
        val title = intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: intent.getStringExtra(Intent.EXTRA_TITLE) ?: ""
        if (uris.isEmpty() && text.isEmpty()) return null
        val items = JSArray()
        for (u in uris) {
            val e = PickRegistry.add(ctx, u)
            val o = JSObject()
            o.put("uri", u.toString()); o.put("name", e.name); o.put("mime", e.mime); o.put("size", e.size)
            items.put(o)
        }
        val out = JSObject()
        out.put("items", items); out.put("text", text); out.put("title", title); out.put("at", System.currentTimeMillis())
        intent.action = Intent.ACTION_MAIN // consumed: not delivered again on recreation
        return out
    }
}
