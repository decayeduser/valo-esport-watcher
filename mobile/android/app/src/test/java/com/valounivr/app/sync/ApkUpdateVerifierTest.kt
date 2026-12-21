package com.valounivr.app.sync

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class ApkUpdateVerifierTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var client: OkHttpClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .build()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun deterministicBytes(size: Int): ByteArray {
        val data = ByteArray(size)
        for (i in 0 until size) {
            data[i] = ((i * 37 + 13) and 0xFF).toByte()
        }
        return data
    }

    private fun sha256(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(Locale.ROOT, it) }
    }

    // Review Focus #3
    @Test
    fun abortsAndDeletesApkOnChecksumMismatchWithoutTriggeringInstaller() {
        val fakeApkBytes = deterministicBytes(128 * 1024)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/vnd.android.package-archive")
                .setBody(Buffer().write(fakeApkBytes)),
        )

        val destApk = File(tempFolder.root, "valo-univr-latest.apk")
        val partFile = File(tempFolder.root, "valo-univr-latest.apk.part")
        // Seed a stale APK to verify mismatch removes any pre-existing artifact too.
        destApk.writeBytes(byteArrayOf(1, 2, 3, 4))
        val verifiedCalls = AtomicInteger(0)

        try {
            ApkUpdateVerifier.downloadVerifiedApk(
                url = server.url("/api/app/apk/download").toString(),
                headers = mapOf(ResumableDownloader.TOKEN_HEADER to "pair-token-123"),
                destApk = destApk,
                expectedSha256 = "f".repeat(64),
                client = client,
                onVerified = { verifiedCalls.incrementAndGet() },
            )
            fail("Expected ChecksumMismatchException")
        } catch (_: ChecksumMismatchException) {
            // Expected
        }

        assertEquals(0, verifiedCalls.get())
        assertFalse("Expected destApk to be deleted on checksum mismatch", destApk.exists())
        assertFalse("Expected .part file to be deleted on checksum mismatch", partFile.exists())
    }

    @Test
    fun abortsAndDeletesStaleApkOnNon2xxResponseWithoutTriggeringInstaller() {
        server.enqueue(
            MockResponse()
                .setResponseCode(500)
                .setBody("Internal Server Error"),
        )

        val destApk = File(tempFolder.root, "valo-univr-latest.apk")
        val partFile = File(tempFolder.root, "valo-univr-latest.apk.part")
        destApk.writeBytes(byteArrayOf(9, 8, 7))
        partFile.writeBytes(byteArrayOf(1, 2))
        val verifiedCalls = AtomicInteger(0)

        var thrown: Throwable? = null
        try {
            ApkUpdateVerifier.downloadVerifiedApk(
                url = server.url("/api/app/apk/download").toString(),
                headers = mapOf(ResumableDownloader.TOKEN_HEADER to "pair-token-123"),
                destApk = destApk,
                expectedSha256 = "a".repeat(64),
                client = client,
                onVerified = { verifiedCalls.incrementAndGet() },
            )
            fail("Expected IOException on HTTP 500")
        } catch (e: IOException) {
            thrown = e
        }

        assertNotNull(thrown)
        assertFalse("Expected HTTP IOException, not ChecksumMismatchException", thrown is ChecksumMismatchException)
        assertTrue(
            "Expected HTTP 500 message, got: ${thrown?.message}",
            thrown?.message?.contains("500") == true,
        )
        assertEquals(0, verifiedCalls.get())
        assertFalse(destApk.exists())
        assertFalse(partFile.exists())
    }

    @Test
    fun abortsAndDeletesApkOnTruncatedResponseWithoutTriggeringInstaller() {
        val fullPayload = deterministicBytes(64 * 1024)
        val truncated = fullPayload.copyOfRange(0, 16 * 1024)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                // Set Content-Length AFTER setBody and close immediately so OkHttp sees a genuine short body.
                .setBody(Buffer().write(truncated))
                .setHeader("Content-Length", fullPayload.size.toString())
                .setSocketPolicy(SocketPolicy.DISCONNECT_AT_END),
        )

        val destApk = File(tempFolder.root, "valo-univr-latest.apk")
        val partFile = File(tempFolder.root, "valo-univr-latest.apk.part")
        destApk.writeBytes(byteArrayOf(5, 6, 7))
        val verifiedCalls = AtomicInteger(0)

        var thrown: Throwable? = null
        try {
            ApkUpdateVerifier.downloadVerifiedApk(
                url = server.url("/api/app/apk/download").toString(),
                headers = emptyMap(),
                destApk = destApk,
                expectedSha256 = sha256(fullPayload),
                client = client,
                onVerified = { verifiedCalls.incrementAndGet() },
            )
            fail("Expected IOException on truncated download")
        } catch (e: IOException) {
            thrown = e
        }

        assertNotNull(thrown)
        assertFalse("Expected truncation IOException, not ChecksumMismatchException", thrown is ChecksumMismatchException)
        val lowerMsg = thrown?.message.orEmpty().lowercase(Locale.ROOT)
        assertTrue(
            "Expected truncation/EOF error message, got: ${thrown?.message}",
            lowerMsg.contains("truncat") || lowerMsg.contains("end of stream") || lowerMsg.contains("eof"),
        )
        assertEquals(0, verifiedCalls.get())
        assertFalse(destApk.exists())
        assertFalse(partFile.exists())
    }

    @Test
    fun invokesInstallCallbackOnlyWhenSha256Matches() {
        val apkBytes = deterministicBytes(192 * 1024)
        val expectedHash = sha256(apkBytes)
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/vnd.android.package-archive")
                .setBody(Buffer().write(apkBytes)),
        )

        val destApk = File(tempFolder.root, "updates/valo-univr-latest.apk")
        val partFile = File(tempFolder.root, "updates/valo-univr-latest.apk.part")
        val verifiedCalls = AtomicInteger(0)
        var verifiedFile: File? = null

        val result = ApkUpdateVerifier.downloadVerifiedApk(
            url = server.url("/api/app/apk/download").toString(),
            headers = mapOf(
                ResumableDownloader.TOKEN_HEADER to "valid-token",
                "Range" to "bytes=10-",
            ),
            destApk = destApk,
            expectedSha256 = expectedHash.uppercase(Locale.ROOT),
            client = client,
            onVerified = { file ->
                verifiedCalls.incrementAndGet()
                verifiedFile = file
            },
        )

        val recorded = server.takeRequest(2, TimeUnit.SECONDS)!!
        assertEquals("valid-token", recorded.getHeader(ResumableDownloader.TOKEN_HEADER))
        assertEquals(null, recorded.getHeader("Range"))

        assertEquals(1, verifiedCalls.get())
        assertEquals(destApk.absolutePath, verifiedFile?.absolutePath)
        assertEquals(destApk.absolutePath, result.absolutePath)
        assertTrue(destApk.exists())
        assertFalse(partFile.exists())
        assertArrayEquals(apkBytes, destApk.readBytes())
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsNonHttpSchemeUrl() {
        val destApk = File(tempFolder.root, "valo-univr-latest.apk")
        ApkUpdateVerifier.downloadVerifiedApk(
            url = "file:///etc/passwd",
            headers = emptyMap(),
            destApk = destApk,
            expectedSha256 = "a".repeat(64),
            client = client,
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsInvalidSha256Format() {
        val destApk = File(tempFolder.root, "valo-univr-latest.apk")
        ApkUpdateVerifier.downloadVerifiedApk(
            url = server.url("/api/app/apk/download").toString(),
            headers = emptyMap(),
            destApk = destApk,
            expectedSha256 = "not-a-sha256",
            client = client,
        )
    }
}
