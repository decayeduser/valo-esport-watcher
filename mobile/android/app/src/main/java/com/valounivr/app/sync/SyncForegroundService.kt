package com.valounivr.app.sync

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max

data class SyncVideoTask(
    val mapId: String,
    val url: String,
    val token: String,
    val expectedSha256: String,
    val fileSizeBytes: Long? = null,
    val generation: Long = 0L,
)

data class SyncThumbnailTask(
    val mapId: String,
    val url: String,
    val token: String,
    val generation: Long = 0L,
)

data class SyncProgressEventData(
    val mapId: String,
    val bytesDownloaded: Long,
    val totalBytes: Long,
    val speedBps: Long,
    val status: String,
    val error: String? = null,
)

class SyncForegroundService : Service() {

    companion object {
        const val ACTION_START_SYNC = "com.valounivr.app.action.START_SYNC"
        const val ACTION_CANCEL_SYNC = "com.valounivr.app.action.CANCEL_SYNC"

        private const val CHANNEL_ID = "valo_sync_channel"
        private const val CHANNEL_NAME = "Valo Univr Sync"
        private const val NOTIFICATION_ID = 4701
        private const val WAKELOCK_TAG = "ValoUnivr:SyncWakeLock"
        private const val WAKELOCK_TIMEOUT_MS = 30L * 60L * 1000L
        private const val NOTIFICATION_THROTTLE_NANOS = 500_000_000L

        private val queueLock = Any()
        private val pendingThumbnails = ArrayDeque<SyncThumbnailTask>()
        private val pendingVideos = ArrayDeque<SyncVideoTask>()
        private var queuedVideoIds = HashSet<String>()
        private var queuedThumbnailIds = HashSet<String>()
        private var activeVideoId: String? = null
        private var activeVideoGeneration: Long = 0L
        private var activeSpoilerShield: Boolean = true
        private var totalBatchVideos = 0
        private var completedBatchVideos = 0
        private val generationCounter = AtomicLong(0L)
        private val cancelWatermark = AtomicLong(0L)
        private val activeCancelTokenRef = AtomicReference<DownloadCancelToken?>(null)

        @Volatile
        var progressListener: ((SyncProgressEventData) -> Unit)? = null

        internal fun formatNotificationText(
            stage: String,
            displayIndex: Int,
            displayTotal: Int,
            pct: Int,
            hasTotal: Boolean,
            spoilerShield: Boolean,
        ): String {
            return when (stage) {
                "start" -> if (spoilerShield) {
                    "Syncing offline VODs..."
                } else {
                    "Downloading $displayIndex/$displayTotal..."
                }

                "verifying" -> if (spoilerShield) {
                    "Verifying offline download..."
                } else {
                    "Verifying $displayIndex/$displayTotal..."
                }

                "complete" -> "Sync complete"

                else -> if (spoilerShield) {
                    if (hasTotal) "Syncing offline VODs ($pct%)" else "Syncing offline VODs..."
                } else {
                    if (hasTotal) "Downloading $displayIndex/$displayTotal ($pct%)" else "Downloading $displayIndex/$displayTotal..."
                }
            }
        }

        fun enqueueAndStart(
            context: Context,
            videos: List<SyncVideoTask>,
            thumbnails: List<SyncThumbnailTask>,
            spoilerShield: Boolean = true,
        ) {
            if (videos.isEmpty() && thumbnails.isEmpty()) return

            synchronized(queueLock) {
                val activeIsLive =
                    activeVideoId != null && !isGenerationCancelled(activeVideoGeneration)
                val batchIsIdle =
                    !activeIsLive && pendingVideos.isEmpty() && pendingThumbnails.isEmpty()
                activeSpoilerShield = if (batchIsIdle) {
                    spoilerShield
                } else {
                    activeSpoilerShield || spoilerShield
                }
                val batchGeneration = generationCounter.incrementAndGet()
                var addedVideos = 0
                for (thumb in thumbnails) {
                    if (queuedThumbnailIds.add(thumb.mapId)) {
                        pendingThumbnails.addLast(thumb.copy(generation = batchGeneration))
                    }
                }
                for (video in videos) {
                    val isCurrentlyActiveAndLive =
                        video.mapId == activeVideoId && !isGenerationCancelled(activeVideoGeneration)
                    if (!isCurrentlyActiveAndLive && queuedVideoIds.add(video.mapId)) {
                        pendingVideos.addLast(video.copy(generation = batchGeneration))
                        addedVideos++
                    }
                }
                totalBatchVideos += addedVideos
            }

            val intent = Intent(context, SyncForegroundService::class.java).apply {
                action = ACTION_START_SYNC
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun requestCancel() {
            val cancelledPending = mutableListOf<SyncVideoTask>()
            val tokenToCancel: DownloadCancelToken?
            synchronized(queueLock) {
                cancelWatermark.set(generationCounter.get())
                tokenToCancel = activeCancelTokenRef.getAndSet(null)
                pendingThumbnails.clear()
                queuedThumbnailIds.clear()
                while (pendingVideos.isNotEmpty()) {
                    cancelledPending.add(pendingVideos.removeFirst())
                }
                queuedVideoIds.clear()
                totalBatchVideos = 0
                completedBatchVideos = 0
                activeSpoilerShield = true
            }
            tokenToCancel?.cancel()
            for (task in cancelledPending) {
                emitProgress(
                    SyncProgressEventData(
                        mapId = task.mapId,
                        bytesDownloaded = 0L,
                        totalBytes = max(0L, task.fileSizeBytes ?: 0L),
                        speedBps = 0L,
                        status = "cancelled",
                        error = "Sync cancelled",
                    ),
                )
            }
        }

        private fun isGenerationCancelled(generation: Long): Boolean {
            return generation <= cancelWatermark.get()
        }

        private fun emitProgress(event: SyncProgressEventData) {
            progressListener?.invoke(event)
        }
    }

    private fun createDownloaderForUrl(url: String): ResumableDownloader {
        val client = LanHttpClient.buildClientForUrl(
            context = applicationContext,
            url = url,
            connectTimeoutMs = 15000L,
            readTimeoutMs = 60000L,
            writeTimeoutMs = 30000L,
        )
        return ResumableDownloader(client)
    }

    private val workerRunning = AtomicBoolean(false)
    private var executor: ExecutorService? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var latestStartId: Int = 0
    @Volatile
    private var lastNotificationUpdateNanos: Long = 0L

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
        executor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "valo-sync-worker").apply { isDaemon = true }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        synchronized(queueLock) {
            latestStartId = startId
        }
        when (intent?.action) {
            ACTION_CANCEL_SYNC -> {
                requestCancel()
                val shouldStop = synchronized(queueLock) {
                    !workerRunning.get() && latestStartId == startId
                }
                if (shouldStop) {
                    synchronized(queueLock) {
                        releaseWakeLockLocked()
                        stopForegroundCompat()
                        stopSelf(startId)
                    }
                }
                return START_NOT_STICKY
            }

            ACTION_START_SYNC -> {
                startForegroundCompat(buildNotification("Preparing sync...", 0, true))
                val hasWork = synchronized(queueLock) {
                    pendingThumbnails.isNotEmpty() || pendingVideos.isNotEmpty()
                }
                if (!hasWork) {
                    synchronized(queueLock) {
                        if (!workerRunning.get() && latestStartId == startId) {
                            releaseWakeLockLocked()
                            stopForegroundCompat()
                            stopSelf(startId)
                        }
                    }
                    return START_NOT_STICKY
                }
                startWorkerIfIdle()
                return START_NOT_STICKY
            }

            else -> {
                synchronized(queueLock) {
                    if (!workerRunning.get() && latestStartId == startId) {
                        stopSelf(startId)
                    }
                }
                return START_NOT_STICKY
            }
        }
    }

    override fun onDestroy() {
        requestCancel()
        synchronized(queueLock) {
            releaseWakeLockLocked()
        }
        executor?.shutdownNow()
        executor = null
        super.onDestroy()
    }

    private fun startWorkerIfIdle() {
        val pool: ExecutorService
        val stopId: Int
        synchronized(queueLock) {
            if (!workerRunning.compareAndSet(false, true)) {
                return
            }
            stopId = latestStartId
            val currentExecutor = executor
            if (currentExecutor == null) {
                workerRunning.set(false)
                releaseWakeLockLocked()
                stopForegroundCompat()
                stopSelf(stopId)
                return
            }
            pool = currentExecutor
        }
        try {
            pool.execute {
                runQueueLoop()
            }
        } catch (_: RuntimeException) {
            synchronized(queueLock) {
                workerRunning.set(false)
                if (latestStartId == stopId) {
                    releaseWakeLockLocked()
                    stopForegroundCompat()
                    stopSelf(stopId)
                }
            }
        }
    }

    private fun runQueueLoop() {
        synchronized(queueLock) {
            acquireWakeLockLocked()
        }
        val rootDir = getExternalFilesDir(null) ?: filesDir
        val videosDir = File(rootDir, "videos").apply { mkdirs() }
        val thumbnailsDir = File(rootDir, "thumbnails").apply { mkdirs() }
        var finishedCleanly = false
        var loopExitStartId = -1

        try {
            while (true) {
                val nextThumb: SyncThumbnailTask?
                val nextVideo: SyncVideoTask?
                val doneCount: Int
                val batchTotal: Int

                synchronized(queueLock) {
                    nextThumb = if (pendingThumbnails.isNotEmpty()) {
                        pendingThumbnails.removeFirst().also { queuedThumbnailIds.remove(it.mapId) }
                    } else {
                        null
                    }
                    nextVideo = if (nextThumb == null && pendingVideos.isNotEmpty()) {
                        pendingVideos.removeFirst().also {
                            queuedVideoIds.remove(it.mapId)
                            activeVideoId = it.mapId
                            activeVideoGeneration = it.generation
                        }
                    } else {
                        null
                    }
                    if (nextThumb == null && nextVideo == null) {
                        activeVideoId = null
                        activeVideoGeneration = 0L
                        totalBatchVideos = 0
                        completedBatchVideos = 0
                        activeSpoilerShield = true
                        loopExitStartId = latestStartId
                        workerRunning.set(false)
                        finishedCleanly = true
                        return
                    }
                    doneCount = completedBatchVideos
                    batchTotal = totalBatchVideos
                }

                if (nextThumb != null) {
                    if (!isGenerationCancelled(nextThumb.generation)) {
                        downloadSingleThumbnail(nextThumb, thumbnailsDir)
                    }
                } else if (nextVideo != null) {
                    synchronized(queueLock) {
                        acquireWakeLockLocked()
                    }
                    downloadSingleVideo(nextVideo, videosDir, doneCount, batchTotal)
                    val batchFinished = synchronized(queueLock) {
                        activeVideoId = null
                        activeVideoGeneration = 0L
                        if (!isGenerationCancelled(nextVideo.generation)) {
                            completedBatchVideos++
                        }
                        pendingVideos.isEmpty() && pendingThumbnails.isEmpty() && !isGenerationCancelled(nextVideo.generation)
                    }
                    if (batchFinished) {
                        updateNotification(
                            formatNotificationText("complete", 0, 0, 100, true, true),
                            100,
                            false,
                            force = true,
                        )
                    }
                }
            }
        } finally {
            var shouldRestart = false
            synchronized(queueLock) {
                activeVideoId = null
                activeVideoGeneration = 0L
                activeCancelTokenRef.set(null)
                if (!finishedCleanly) {
                    loopExitStartId = latestStartId
                    workerRunning.set(false)
                }
                val hasMore = pendingThumbnails.isNotEmpty() || pendingVideos.isNotEmpty()
                if (hasMore && !workerRunning.get()) {
                    shouldRestart = true
                } else if (!hasMore && !workerRunning.get() && latestStartId == loopExitStartId) {
                    activeSpoilerShield = true
                    releaseWakeLockLocked()
                    stopForegroundCompat()
                    stopSelf(loopExitStartId)
                }
            }
            if (shouldRestart) {
                startWorkerIfIdle()
            }
        }
    }

    private fun downloadSingleThumbnail(task: SyncThumbnailTask, thumbnailsDir: File) {
        if (!LocalRangeServer.MAP_ID_REGEX.matches(task.mapId)) return
        val destFile = File(thumbnailsDir, "${task.mapId}.jpg")
        val taskToken = DownloadCancelToken()
        synchronized(queueLock) {
            if (isGenerationCancelled(task.generation)) {
                return
            }
            activeCancelTokenRef.set(taskToken)
        }
        try {
            createDownloaderForUrl(task.url).downloadThumbnail(
                url = task.url,
                headers = mapOf(ResumableDownloader.TOKEN_HEADER to task.token),
                destFile = destFile,
                isCancelled = { isGenerationCancelled(task.generation) },
                cancelToken = taskToken,
            )
        } catch (_: Exception) {
            // Thumbnail download is best-effort and must not abort the video queue.
        } finally {
            synchronized(queueLock) {
                activeCancelTokenRef.compareAndSet(taskToken, null)
            }
        }
    }

    private fun downloadSingleVideo(
        task: SyncVideoTask,
        videosDir: File,
        doneCount: Int,
        batchTotal: Int,
    ) {
        if (!LocalRangeServer.MAP_ID_REGEX.matches(task.mapId)) {
            emitProgress(
                SyncProgressEventData(
                    mapId = task.mapId,
                    bytesDownloaded = 0L,
                    totalBytes = 0L,
                    speedBps = 0L,
                    status = "failed",
                    error = "Invalid mapId format",
                ),
            )
            return
        }

        val destFile = File(videosDir, "${task.mapId}.mp4")
        val partFile = File(videosDir, "${task.mapId}.mp4.part")
        val taskToken = DownloadCancelToken()
        synchronized(queueLock) {
            if (isGenerationCancelled(task.generation)) {
                val partialSize = if (partFile.exists()) partFile.length() else 0L
                emitProgress(
                    SyncProgressEventData(
                        mapId = task.mapId,
                        bytesDownloaded = partialSize,
                        totalBytes = max(0L, task.fileSizeBytes ?: 0L),
                        speedBps = 0L,
                        status = "cancelled",
                        error = "Sync cancelled",
                    ),
                )
                return
            }
            activeCancelTokenRef.set(taskToken)
        }

        val displayIndex = doneCount + 1
        val displayTotal = max(displayIndex, batchTotal)
        val initialShield = synchronized(queueLock) { activeSpoilerShield }
        updateNotification(
            formatNotificationText("start", displayIndex, displayTotal, 0, false, initialShield),
            0,
            true,
            force = true,
        )

        try {
            createDownloaderForUrl(task.url).downloadWithResume(
                url = task.url,
                headers = mapOf(ResumableDownloader.TOKEN_HEADER to task.token),
                destFile = destFile,
                expectedSha256 = task.expectedSha256,
                fileSizeBytes = task.fileSizeBytes,
                isCancelled = { isGenerationCancelled(task.generation) },
                cancelToken = taskToken,
                onVerifying = {
                    val size = if (partFile.exists()) partFile.length() else max(0L, task.fileSizeBytes ?: 0L)
                    val shield = synchronized(queueLock) { activeSpoilerShield }
                    updateNotification(
                        formatNotificationText("verifying", displayIndex, displayTotal, 100, true, shield),
                        100,
                        true,
                        force = true,
                    )
                    emitProgress(
                        SyncProgressEventData(
                            mapId = task.mapId,
                            bytesDownloaded = size,
                            totalBytes = size,
                            speedBps = 0L,
                            status = "verifying",
                        ),
                    )
                },
                onProgress = { progress ->
                    val safeTotal = max(0L, progress.totalBytes)
                    val hasTotal = safeTotal > 0L
                    val pct = if (hasTotal) {
                        ((progress.bytesDownloaded * 100L) / safeTotal).toInt().coerceIn(0, 100)
                    } else {
                        0
                    }
                    val shield = synchronized(queueLock) { activeSpoilerShield }
                    updateNotification(
                        formatNotificationText("progress", displayIndex, displayTotal, pct, hasTotal, shield),
                        pct,
                        !hasTotal,
                        force = false,
                    )
                    emitProgress(
                        SyncProgressEventData(
                            mapId = task.mapId,
                            bytesDownloaded = progress.bytesDownloaded,
                            totalBytes = safeTotal,
                            speedBps = progress.speedBps,
                            status = "downloading",
                        ),
                    )
                },
            )

            val finalSize = destFile.length()
            emitProgress(
                SyncProgressEventData(
                    mapId = task.mapId,
                    bytesDownloaded = finalSize,
                    totalBytes = finalSize,
                    speedBps = 0L,
                    status = "completed",
                ),
            )
        } catch (_: DownloadCancelledException) {
            val partialSize = if (partFile.exists()) partFile.length() else 0L
            emitProgress(
                SyncProgressEventData(
                    mapId = task.mapId,
                    bytesDownloaded = partialSize,
                    totalBytes = max(0L, task.fileSizeBytes ?: 0L),
                    speedBps = 0L,
                    status = "cancelled",
                    error = "Sync cancelled",
                ),
            )
        } catch (e: Exception) {
            val partialSize = if (partFile.exists()) partFile.length() else 0L
            emitProgress(
                SyncProgressEventData(
                    mapId = task.mapId,
                    bytesDownloaded = partialSize,
                    totalBytes = max(0L, task.fileSizeBytes ?: 0L),
                    speedBps = 0L,
                    status = "failed",
                    error = e.message ?: "Download failed",
                ),
            )
        } finally {
            synchronized(queueLock) {
                activeCancelTokenRef.compareAndSet(taskToken, null)
            }
        }
    }

    private fun acquireWakeLockLocked() {
        val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        val lock = wakeLock ?: powerManager.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            WAKELOCK_TAG,
        ).apply {
            setReferenceCounted(false)
        }.also {
            wakeLock = it
        }
        lock.acquire(WAKELOCK_TIMEOUT_MS)
    }

    private fun releaseWakeLockLocked() {
        val lock = wakeLock ?: return
        if (lock.isHeld) {
            try {
                lock.release()
            } catch (_: RuntimeException) {
                // Already released.
            }
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java) ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Shows progress while syncing VODs from your PC Hub."
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String, progressPct: Int, indeterminate: Boolean): Notification {
        val cancelIntent = Intent(this, SyncForegroundService::class.java).apply {
            action = ACTION_CANCEL_SYNC
        }
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val cancelPendingIntent = PendingIntent.getService(this, 0, cancelIntent, pendingFlags)

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Valo Univr Sync")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, progressPct.coerceIn(0, 100), indeterminate)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel", cancelPendingIntent)
            .build()
    }

    private fun updateNotification(
        text: String,
        progressPct: Int,
        indeterminate: Boolean,
        force: Boolean = false,
    ) {
        val now = System.nanoTime()
        if (!force && lastNotificationUpdateNanos != 0L && now - lastNotificationUpdateNanos < NOTIFICATION_THROTTLE_NANOS) {
            return
        }
        lastNotificationUpdateNanos = now
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(NOTIFICATION_ID, buildNotification(text, progressPct, indeterminate))
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }
}
