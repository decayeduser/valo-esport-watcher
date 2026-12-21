package com.valounivr.app.sync

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class ResumableDownloaderTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var downloader: ResumableDownloader

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val client = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .build()
        downloader = ResumableDownloader(client)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun deterministicBytes(size: Int): ByteArray {
        val data = ByteArray(size)
        for (i in 0 until size) {
            data[i] = ((i * 31 + 17) and 0xFF).toByte()
        }
        return data
    }

    private fun sha256(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(Locale.ROOT, it) }
    }

    private fun rangeDispatcher(payload: ByteArray): Dispatcher = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val rangeHeader = request.getHeader("Range")
            if (rangeHeader != null) {
                val match = Regex("^bytes=(\\d+)-$").matchEntire(rangeHeader.trim())
                if (match != null) {
                    val start = match.groupValues[1].toInt()
                    if (start >= payload.size) {
                        return MockResponse()
                            .setResponseCode(416)
                            .setHeader("Content-Range", "bytes */${payload.size}")
                    }
                    val slice = payload.copyOfRange(start, payload.size)
                    return MockResponse()
                        .setResponseCode(206)
                        .setHeader("Content-Range", "bytes $start-${payload.size - 1}/${payload.size}")
                        .setBody(Buffer().write(slice))
                }
            }
            return MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload))
        }
    }

    @Test
    fun resumesFromExistingPartFileAndVerifiesSha256() {
        val payload = deterministicBytes(256 * 1024)
        val expectedHash = sha256(payload)
        server.dispatcher = rangeDispatcher(payload)

        val destFile = File(tempFolder.root, "123456789012.mp4")
        val partFile = File(tempFolder.root, "123456789012.mp4.part")
        partFile.writeBytes(payload.copyOfRange(0, 64 * 1024))

        val verifyingCalled = AtomicBoolean(false)
        val progressEvents = mutableListOf<DownloadProgress>()

        downloader.downloadWithResume(
            url = server.url("/api/media/123456789012/video?variant=mobile").toString(),
            headers = mapOf(ResumableDownloader.TOKEN_HEADER to "secret-lan-token"),
            destFile = destFile,
            expectedSha256 = expectedHash.uppercase(Locale.ROOT),
            fileSizeBytes = payload.size.toLong(),
            onVerifying = { verifyingCalled.set(true) },
            onProgress = { progressEvents.add(it) },
        )

        val recorded = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("bytes=65536-", recorded.getHeader("Range"))
        assertEquals("secret-lan-token", recorded.getHeader(ResumableDownloader.TOKEN_HEADER))

        assertTrue(destFile.exists())
        assertFalse(partFile.exists())
        assertArrayEquals(payload, destFile.readBytes())
        assertTrue(verifyingCalled.get())
        assertTrue(progressEvents.isNotEmpty())
        assertEquals(payload.size.toLong(), progressEvents.last().bytesDownloaded)
        assertEquals(payload.size.toLong(), progressEvents.last().totalBytes)
    }

    @Test
    fun fallsBackToFullRewriteWhenServerReturns200() {
        val payload = deterministicBytes(128 * 1024)
        val expectedHash = sha256(payload)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload)),
        )

        val destFile = File(tempFolder.root, "123456789013.mp4")
        val partFile = File(tempFolder.root, "123456789013.mp4.part")
        partFile.writeBytes(ByteArray(64 * 1024) { 0x42 })

        downloader.downloadWithResume(
            url = server.url("/video.mp4").toString(),
            headers = emptyMap(),
            destFile = destFile,
            expectedSha256 = expectedHash,
        )

        val recorded = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("bytes=65536-", recorded.getHeader("Range"))
        assertTrue(destFile.exists())
        assertFalse(partFile.exists())
        assertArrayEquals(payload, destFile.readBytes())
    }

    @Test
    fun handles416WhenPartFileIsAlreadyCompleteAndValid() {
        val payload = deterministicBytes(128 * 1024)
        val expectedHash = sha256(payload)
        server.dispatcher = rangeDispatcher(payload)

        val destFile = File(tempFolder.root, "123456789014.mp4")
        val partFile = File(tempFolder.root, "123456789014.mp4.part")
        partFile.writeBytes(payload)

        val verifyingCalled = AtomicBoolean(false)
        downloader.downloadWithResume(
            url = server.url("/video.mp4").toString(),
            headers = emptyMap(),
            destFile = destFile,
            expectedSha256 = expectedHash,
            onVerifying = { verifyingCalled.set(true) },
        )

        val recorded = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("bytes=${payload.size}-", recorded.getHeader("Range"))
        assertTrue(verifyingCalled.get())
        assertTrue(destFile.exists())
        assertFalse(partFile.exists())
        assertArrayEquals(payload, destFile.readBytes())
    }

    @Test
    fun deletesCorruptPartFileOnSha256Mismatch() {
        val payload = deterministicBytes(128 * 1024)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload)),
        )

        val destFile = File(tempFolder.root, "123456789015.mp4")
        val partFile = File(tempFolder.root, "123456789015.mp4.part")

        try {
            downloader.downloadWithResume(
                url = server.url("/video.mp4").toString(),
                headers = emptyMap(),
                destFile = destFile,
                expectedSha256 = "0".repeat(64),
            )
            fail("Expected ChecksumMismatchException")
        } catch (_: ChecksumMismatchException) {
            // Expected
        }

        assertFalse(destFile.exists())
        assertFalse(partFile.exists())
    }

    @Test
    fun preservesPartFileOnCancellationAndResumesLater() {
        val payload = deterministicBytes(512 * 1024)
        val expectedHash = sha256(payload)
        server.dispatcher = rangeDispatcher(payload)

        val destFile = File(tempFolder.root, "123456789016.mp4")
        val partFile = File(tempFolder.root, "123456789016.mp4.part")

        val cancelled = AtomicBoolean(false)
        try {
            downloader.downloadWithResume(
                url = server.url("/video.mp4").toString(),
                headers = emptyMap(),
                destFile = destFile,
                expectedSha256 = expectedHash,
                isCancelled = { cancelled.get() },
                onProgress = { progress ->
                    if (progress.bytesDownloaded > 0L) {
                        cancelled.set(true)
                    }
                },
            )
            fail("Expected DownloadCancelledException")
        } catch (_: DownloadCancelledException) {
            // Expected
        }

        assertFalse(destFile.exists())
        assertTrue(partFile.exists())
        val partialSize = partFile.length()
        assertTrue("Expected partial bytes > 0, got $partialSize", partialSize > 0L)
        assertTrue("Expected partial bytes < total, got $partialSize", partialSize < payload.size.toLong())

        // Discard first request and resume from preserved .part file.
        server.takeRequest(2, TimeUnit.SECONDS)
        downloader.downloadWithResume(
            url = server.url("/video.mp4").toString(),
            headers = emptyMap(),
            destFile = destFile,
            expectedSha256 = expectedHash,
        )

        val resumedReq = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("bytes=$partialSize-", resumedReq.getHeader("Range"))
        assertTrue(destFile.exists())
        assertFalse(partFile.exists())
        assertArrayEquals(payload, destFile.readBytes())
    }

    @Test
    fun downloadsThumbnailAtomically() {
        val thumbBytes = deterministicBytes(4096)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "image/jpeg")
                .setBody(Buffer().write(thumbBytes)),
        )

        val destFile = File(tempFolder.root, "123456789012.jpg")
        val tmpFile = File(tempFolder.root, "123456789012.jpg.tmp")

        downloader.downloadThumbnail(
            url = server.url("/api/media/123456789012/thumbnail").toString(),
            headers = mapOf(ResumableDownloader.TOKEN_HEADER to "thumb-token"),
            destFile = destFile,
        )

        val req = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("thumb-token", req.getHeader(ResumableDownloader.TOKEN_HEADER))
        assertTrue(destFile.exists())
        assertFalse(tmpFile.exists())
        assertArrayEquals(thumbBytes, destFile.readBytes())
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsBlankExpectedSha256() {
        val destFile = File(tempFolder.root, "123456789017.mp4")
        downloader.downloadWithResume(
            url = server.url("/video.mp4").toString(),
            headers = emptyMap(),
            destFile = destFile,
            expectedSha256 = "   ",
        )
    }

    @Test
    fun cancelsBlockedCallImmediatelyViaCancelTokenAndPreservesPart() {
        val payload = deterministicBytes(256 * 1024)
        val expectedHash = sha256(payload)
        // Deliver bytes in throttled chunks (32 KiB per 2s; ~16s total) so read() blocks while downloading,
        // while keeping each individual MockWebServer sleep under its 5s shutdown wait.
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(Buffer().write(payload))
                .throttleBody(32 * 1024L, 2, TimeUnit.SECONDS),
        )

        val destFile = File(tempFolder.root, "123456789018.mp4")
        val partFile = File(tempFolder.root, "123456789018.mp4.part")
        val cancelToken = DownloadCancelToken()
        val firstChunkWritten = CountDownLatch(1)
        val failure = AtomicReference<Throwable?>(null)

        val worker = Thread {
            try {
                downloader.downloadWithResume(
                    url = server.url("/slow-video.mp4").toString(),
                    headers = emptyMap(),
                    destFile = destFile,
                    expectedSha256 = expectedHash,
                    cancelToken = cancelToken,
                    onProgress = { progress ->
                        if (progress.bytesDownloaded > 0L) {
                            firstChunkWritten.countDown()
                        }
                    },
                )
            } catch (t: Throwable) {
                failure.set(t)
            }
        }
        worker.start()

        assertTrue("Timed out waiting for initial chunk", firstChunkWritten.await(5, TimeUnit.SECONDS))
        val cancelStartNanos = System.nanoTime()
        cancelToken.cancel()
        worker.join(1500)
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - cancelStartNanos)

        assertFalse("Worker should unblock immediately on cancel, took ${elapsedMs}ms", worker.isAlive)
        assertTrue("Expected DownloadCancelledException, got ${failure.get()}", failure.get() is DownloadCancelledException)
        assertTrue("Expected immediate cancellation well under 2s throttle period, took ${elapsedMs}ms", elapsedMs < 1000L)
        assertFalse(destFile.exists())
        assertTrue(partFile.exists())
        assertTrue("Expected partial bytes > 0, got ${partFile.length()}", partFile.length() > 0L)
        assertTrue("Expected partial bytes < total, got ${partFile.length()}", partFile.length() < payload.size.toLong())
    }

    @Test
    fun defaultClientDoesNotFollowRedirects() {
        val defaultDownloader = ResumableDownloader()
        server.enqueue(
            MockResponse()
                .setResponseCode(302)
                .setHeader("Location", server.url("/redirected-target").toString()),
        )

        val destFile = File(tempFolder.root, "123456789019.mp4")
        try {
            defaultDownloader.downloadWithResume(
                url = server.url("/api/media/123456789019/video").toString(),
                headers = mapOf(ResumableDownloader.TOKEN_HEADER to "secret-token"),
                destFile = destFile,
                expectedSha256 = "a".repeat(64),
            )
            fail("Expected IOException for HTTP 302 redirect")
        } catch (e: java.io.IOException) {
            assertTrue("Expected message mentioning 302, got ${e.message}", e.message?.contains("302") == true)
        }

        assertEquals(1, server.requestCount)
        assertFalse(destFile.exists())
    }

    @Test
    fun syncNotificationTextHidesMapCountUnderSpoilerShield() {
        val shieldedStart = SyncForegroundService.formatNotificationText("start", 2, 3, 0, false, true)
        val shieldedProgress = SyncForegroundService.formatNotificationText("progress", 2, 3, 45, true, true)
        val shieldedVerify = SyncForegroundService.formatNotificationText("verifying", 2, 3, 100, true, true)
        val shieldedComplete = SyncForegroundService.formatNotificationText("complete", 2, 3, 100, true, true)

        assertFalse(shieldedStart.contains("2/3"))
        assertFalse(shieldedProgress.contains("2/3"))
        assertTrue(shieldedProgress.contains("45%"))
        assertFalse(shieldedVerify.contains("2/3"))
        assertEquals("Sync complete", shieldedComplete)

        val openStart = SyncForegroundService.formatNotificationText("start", 2, 3, 0, false, false)
        val openProgress = SyncForegroundService.formatNotificationText("progress", 2, 3, 45, true, false)
        val openVerify = SyncForegroundService.formatNotificationText("verifying", 2, 3, 100, true, false)

        assertTrue(openStart.contains("2/3"))
        assertTrue(openProgress.contains("2/3"))
        assertTrue(openProgress.contains("45%"))
        assertTrue(openVerify.contains("2/3"))
    }
}
