package com.valounivr.app

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.provider.Settings
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.valounivr.app.sync.ApkUpdateVerifier
import com.valounivr.app.sync.ChecksumMismatchException
import com.valounivr.app.sync.LanDiscoveryParser
import com.valounivr.app.sync.LanHttpClient
import com.valounivr.app.sync.LocalRangeServer
import com.valounivr.app.sync.ResumableDownloader
import com.valounivr.app.sync.SyncForegroundService
import com.valounivr.app.sync.SyncProgressEventData
import com.valounivr.app.sync.SyncThumbnailTask
import com.valounivr.app.sync.SyncVideoTask
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@CapacitorPlugin(name = "ValoSync")
class ValoSyncPlugin : Plugin() {

    companion object {
        private val CATALOG_LOCK = Any()
        private val VIDEO_FILE_REGEX = Regex("^([0-9]{12})\\.mp4$")
        private val THUMB_FILE_REGEX = Regex("^([0-9]{12})\\.jpg$")
        private const val MDNS_SERVICE_TYPE = "_valounivr._tcp."
        private const val DEFAULT_DISCOVERY_TIMEOUT_MS = 3000
        private const val MIN_DISCOVERY_TIMEOUT_MS = 500
        private const val MAX_DISCOVERY_TIMEOUT_MS = 15000
        private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
        private const val UPDATE_APK_FILE_NAME = "valo-univr-latest.apk"
    }

    private data class DiscoveredHub(
        val host: String,
        val port: Int,
        val name: String,
    )

    private class LegacyResolveState {
        val queue = ArrayDeque<NsdServiceInfo>()
        var resolving = false
    }

    private val serverLock = Any()
    private val apkUpdateInFlight = AtomicBoolean(false)
    private val pluginExecutor = Executors.newCachedThreadPool { runnable ->
        Thread(runnable, "ValoSyncPlugin").apply { isDaemon = true }
    }

    @Volatile
    private var rangeServer: LocalRangeServer? = null

    private val progressForwarder: (SyncProgressEventData) -> Unit = { event ->
        val payload = JSObject()
            .put("mapId", event.mapId)
            .put("bytesDownloaded", event.bytesDownloaded)
            .put("totalBytes", event.totalBytes)
            .put("speedBps", event.speedBps)
            .put("status", event.status)
        if (event.error != null) {
            payload.put("error", event.error)
        }
        notifyListeners("syncProgress", payload)
    }

    override fun load() {
        super.load()
        SyncForegroundService.progressListener = progressForwarder
    }

    override fun handleOnDestroy() {
        if (SyncForegroundService.progressListener === progressForwarder) {
            SyncForegroundService.progressListener = null
        }
        pluginExecutor.shutdownNow()
        stopRangeServer()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun readCatalog(call: PluginCall) {
        try {
            val catalogFile = File(storageRootDir(), "catalog.json")
            val json = synchronized(CATALOG_LOCK) {
                if (catalogFile.isFile) catalogFile.readText(Charsets.UTF_8) else null
            }
            val result = JSObject()
            result.put("json", json ?: JSONObject.NULL)
            call.resolve(result)
        } catch (e: Exception) {
            call.reject("Failed to read catalog.json: ${e.message}", e)
        }
    }

    @PluginMethod
    fun writeCatalog(call: PluginCall) {
        val json = call.getString("json")
        if (json == null) {
            call.reject("Missing required parameter: json")
            return
        }
        try {
            val rootDir = storageRootDir().apply { mkdirs() }
            val catalogFile = File(rootDir, "catalog.json")
            val tmpFile = File(rootDir, "catalog.json.tmp")
            synchronized(CATALOG_LOCK) {
                FileOutputStream(tmpFile, false).use { out ->
                    out.write(json.toByteArray(Charsets.UTF_8))
                    out.flush()
                    out.fd.sync()
                }
                if (!ResumableDownloader.atomicRename(tmpFile, catalogFile)) {
                    tmpFile.delete()
                    throw IOException("Failed to atomically rename catalog.json.tmp")
                }
            }
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to write catalog.json: ${e.message}", e)
        }
    }

    @PluginMethod
    fun startSyncDownloads(call: PluginCall) {
        try {
            val itemsArray = call.getArray("items") ?: JSArray()
            val thumbnailsArray = call.getArray("thumbnails") ?: JSArray()

            val videoTasks = mutableListOf<SyncVideoTask>()
            for (i in 0 until itemsArray.length()) {
                val obj = itemsArray.getJSONObject(i)
                val mapId = obj.optString("mapId", "")
                val url = obj.optString("url", "")
                val token = obj.optString("token", "")
                val expectedSha256 = obj.optString("expectedSha256", "")

                if (!LocalRangeServer.MAP_ID_REGEX.matches(mapId)) {
                    call.reject("Invalid mapId in items[$i]: expected 12 digits")
                    return
                }
                if (!isHttpUrl(url)) {
                    call.reject("Invalid URL in items[$i]: expected http or https URL")
                    return
                }
                if (token.isBlank()) {
                    call.reject("Missing token in items[$i]")
                    return
                }
                if (expectedSha256.isBlank()) {
                    call.reject("Missing expectedSha256 in items[$i]")
                    return
                }
                val fileSizeBytes = if (obj.has("fileSizeBytes") && !obj.isNull("fileSizeBytes")) {
                    obj.optLong("fileSizeBytes")
                } else {
                    null
                }
                videoTasks.add(
                    SyncVideoTask(
                        mapId = mapId,
                        url = url,
                        token = token,
                        expectedSha256 = expectedSha256,
                        fileSizeBytes = fileSizeBytes,
                    ),
                )
            }

            val thumbTasks = mutableListOf<SyncThumbnailTask>()
            for (i in 0 until thumbnailsArray.length()) {
                val obj = thumbnailsArray.getJSONObject(i)
                val mapId = obj.optString("mapId", "")
                val url = obj.optString("url", "")
                val token = obj.optString("token", "")

                if (!LocalRangeServer.MAP_ID_REGEX.matches(mapId)) {
                    call.reject("Invalid mapId in thumbnails[$i]: expected 12 digits")
                    return
                }
                if (!isHttpUrl(url)) {
                    call.reject("Invalid URL in thumbnails[$i]: expected http or https URL")
                    return
                }
                if (token.isBlank()) {
                    call.reject("Missing token in thumbnails[$i]")
                    return
                }
                thumbTasks.add(SyncThumbnailTask(mapId = mapId, url = url, token = token))
            }

            val spoilerShield = call.getBoolean("spoilerShield", true) ?: true
            SyncForegroundService.progressListener = progressForwarder
            SyncForegroundService.enqueueAndStart(context, videoTasks, thumbTasks, spoilerShield)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Failed to start sync downloads: ${e.message}", e)
        }
    }

    @PluginMethod
    fun cancelSync(call: PluginCall) {
        SyncForegroundService.requestCancel()
        call.resolve()
    }

    @PluginMethod
    fun deleteLocalVideo(call: PluginCall) {
        val mapId = call.getString("mapId")
        if (mapId == null || !LocalRangeServer.MAP_ID_REGEX.matches(mapId)) {
            call.reject("Invalid mapId: expected 12 ASCII digits")
            return
        }
        val includeThumbnail = call.getBoolean("includeThumbnail", false) ?: false
        try {
            val videos = videosDir()
            val mp4File = File(videos, "$mapId.mp4")
            val partFile = File(videos, "$mapId.mp4.part")
            val mp4Deleted = mp4File.exists() && mp4File.delete()
            val partDeleted = partFile.exists() && partFile.delete()
            var thumbDeleted = false
            var thumbTmpDeleted = false
            if (includeThumbnail) {
                val thumbs = thumbnailsDir()
                val thumbFile = File(thumbs, "$mapId.jpg")
                val thumbTmpFile = File(thumbs, "$mapId.jpg.tmp")
                thumbDeleted = thumbFile.exists() && thumbFile.delete()
                thumbTmpDeleted = thumbTmpFile.exists() && thumbTmpFile.delete()
            }
            call.resolve(
                JSObject().put("deleted", mp4Deleted || partDeleted || thumbDeleted || thumbTmpDeleted),
            )
        } catch (e: Exception) {
            call.reject("Failed to delete local video: ${e.message}", e)
        }
    }

    @PluginMethod
    fun listLocalMedia(call: PluginCall) {
        try {
            val videoIds = mutableListOf<String>()
            var totalVideoBytes = 0L
            val vFiles = videosDir().listFiles() ?: emptyArray()
            for (file in vFiles) {
                if (!file.isFile) continue
                val name = file.name
                val match = VIDEO_FILE_REGEX.matchEntire(name)
                if (match != null) {
                    videoIds.add(match.groupValues[1])
                    totalVideoBytes += file.length()
                } else if (name.endsWith(".mp4.part")) {
                    totalVideoBytes += file.length()
                }
            }
            videoIds.sort()

            val thumbnailIds = mutableListOf<String>()
            var totalThumbnailBytes = 0L
            val tFiles = thumbnailsDir().listFiles() ?: emptyArray()
            for (file in tFiles) {
                if (!file.isFile) continue
                val name = file.name
                val match = THUMB_FILE_REGEX.matchEntire(name)
                if (match != null) {
                    thumbnailIds.add(match.groupValues[1])
                    totalThumbnailBytes += file.length()
                } else if (name.endsWith(".jpg.tmp")) {
                    totalThumbnailBytes += file.length()
                }
            }
            thumbnailIds.sort()

            val result = JSObject()
                .put("videoIds", JSArray(videoIds))
                .put("thumbnailIds", JSArray(thumbnailIds))
                .put("totalVideoBytes", totalVideoBytes)
                .put("totalThumbnailBytes", totalThumbnailBytes)
            call.resolve(result)
        } catch (e: Exception) {
            call.reject("Failed to list local media: ${e.message}", e)
        }
    }

    @PluginMethod
    fun getPlaybackUrl(call: PluginCall) {
        val mapId = call.getString("mapId")
        if (mapId == null || !LocalRangeServer.MAP_ID_REGEX.matches(mapId)) {
            call.reject("Invalid mapId: expected 12 ASCII digits")
            return
        }
        try {
            val url = ensureRangeServer().urlFor(mapId)
            call.resolve(JSObject().put("url", url))
        } catch (e: Exception) {
            call.reject("Failed to start local playback server: ${e.message}", e)
        }
    }

    @PluginMethod
    fun getThumbnailUrl(call: PluginCall) {
        val mapId = call.getString("mapId")
        if (mapId == null || !LocalRangeServer.MAP_ID_REGEX.matches(mapId)) {
            call.reject("Invalid mapId: expected 12 ASCII digits")
            return
        }
        try {
            val url = ensureRangeServer().thumbnailUrlFor(mapId)
            call.resolve(JSObject().put("url", url))
        } catch (e: Exception) {
            call.reject("Failed to start local thumbnail server: ${e.message}", e)
        }
    }

    @PluginMethod
    fun setLandscapeLock(call: PluginCall) {
        val locked = call.getBoolean("locked", false) ?: false
        val hostActivity = activity
        if (hostActivity == null) {
            call.resolve()
            return
        }
        hostActivity.runOnUiThread {
            hostActivity.requestedOrientation = if (locked) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun getAppVersion(call: PluginCall) {
        call.resolve(
            JSObject()
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("versionName", BuildConfig.VERSION_NAME),
        )
    }

    @PluginMethod
    fun openWifiSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_WIFI_SETTINGS)
        val hostActivity = activity
        if (hostActivity != null) {
            hostActivity.runOnUiThread {
                try {
                    hostActivity.startActivity(intent)
                    call.resolve(JSObject().put("opened", true))
                } catch (e: Exception) {
                    call.reject("Unable to open Wi-Fi settings: ${e.message}", e)
                }
            }
            return
        }
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.applicationContext.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (e: Exception) {
            call.reject("Unable to open Wi-Fi settings: ${e.message}", e)
        }
    }

    @PluginMethod
    fun hubRequest(call: PluginCall) {
        val url = call.getString("url")
        if (url.isNullOrBlank() || !isHttpUrl(url)) {
            call.reject("Invalid url: expected http or https URL")
            return
        }
        val method = call.getString("method") ?: "GET"
        val body = call.getString("body")
        val requestedTimeout = call.getInt("timeoutMs", 10000) ?: 10000
        val timeoutMs = requestedTimeout.coerceIn(1500, 60000).toLong()

        val headers = mutableMapOf<String, String>()
        val headersObj = call.getObject("headers")
        if (headersObj != null) {
            val keys = headersObj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = headersObj.optString(key, "")
                if (value.isNotEmpty()) {
                    headers[key] = value
                }
            }
        }

        val appContext = context.applicationContext
        try {
            pluginExecutor.execute {
                val wifiConnected = LanHttpClient.isWifiConnected(appContext)
                try {
                    val client = LanHttpClient.buildClientForUrl(
                        context = appContext,
                        url = url,
                        connectTimeoutMs = timeoutMs.coerceAtMost(12000L),
                        readTimeoutMs = timeoutMs,
                        writeTimeoutMs = timeoutMs,
                    )
                    val response = LanHttpClient.execute(
                        client = client,
                        url = url,
                        method = method,
                        headers = headers,
                        body = body,
                    )
                    call.resolve(
                        JSObject()
                            .put("status", response.status)
                            .put("statusText", response.statusText)
                            .put("body", response.body),
                    )
                } catch (e: IOException) {
                    call.reject(
                        LanHttpClient.formatNetworkError(
                            url = url,
                            error = e,
                            wifiConnected = wifiConnected,
                        ),
                        e,
                    )
                } catch (e: Exception) {
                    call.reject("Hub request failed: ${e.message}", e)
                }
            }
        } catch (e: RejectedExecutionException) {
            call.reject("ValoSyncPlugin is shutting down", e)
        }
    }

    @PluginMethod
    fun discoverHubs(call: PluginCall) {
        val requestedTimeout = call.getInt("timeoutMs", DEFAULT_DISCOVERY_TIMEOUT_MS)
            ?: DEFAULT_DISCOVERY_TIMEOUT_MS
        val timeoutMs = requestedTimeout
            .coerceIn(MIN_DISCOVERY_TIMEOUT_MS, MAX_DISCOVERY_TIMEOUT_MS)
            .toLong()
        val nsdManager = context.getSystemService(Context.NSD_SERVICE) as? NsdManager

        try {
            pluginExecutor.execute {
                runHubDiscovery(call, nsdManager, timeoutMs)
            }
        } catch (e: RejectedExecutionException) {
            call.reject("ValoSyncPlugin is shutting down", e)
        }
    }

    @PluginMethod
    fun downloadAndInstallApk(call: PluginCall) {
        val url = call.getString("url")
        val token = call.getString("token")
        val expectedSha256 = call.getString("expectedSha256")

        if (url.isNullOrBlank() || !isHttpUrl(url)) {
            call.reject("Invalid url: expected http or https URL")
            return
        }
        if (token.isNullOrBlank()) {
            call.reject("Missing required parameter: token")
            return
        }
        if (expectedSha256.isNullOrBlank() || !ApkUpdateVerifier.isValidSha256Hex(expectedSha256)) {
            call.reject("Invalid expectedSha256: expected 64 hexadecimal characters")
            return
        }

        val externalRoot = context.getExternalFilesDir(null)
        if (externalRoot == null) {
            call.reject("External app storage is unavailable for APK updates")
            return
        }

        val appContext = context.applicationContext
        val updatesDir = File(externalRoot, "updates")
        val destApk = File(updatesDir, UPDATE_APK_FILE_NAME)

        if (!apkUpdateInFlight.compareAndSet(false, true)) {
            call.reject("An APK update is already in progress")
            return
        }

        try {
            pluginExecutor.execute {
                try {
                    var installedIntentLaunched = false
                    val apkClient = LanHttpClient.buildClientForUrl(
                        context = appContext,
                        url = url,
                        connectTimeoutMs = 15000L,
                        readTimeoutMs = 60000L,
                        writeTimeoutMs = 30000L,
                    )
                    ApkUpdateVerifier.downloadVerifiedApk(
                        url = url,
                        headers = mapOf(ResumableDownloader.TOKEN_HEADER to token),
                        destApk = destApk,
                        expectedSha256 = expectedSha256,
                        client = apkClient,
                        onVerified = { apkFile ->
                            installedIntentLaunched = launchApkInstallerOrSettings(appContext, apkFile)
                        },
                    )
                    call.resolve(JSObject().put("installedIntentLaunched", installedIntentLaunched))
                } catch (e: ChecksumMismatchException) {
                    call.reject("APK checksum verification failed: ${e.message}", e)
                } catch (e: Exception) {
                    call.reject("Failed to download and install APK: ${e.message}", e)
                } finally {
                    apkUpdateInFlight.set(false)
                }
            }
        } catch (e: RejectedExecutionException) {
            apkUpdateInFlight.set(false)
            call.reject("ValoSyncPlugin is shutting down", e)
        }
    }

    private fun runHubDiscovery(
        call: PluginCall,
        nsdManager: NsdManager?,
        timeoutMs: Long,
    ) {
        val active = AtomicBoolean(true)
        val discoveryStarted = AtomicBoolean(false)
        val discoveryStopped = AtomicBoolean(false)
        val startErrorCode = AtomicInteger(0)
        val doneLatch = CountDownLatch(1)
        val discoveredHubs = ConcurrentHashMap<String, DiscoveredHub>()
        val callbackLock = Any()
        val api34Callbacks = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            mutableListOf<NsdManager.ServiceInfoCallback>()
        } else {
            null
        }
        val callbackExecutor = Executor { task ->
            if (active.get()) {
                task.run()
            }
        }
        val legacyLock = Any()
        val legacyState = LegacyResolveState()
        val discoveryListenerRef = AtomicReference<NsdManager.DiscoveryListener?>(null)
        var multicastLock: WifiManager.MulticastLock? = null
        var interrupted = false

        val appContext = context.applicationContext
        val udpDoneLatch = CountDownLatch(1)
        try {
            pluginExecutor.execute {
                try {
                    val udpHubs = LanHttpClient.discoverViaUdpBroadcast(
                        context = appContext,
                        timeoutMs = timeoutMs.coerceAtMost(2500L),
                    )
                    for (hub in udpHubs) {
                        discoveredHubs["${hub.host}:${hub.port}"] = DiscoveredHub(
                            host = hub.host,
                            port = hub.port,
                            name = hub.name,
                        )
                    }
                } finally {
                    udpDoneLatch.countDown()
                }
            }
        } catch (_: RejectedExecutionException) {
            udpDoneLatch.countDown()
        }

        fun stopDiscoveryOnce() {
            val listener = discoveryListenerRef.get() ?: return
            if (!discoveryStopped.compareAndSet(false, true)) return
            discoveryStarted.set(false)
            try {
                nsdManager?.stopServiceDiscovery(listener)
            } catch (_: IllegalArgumentException) {
            } catch (_: RuntimeException) {
            }
        }

        try {
            if (nsdManager != null) {
                val wifiManager = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                multicastLock = try {
                    wifiManager?.createMulticastLock("valounivr-mdns")?.apply {
                        setReferenceCounted(false)
                        acquire()
                    }
                } catch (_: SecurityException) {
                    null
                } catch (_: RuntimeException) {
                    null
                }

                val listener = object : NsdManager.DiscoveryListener {
                    override fun onDiscoveryStarted(regType: String) {
                        discoveryStarted.set(true)
                        if (!active.get()) {
                            stopDiscoveryOnce()
                        }
                    }

                    override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                        if (!active.get()) return
                        if (!matchesValoServiceType(serviceInfo.serviceType)) return
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                            registerServiceInfoCallbackApi34(
                                nsdManager = nsdManager,
                                serviceInfo = serviceInfo,
                                callbackExecutor = callbackExecutor,
                                active = active,
                                callbackLock = callbackLock,
                                callbacks = api34Callbacks!!,
                                discoveredHubs = discoveredHubs,
                            )
                        } else {
                            synchronized(legacyLock) {
                                if (active.get()) {
                                    legacyState.queue.addLast(serviceInfo)
                                }
                            }
                            drainLegacyResolveQueue(
                                nsdManager = nsdManager,
                                active = active,
                                legacyLock = legacyLock,
                                legacyState = legacyState,
                                discoveredHubs = discoveredHubs,
                            )
                        }
                    }

                    override fun onServiceLost(serviceInfo: NsdServiceInfo) {
                        // Keep resolved entries for this snapshot; callbacks remove API 34 entries when lost.
                    }

                    override fun onDiscoveryStopped(serviceType: String) {
                        discoveryStarted.set(false)
                        discoveryStopped.set(true)
                        doneLatch.countDown()
                    }

                    override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                        startErrorCode.set(errorCode)
                        discoveryStarted.set(false)
                        discoveryStopped.set(true)
                        doneLatch.countDown()
                    }

                    override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                        discoveryStarted.set(false)
                        discoveryStopped.set(true)
                        doneLatch.countDown()
                    }
                }
                discoveryListenerRef.set(listener)

                nsdManager.discoverServices(MDNS_SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
                doneLatch.await(timeoutMs, TimeUnit.MILLISECONDS)
            }
            udpDoneLatch.await(2500L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            interrupted = true
            Thread.currentThread().interrupt()
        } catch (e: Exception) {
            if (discoveredHubs.isEmpty()) {
                call.reject("LAN hub discovery failed: ${e.message}", e)
                return
            }
        } finally {
            active.set(false)
            if (nsdManager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && api34Callbacks != null) {
                    unregisterAllCallbacksApi34(nsdManager, callbackLock, api34Callbacks)
                } else {
                    synchronized(legacyLock) {
                        legacyState.queue.clear()
                    }
                }
                if (discoveryStarted.get()) {
                    stopDiscoveryOnce()
                }
            }
            try {
                if (multicastLock?.isHeld == true) {
                    multicastLock.release()
                }
            } catch (_: RuntimeException) {
            }
        }

        if (interrupted) {
            call.reject("mDNS hub discovery interrupted")
            return
        }

        val startErr = startErrorCode.get()
        if (startErr != 0 && discoveredHubs.isEmpty()) {
            call.reject("mDNS hub discovery failed (error $startErr)")
            return
        }

        val sorted = discoveredHubs.values.sortedWith(
            compareBy<DiscoveredHub> { it.name.lowercase(Locale.ROOT) }
                .thenBy { it.host }
                .thenBy { it.port },
        )
        val hubsArray = JSArray()
        for (hub in sorted) {
            hubsArray.put(
                JSObject()
                    .put("host", hub.host)
                    .put("port", hub.port)
                    .put("name", hub.name),
            )
        }
        call.resolve(JSObject().put("hubs", hubsArray))
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private fun registerServiceInfoCallbackApi34(
        nsdManager: NsdManager,
        serviceInfo: NsdServiceInfo,
        callbackExecutor: Executor,
        active: AtomicBoolean,
        callbackLock: Any,
        callbacks: MutableList<NsdManager.ServiceInfoCallback>,
        discoveredHubs: ConcurrentHashMap<String, DiscoveredHub>,
    ) {
        val callback = object : NsdManager.ServiceInfoCallback {
            @Volatile
            private var lastKey: String? = null

            override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {
                // Ignore individual service resolution failures so discovery continues for other hubs.
            }

            override fun onServiceUpdated(updatedInfo: NsdServiceInfo) {
                if (!active.get()) return
                val hub = extractHub(updatedInfo, updatedInfo.hostAddresses) ?: return
                val key = "${hub.host}:${hub.port}"
                lastKey = key
                discoveredHubs[key] = hub
            }

            override fun onServiceLost() {
                lastKey?.let { discoveredHubs.remove(it) }
            }

            override fun onServiceInfoCallbackUnregistered() {
                // No-op
            }
        }

        try {
            nsdManager.registerServiceInfoCallback(serviceInfo, callbackExecutor, callback)
        } catch (_: RejectedExecutionException) {
            return
        } catch (_: IllegalArgumentException) {
            return
        } catch (_: RuntimeException) {
            return
        }

        var shouldUnregisterImmediately = false
        synchronized(callbackLock) {
            if (active.get()) {
                callbacks.add(callback)
            } else {
                shouldUnregisterImmediately = true
            }
        }
        if (shouldUnregisterImmediately) {
            try {
                nsdManager.unregisterServiceInfoCallback(callback)
            } catch (_: IllegalArgumentException) {
            } catch (_: RuntimeException) {
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private fun unregisterAllCallbacksApi34(
        nsdManager: NsdManager,
        callbackLock: Any,
        callbacks: MutableList<NsdManager.ServiceInfoCallback>,
    ) {
        val snapshot = synchronized(callbackLock) {
            val copy = callbacks.toList()
            callbacks.clear()
            copy
        }
        for (callback in snapshot) {
            try {
                nsdManager.unregisterServiceInfoCallback(callback)
            } catch (_: IllegalArgumentException) {
            } catch (_: RuntimeException) {
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun drainLegacyResolveQueue(
        nsdManager: NsdManager,
        active: AtomicBoolean,
        legacyLock: Any,
        legacyState: LegacyResolveState,
        discoveredHubs: ConcurrentHashMap<String, DiscoveredHub>,
    ) {
        val nextService = synchronized(legacyLock) {
            if (!active.get() || legacyState.resolving || legacyState.queue.isEmpty()) {
                return
            }
            legacyState.resolving = true
            legacyState.queue.removeFirst()
        }

        try {
            nsdManager.resolveService(
                nextService,
                object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                        synchronized(legacyLock) {
                            legacyState.resolving = false
                        }
                        drainLegacyResolveQueue(
                            nsdManager,
                            active,
                            legacyLock,
                            legacyState,
                            discoveredHubs,
                        )
                    }

                    override fun onServiceResolved(resolvedInfo: NsdServiceInfo) {
                        if (active.get()) {
                            val legacyHosts = listOfNotNull(resolvedInfo.host)
                            val hub = extractHub(resolvedInfo, legacyHosts)
                            if (hub != null) {
                                discoveredHubs["${hub.host}:${hub.port}"] = hub
                            }
                        }
                        synchronized(legacyLock) {
                            legacyState.resolving = false
                        }
                        drainLegacyResolveQueue(
                            nsdManager,
                            active,
                            legacyLock,
                            legacyState,
                            discoveredHubs,
                        )
                    }
                },
            )
        } catch (_: RuntimeException) {
            synchronized(legacyLock) {
                legacyState.resolving = false
            }
            drainLegacyResolveQueue(
                nsdManager,
                active,
                legacyLock,
                legacyState,
                discoveredHubs,
            )
        }
    }

    private fun extractHub(info: NsdServiceInfo, addresses: List<InetAddress>): DiscoveredHub? {
        val port = info.port
        if (port <= 0) return null

        val preferredAddress = addresses.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
            ?: addresses.firstOrNull { !it.isLoopbackAddress }
            ?: return null
        val host = preferredAddress.hostAddress?.substringBefore('%')?.trim().orEmpty()
        if (LanDiscoveryParser.isLoopbackOrInvalidHost(host)) return null

        val txtName = try {
            info.attributes["name"]?.toString(Charsets.UTF_8)?.trim()
        } catch (_: RuntimeException) {
            null
        }
        val name = txtName?.takeIf { it.isNotEmpty() }
            ?: info.serviceName?.trim()?.takeIf { it.isNotEmpty() }
            ?: host
        return DiscoveredHub(host = host, port = port, name = name)
    }

    private fun matchesValoServiceType(serviceType: String?): Boolean {
        if (serviceType.isNullOrBlank()) return false
        return serviceType.trim().trimEnd('.').equals("_valounivr._tcp", ignoreCase = true)
    }

    private fun launchApkInstallerOrSettings(appContext: Context, apkFile: File): Boolean {
        val apkUri = FileProvider.getUriForFile(
            appContext,
            "${appContext.packageName}.fileprovider",
            apkFile,
        )
        val intent: Intent
        val launchedInstaller: Boolean
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !appContext.packageManager.canRequestPackageInstalls()
        ) {
            intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${appContext.packageName}"),
            )
            launchedInstaller = false
        } else {
            intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, APK_MIME_TYPE)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            launchedInstaller = true
        }
        val hostActivity = activity
        if (hostActivity != null) {
            hostActivity.runOnUiThread {
                hostActivity.startActivity(intent)
            }
        } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(intent)
        }
        return launchedInstaller
    }

    private fun storageRootDir(): File {
        return context.getExternalFilesDir(null) ?: context.filesDir
    }

    private fun videosDir(): File {
        return File(storageRootDir(), "videos")
    }

    private fun thumbnailsDir(): File {
        return File(storageRootDir(), "thumbnails")
    }

    private fun ensureRangeServer(): LocalRangeServer {
        synchronized(serverLock) {
            val existing = rangeServer
            if (existing != null) {
                return existing
            }
            val vDir = videosDir().apply { mkdirs() }
            val tDir = thumbnailsDir().apply { mkdirs() }
            val server = LocalRangeServer(vDir, tDir)
            server.start()
            rangeServer = server
            return server
        }
    }

    private fun stopRangeServer() {
        synchronized(serverLock) {
            rangeServer?.stop()
            rangeServer = null
        }
    }

    private fun isHttpUrl(raw: String): Boolean {
        val parsed = raw.toHttpUrlOrNull() ?: return false
        return parsed.scheme == "http" || parsed.scheme == "https"
    }
}
