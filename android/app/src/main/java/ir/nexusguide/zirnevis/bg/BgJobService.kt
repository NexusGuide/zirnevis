package ir.nexusguide.zirnevis.bg

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import ir.nexusguide.zirnevis.MainActivity
import ir.nexusguide.zirnevis.R

/**
 * Foreground service that keeps the app process (and its WebView, where the jobs run) alive while a long job runs:
 * transcription, translation, batch queue, OCR, burn-in export, Telegram uploads. It holds a partial wake lock (and a
 * Wi-Fi lock, so an upload is not throttled with the screen off), shows the ongoing progress notification
 * (stage + percent + ETA + «لغو») and pings the WebView every few seconds.
 * Started by ZfBgPlugin.start() when the first holder takes it (the app is in the foreground then) and stopped shortly
 * after the last holder lets go; a batch queue holds it from its first item to its last, because Android 12+ does not
 * let an app start a foreground service again from the background.
 */
class BgJobService : Service() {

    companion object {
        const val CH_PROG = "zf_progress"
        const val CH_DONE = "zf_done"
        const val CH_ERR = "zf_error"
        const val ID_PROG = 4101
        const val ACTION_START = "ir.nexusguide.zirnevis.bg.START"
        const val ACTION_STOP = "ir.nexusguide.zirnevis.bg.STOP"
        const val ACTION_CANCEL = "ir.nexusguide.zirnevis.bg.CANCEL"
        const val EXTRA_PAGE = "zf_page"

        @Volatile var running = false
        @Volatile var instance: BgJobService? = null
        @Volatile var title = ""
        @Volatile var text = ""
        @Volatile var sub = ""
        @Volatile var pct = -1
        @Volatile var kind = "net"
        @Volatile var cancellable = true
        /** «لغو» pressed in the notification */
        @Volatile var onCancel: (() -> Unit)? = null
        /** called every few seconds while a job runs (keeps the WebView's JS awake) */
        @Volatile var onTick: (() -> Unit)? = null

        fun ensureChannels(ctx: Context) {
            if (Build.VERSION.SDK_INT < 26) return
            val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
            nm.createNotificationChannel(NotificationChannel(CH_PROG, "پیشرفت کارها", NotificationManager.IMPORTANCE_LOW).apply {
                description = "کار در حال انجام (رونویسی، ترجمه، استخراج، ساخت ویدیو) با درصد و زمان مانده"
                setShowBadge(false)
            })
            nm.createNotificationChannel(NotificationChannel(CH_DONE, "پایان کارها", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "وقتی کاری تمام می‌شود"
            })
            nm.createNotificationChannel(NotificationChannel(CH_ERR, "خطاها", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "وقتی کاری با خطا متوقف می‌شود (مثلاً اعتبار کلیدها تمام شده یا اینترنت قطع است)"
            })
        }

        fun openIntent(ctx: Context, page: String?, req: Int): PendingIntent {
            val i = Intent(ctx, MainActivity::class.java)
                .setAction(if (page.isNullOrEmpty()) Intent.ACTION_MAIN else "ir.nexusguide.zirnevis.OPEN.$req")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (!page.isNullOrEmpty()) i.putExtra(EXTRA_PAGE, page)
            return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }

        fun start(ctx: Context): Boolean {
            ensureChannels(ctx)
            val inst = instance
            if (running && inst != null) { inst.cancelStop(); inst.renewLocks(); inst.refresh(true); return true }
            return try {
                ContextCompat.startForegroundService(ctx, Intent(ctx, BgJobService::class.java).setAction(ACTION_START))
                true
            } catch (e: Exception) { false }
        }

        fun update(ctx: Context) { instance?.refresh() }

        /** stop after a short grace period, so the next job of a queue reuses the running service */
        fun stop(ctx: Context, graceMs: Long = 2500) {
            val inst = instance ?: return
            inst.scheduleStop(graceMs)
        }

        /** a completion or error notification: tapping it opens the app on [page] */
        fun post(ctx: Context, error: Boolean, title: String, body: String, page: String?) {
            ensureChannels(ctx)
            try {
                val nm = NotificationManagerCompat.from(ctx)
                if (!nm.areNotificationsEnabled()) return
                val id = (if (error) 5000 else 6000) + (System.currentTimeMillis() % 900).toInt()
                val b = NotificationCompat.Builder(ctx, if (error) CH_ERR else CH_DONE)
                    .setSmallIcon(R.drawable.ic_stat_zf)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setCategory(if (error) NotificationCompat.CATEGORY_ERROR else NotificationCompat.CATEGORY_STATUS)
                    .setPriority(if (error) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
                    .setContentIntent(openIntent(ctx, page ?: "", id))
                nm.notify(id, b.build())
            } catch (e: SecurityException) {
            } catch (e: Exception) {}
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var lastPaint = 0L
    private val stopRun = Runnable { stopNow() }
    private val tick = object : Runnable {
        override fun run() {
            if (!running) return
            try { onTick?.invoke() } catch (e: Exception) {}
            main.postDelayed(this, 3000)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
                try { onCancel?.invoke() } catch (e: Exception) {}
                text = "در حال توقف…"; refresh(true)
                if (!running) stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP -> { stopNow(); return START_NOT_STICKY }
        }
        instance = this
        if (!goForeground()) { stopSelf(); return START_NOT_STICKY }
        running = true
        cancelStop()
        renewLocks()
        main.removeCallbacks(tick); main.postDelayed(tick, 3000)
        /* the job may already have ended before the service came up (stop() found no instance) */
        if (!ir.nexusguide.zirnevis.ZfBgPlugin.isJobActive()) scheduleStop(2500)
        return START_NOT_STICKY
    }

    private fun fgsType(): Int {
        if (Build.VERSION.SDK_INT < 29) return 0
        if (kind == "media" && Build.VERSION.SDK_INT >= 35) return ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
        return ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
    }

    private fun goForeground(): Boolean = try {
        ServiceCompat.startForeground(this, ID_PROG, build(), fgsType())
        true
    } catch (e: Exception) {
        /* Android 12+: not allowed to start from the background, or the type is refused */
        false
    }

    private fun build(): Notification {
        val b = NotificationCompat.Builder(this, CH_PROG)
            .setSmallIcon(R.drawable.ic_stat_zf)
            .setContentTitle(title.ifEmpty { "زیرنویس" })
            .setContentText(text.ifEmpty { "در حال انجام…" })
            .setStyle(NotificationCompat.BigTextStyle().bigText(text.ifEmpty { "در حال انجام…" }))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openIntent(this, "", 1))
        if (sub.isNotEmpty()) b.setSubText(sub)
        if (pct in 0..100) b.setProgress(100, pct, false) else b.setProgress(0, 0, true)
        if (cancellable) {
            val ci = PendingIntent.getService(this, 2, Intent(this, BgJobService::class.java).setAction(ACTION_CANCEL),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            b.addAction(0, "لغو (پیشرفت نگه داشته می‌شود)", ci)
        }
        return b.build()
    }

    /** repaint the ongoing notification (at most about once a second; Android drops faster updates) */
    fun refresh(force: Boolean = false) {
        if (!running) return
        val now = System.currentTimeMillis()
        if (!force && now - lastPaint < 900) return
        lastPaint = now
        try { NotificationManagerCompat.from(this).notify(ID_PROG, build()) } catch (e: SecurityException) {} catch (e: Exception) {}
    }

    /** (re)takes the wake lock for another 6 hours and the Wi-Fi lock; called on every new holder, so a long queue never runs out */
    fun renewLocks() {
        try {
            if (wake == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zirnevis:job").apply { setReferenceCounted(false) }
            }
            wake?.acquire(6 * 60 * 60 * 1000L)
        } catch (e: Exception) {}
        try {
            if (wifi == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                @Suppress("DEPRECATION")
                wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "zirnevis:upload").apply { setReferenceCounted(false) }
            }
            if (wifi?.isHeld != true) wifi?.acquire()
        } catch (e: Exception) {}
    }

    private fun releaseLocks() {
        try { wake?.let { if (it.isHeld) it.release() } } catch (e: Exception) {}
        wake = null
        try { wifi?.let { if (it.isHeld) it.release() } } catch (e: Exception) {}
        wifi = null
    }

    fun cancelStop() { main.removeCallbacks(stopRun) }
    fun scheduleStop(ms: Long) { main.removeCallbacks(stopRun); main.postDelayed(stopRun, ms) }

    private fun stopNow() {
        running = false
        main.removeCallbacks(tick)
        main.removeCallbacks(stopRun)
        releaseLocks()
        try { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) } catch (e: Exception) {}
        stopSelf()
    }

    /** Android 15+: dataSync / mediaProcessing services get about 6 hours a day; stop cleanly when the system says so */
    override fun onTimeout(startId: Int, fgsType: Int) {
        post(this, true, "کار در پس‌زمینه متوقف شد", "اندروید سقف زمانی کار در پس‌زمینه را اعمال کرد. برنامه را باز کنید؛ پیشرفت ذخیره شده و از همان‌جا ادامه می‌دهید.", "")
        stopNow()
    }

    /** the app was swiped away: the WebView (and the job in it) is gone, so say how to continue */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (running) {
            post(this, true, "«" + title.ifEmpty { "کار" } + "» متوقف شد",
                "برنامه بسته شد و کار نیمه‌تمام ماند. برنامه را باز کنید و «ادامه از جای قطع‌شده» را بزنید؛ بخش‌های انجام‌شده دوباره فرستاده نمی‌شوند.", "create")
        }
        stopNow()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        running = false
        if (instance === this) instance = null
        main.removeCallbacks(tick)
        releaseLocks()
        super.onDestroy()
    }
}
