package com.valounivr.app.sync

import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.Socket
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

class LocalRangeServerTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var videosDir: File
    private lateinit var thumbsDir: File
    private lateinit var server: LocalRangeServer
    private lateinit var client: OkHttpClient
    private lateinit var videoPayload: ByteArray
    private lateinit var thumbPayload: ByteArray

    private val validMapId = "123456789012"
    private var port: Int = 0

    @Before
    fun setUp() {
        videosDir = tempFolder.newFolder("videos")
        thumbsDir = tempFolder.newFolder("thumbnails")
        videoPayload = ByteArray(2048) { ((it * 13 + 7) and 0xFF).toByte() }
        thumbPayload = ByteArray(512) { ((it * 29 + 3) and 0xFF).toByte() }

        File(videosDir, "$validMapId.mp4").writeBytes(videoPayload)
        File(thumbsDir, "$validMapId.jpg").writeBytes(thumbPayload)

        server = LocalRangeServer(videosDir, thumbsDir)
        port = server.start()
        client = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .build()
    }

    @After
    fun tearDown() {
        server.stop()
    }

    private fun extractToken(url: String): String {
        val parts = URI(url).path.split("/")
        return parts[1]
    }

    private fun rawHttpStatus(path: String): Int {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 5000
            val out = socket.getOutputStream()
            out.write(
                "GET $path HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nConnection: close\r\n\r\n"
                    .toByteArray(StandardCharsets.US_ASCII),
            )
            out.flush()
            val input = BufferedInputStream(socket.getInputStream())
            val line = ByteArrayOutputStream()
            while (true) {
                val b = input.read()
                if (b == -1 || b == '\n'.code) break
                if (b != '\r'.code) line.write(b)
            }
            val statusLine = line.toString(StandardCharsets.US_ASCII.name())
            return statusLine.split(" ")[1].toInt()
        }
    }

    @Test
    fun bindsStrictlyToLoopbackAndRejectsWrongOrMissingTokenWith403() {
        val url = server.urlFor(validMapId)
        val uri = URI(url)
        assertEquals("http", uri.scheme)
        assertEquals("127.0.0.1", uri.host)
        assertEquals(port, uri.port)
        assertTrue(uri.path.endsWith("/video/$validMapId.mp4"))

        val wrongReq = Request.Builder()
            .url("http://127.0.0.1:$port/${"a".repeat(32)}/video/$validMapId.mp4")
            .build()
        client.newCall(wrongReq).execute().use { res ->
            assertEquals(403, res.code)
        }

        val missingReq = Request.Builder()
            .url("http://127.0.0.1:$port/video/$validMapId.mp4")
            .build()
        client.newCall(missingReq).execute().use { res ->
            assertEquals(403, res.code)
        }

        assertEquals(403, rawHttpStatus("/"))
    }

    @Test
    fun serves200FullVideoWithAcceptRanges() {
        val req = Request.Builder().url(server.urlFor(validMapId)).build()
        client.newCall(req).execute().use { res ->
            assertEquals(200, res.code)
            assertEquals("bytes", res.header("Accept-Ranges"))
            assertEquals("video/mp4", res.header("Content-Type"))
            assertEquals(videoPayload.size.toString(), res.header("Content-Length"))
            assertArrayEquals(videoPayload, res.body!!.bytes())
        }
    }

    @Test
    fun serves206MidFileOpenEndedAndSuffixRangeSlices() {
        val url = server.urlFor(validMapId)

        // Mid-file range
        val midReq = Request.Builder().url(url).header("Range", "bytes=100-199").build()
        client.newCall(midReq).execute().use { res ->
            assertEquals(206, res.code)
            assertEquals("bytes", res.header("Accept-Ranges"))
            assertEquals("bytes 100-199/${videoPayload.size}", res.header("Content-Range"))
            assertEquals("100", res.header("Content-Length"))
            assertArrayEquals(videoPayload.copyOfRange(100, 200), res.body!!.bytes())
        }

        // Open-ended range
        val openReq = Request.Builder().url(url).header("Range", "bytes=1800-").build()
        client.newCall(openReq).execute().use { res ->
            assertEquals(206, res.code)
            assertEquals("bytes 1800-${videoPayload.size - 1}/${videoPayload.size}", res.header("Content-Range"))
            assertEquals((videoPayload.size - 1800).toString(), res.header("Content-Length"))
            assertArrayEquals(videoPayload.copyOfRange(1800, videoPayload.size), res.body!!.bytes())
        }

        // Suffix range
        val suffixReq = Request.Builder().url(url).header("Range", "bytes=-250").build()
        client.newCall(suffixReq).execute().use { res ->
            assertEquals(206, res.code)
            val start = videoPayload.size - 250
            assertEquals("bytes $start-${videoPayload.size - 1}/${videoPayload.size}", res.header("Content-Range"))
            assertEquals("250", res.header("Content-Length"))
            assertArrayEquals(videoPayload.copyOfRange(start, videoPayload.size), res.body!!.bytes())
        }
    }

    @Test
    fun returns416ForOutOfBoundsAndInvalidRanges() {
        val url = server.urlFor(validMapId)

        val oobReq = Request.Builder().url(url).header("Range", "bytes=${videoPayload.size}-").build()
        client.newCall(oobReq).execute().use { res ->
            assertEquals(416, res.code)
            assertEquals("bytes */${videoPayload.size}", res.header("Content-Range"))
        }

        val invertedReq = Request.Builder().url(url).header("Range", "bytes=500-100").build()
        client.newCall(invertedReq).execute().use { res ->
            assertEquals(416, res.code)
            assertEquals("bytes */${videoPayload.size}", res.header("Content-Range"))
        }

        val zeroSuffixReq = Request.Builder().url(url).header("Range", "bytes=-0").build()
        client.newCall(zeroSuffixReq).execute().use { res ->
            assertEquals(416, res.code)
            assertEquals("bytes */${videoPayload.size}", res.header("Content-Range"))
        }
    }

    @Test
    fun servesThumbnailsWithJpegContentType() {
        val url = server.thumbnailUrlFor(validMapId)
        assertTrue(URI(url).path.endsWith("/thumb/$validMapId.jpg"))

        val req = Request.Builder().url(url).build()
        client.newCall(req).execute().use { res ->
            assertEquals(200, res.code)
            assertEquals("image/jpeg", res.header("Content-Type"))
            assertEquals("bytes", res.header("Accept-Ranges"))
            assertArrayEquals(thumbPayload, res.body!!.bytes())
        }
    }

    @Test
    fun rejectsPathTraversalInvalidIdsAndMissingFilesWith404() {
        val token = extractToken(server.urlFor(validMapId))
        val secret = File(tempFolder.root, "secret.txt")
        secret.writeText("do-not-expose")

        assertEquals(404, rawHttpStatus("/$token/video/../../secret.txt"))
        assertEquals(404, rawHttpStatus("/$token/video/%2e%2e/secret.txt"))
        assertEquals(404, rawHttpStatus("/$token/video/abc.mp4"))
        assertEquals(404, rawHttpStatus("/$token/video/12345.mp4"))
        assertEquals(404, rawHttpStatus("/$token/video/$validMapId.jpg"))
        assertEquals(404, rawHttpStatus("/$token/thumb/$validMapId.mp4"))
        assertEquals(404, rawHttpStatus("/$token/video/999999999999.mp4"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun urlForRejectsInvalidMapId() {
        server.urlFor("../secret")
    }

    @Test
    fun stopClosesActiveOpenClientSocketImmediately() {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 2000
            val out = socket.getOutputStream()
            // Send incomplete HTTP request so the server worker remains blocked waiting for headers.
            out.write("GET / HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
            Thread.sleep(150)

            val stopStartNanos = System.nanoTime()
            server.stop()

            val readResult = try {
                socket.getInputStream().read()
            } catch (e: java.net.SocketTimeoutException) {
                throw AssertionError("server.stop() did not close active client socket before timeout", e)
            } catch (_: IOException) {
                -1
            }
            val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - stopStartNanos)
            assertEquals("Expected server.stop() to close active client socket", -1, readResult)
            assertTrue("Expected immediate close on stop(), took ${elapsedMs}ms", elapsedMs < 1500L)
        }
    }

    @Test
    fun servesMultiChunkRangeOverLargePayload() {
        val largeId = "223456789012"
        val largePayload = ByteArray(256 * 1024) { ((it * 37 + 11) and 0xFF).toByte() }
        File(videosDir, "$largeId.mp4").writeBytes(largePayload)

        val url = server.urlFor(largeId)
        val rangeReq = Request.Builder()
            .url(url)
            .header("Range", "bytes=10000-220000")
            .build()
        client.newCall(rangeReq).execute().use { res ->
            assertEquals(206, res.code)
            assertEquals("bytes", res.header("Accept-Ranges"))
            assertEquals("bytes 10000-220000/${largePayload.size}", res.header("Content-Range"))
            assertEquals((220000 - 10000 + 1).toString(), res.header("Content-Length"))
            assertArrayEquals(largePayload.copyOfRange(10000, 220001), res.body!!.bytes())
        }

        val fullReq = Request.Builder().url(url).build()
        client.newCall(fullReq).execute().use { res ->
            assertEquals(200, res.code)
            assertEquals(largePayload.size.toString(), res.header("Content-Length"))
            assertArrayEquals(largePayload, res.body!!.bytes())
        }
    }
}
