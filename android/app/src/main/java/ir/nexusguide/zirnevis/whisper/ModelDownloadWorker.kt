package ir.nexusguide.zirnevis.whisper

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import ir.nexusguide.zirnevis.R
import ir.nexusguide.zirnevis.bg.BgJobService
import java.util.concurrent.TimeUnit

/**
 * Downloads one Whisper model in WorkManager instead of a thread inside the page's plugin call:
 *  - its own foreground notification (dataSync), so it goes on with the screen off and after the app is closed;
 *  - waits for a network connection (constraint) and retries with backoff; the .part file makes every try resume;
 *  - the finished file is checked against the model's SHA-256 (WhisperEngine.download) before it is kept.
 * The page (ZfBgPlugin.wDownload) polls the unique work "wdl-<id>" for progress and the result.
 */
class ModelDownloadWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {

    companion object {
        const val KEY_ID = "id"
        const val KEY_GOT = "got"
        const val KEY_TOTAL = "total"
        const val KEY_CODE = "code"
        const val KEY_ERR = "err"
        const val NOTIF_ID = 4102
        const val MAX_TRIES = 6

        fun workName(id: String) = "wdl-$id"

        /** starts the download, or leaves the one already queued / running for this model alone */
        fun enqueue(ctx: Context, id: String) {
            val req = OneTimeWorkRequestBuilder<ModelDownloadWorker>()
                .setInputData(workDataOf(KEY_ID to id))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 20, TimeUnit.SECONDS)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .addTag("zf-wdl")
                .build()
            WorkManager.getInstance(ctx).enqueueUniqueWork(workName(id), ExistingWorkPolicy.KEEP, req)
        }

        fun cancel(ctx: Context, id: String?) {
            val wm = WorkManager.getInstance(ctx)
            if (id.isNullOrEmpty()) wm.cancelAllWorkByTag("zf-wdl") else wm.cancelUniqueWork(workName(id))
            WhisperEngine.cancelDownload()
        }

        /** the newest WorkInfo of this model's download, or null */
        fun info(ctx: Context, id: String): WorkInfo? = try {
            WorkManager.getInstance(ctx).getWorkInfosForUniqueWork(workName(id)).get(5, TimeUnit.SECONDS).lastOrNull()
        } catch (e: Exception) { null }

        /** the model whose download is queued or running, if any (shown again after the page reloads) */
        fun active(ctx: Context): String? {
            for (m in WhisperEngine.MODELS) {
                val st = info(ctx, m.id)?.state ?: continue
                if (st == WorkInfo.State.RUNNING || st == WorkInfo.State.ENQUEUED || st == WorkInfo.State.BLOCKED) return m.id
            }
            return null
        }
    }

    private var lastFg = 0L

    private fun notifFor(m: WhisperEngine.Model, got: Long, total: Long): ForegroundInfo {
        BgJobService.ensureChannels(applicationContext)
        val pct = if (total > 0) (got * 100 / total).toInt().coerceIn(0, 100) else -1
        val b = NotificationCompat.Builder(applicationContext, BgJobService.CH_PROG)
            .setSmallIcon(R.drawable.ic_stat_zf)
            .setContentTitle("دانلود مدل گفتار آفلاین")
            .setContentText("«" + m.id + "»" + (if (pct >= 0) " · " + pct + "٪" else ""))
            .setOngoing(true).setOnlyAlertOnce(true).setSilent(true).setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(BgJobService.openIntent(applicationContext, "", 3))
        if (pct >= 0) b.setProgress(100, pct, false) else b.setProgress(0, 0, true)
        val n = b.build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else ForegroundInfo(NOTIF_ID, n)
    }

    private fun showFg(m: WhisperEngine.Model, got: Long, total: Long, force: Boolean) {
        val now = System.currentTimeMillis()
        if (!force && now - lastFg < 1500) return
        lastFg = now
        /* refused on Android 12+ when the work starts while the app is in the background: the download still runs */
        try { setForegroundAsync(notifFor(m, got, total)).get(5, TimeUnit.SECONDS) } catch (e: Exception) {}
    }

    override fun getForegroundInfo(): ForegroundInfo {
        val m = WhisperEngine.model(inputData.getString(KEY_ID) ?: "") ?: WhisperEngine.MODELS[0]
        return notifFor(m, 0, m.bytes)
    }

    override fun doWork(): Result {
        val m = WhisperEngine.model(inputData.getString(KEY_ID) ?: "") ?: return Result.failure(workDataOf(KEY_CODE to "BAD_MODEL", KEY_ERR to "unknown model"))
        if (WhisperEngine.ready(applicationContext, m)) return Result.success(workDataOf(KEY_ID to m.id))
        showFg(m, 0, m.bytes, true)
        return try {
            WhisperEngine.download(applicationContext, m) { got, total ->
                if (isStopped) WhisperEngine.cancelDownload()
                setProgressAsync(Data.Builder().putString(KEY_ID, m.id).putLong(KEY_GOT, got).putLong(KEY_TOTAL, total).build())
                showFg(m, got, total, false)
            }
            Result.success(workDataOf(KEY_ID to m.id))
        } catch (e: InterruptedException) {
            Result.failure(workDataOf(KEY_CODE to "CANCELLED", KEY_ERR to "cancelled"))
        } catch (e: WhisperEngine.BadHashException) {
            Result.failure(workDataOf(KEY_CODE to "BAD_HASH", KEY_ERR to (e.message ?: "sha256")))
        } catch (e: Exception) {
            val msg = (e.message ?: e.toString()).take(300)
            /* a refused file (404, 403) does not get better by waiting; a dropped connection does */
            val permanent = Regex("^HTTP 4\\d\\d").containsMatchIn(msg) || msg.contains("دانلود دیگری")
            if (!permanent && runAttemptCount + 1 < MAX_TRIES && !isStopped) Result.retry()
            else Result.failure(workDataOf(KEY_CODE to "FAILED", KEY_ERR to msg))
        }
    }

    override fun onStopped() {
        WhisperEngine.cancelDownload()
        super.onStopped()
    }
}
