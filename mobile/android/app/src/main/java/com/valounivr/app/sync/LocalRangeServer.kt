package com.valounivr.app.sync

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Collections
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min

class LocalRangeServer(
    private val videosDir: File,
    private val thumbnailsDir: File = File(videosDir.parentFile ?: videosDir, "thumbnails"),
    private val maxThreads: Int = 8,
) {
    companion object {
        const val BUFFER_SIZE = 64 * 1024
        private const val SOCKET_TIMEOUT_MS = 15_000
        private const val MAX_LINE_BYTES = 8 * 1024
        private const val MAX_HEADERS = 100
        private const val LOOPBACK_HOST = "127.0.0.1"

        val MAP_ID_REGEX = Regex("^[0-9]{12}$")
        private val VIDEO_FILE_REGEX = Regex("^[0-9]{12}\\.mp4$")
        private val THUMB_FILE_REGEX = Regex("^[0-9]{12}\\.jpg$")
        private val RANGE_REGEX = Regex("^bytes=(\\d*)-(\\d*)$", RegexOption.IGNORE_CASE)

        private fun generateSessionToken(): String {
            val bytes = ByteArray(16)
            SecureRandom().nextBytes(bytes)
            return bytes.joinToString("") { "%02x".format(Locale.ROOT, it) }
        }
    }

    private val sessionToken: String = generateSessionToken()
    private val sessionTokenBytes: ByteArray = sessionToken.toByteArray(StandardCharsets.UTF_8)
    private val running = AtomicBoolean(false)
    private val activeClients: MutableSet<Socket> =
        Collections.newSetFromMap(ConcurrentHashMap<Socket, Boolean>())

    @Volatile
    private var serverSocket: ServerSocket? = null

    @Volatile
    private var executor: ExecutorService? = null

    @Volatile
    private var acceptThread: Thread? = null

    @Volatile
    private var boundPort: Int = -1

    @Synchronized
    fun start(): Int {
        if (running.get() && boundPort > 0) {
            return boundPort
        }
        val socket = ServerSocket(0, 50, InetAddress.getByName(LOOPBACK_HOST))
        val port = socket.localPort
        val workerCounter = AtomicInteger(1)
        val pool = Executors.newFixedThreadPool(maxThreads) { runnable ->
            Thread(runnable, "valo-range-worker-${workerCounter.getAndIncrement()}").apply {
                isDaemon = true
            }
        }
        serverSocket = socket
        executor = pool
        boundPort = port
        running.set(true)

        val thread = Thread({
            acceptLoop(socket, pool)
        }, "valo-range-accept").apply {
            isDaemon = true
        }
        acceptThread = thread
        thread.start()
        return port
    }

    @Synchronized
    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: IOException) {
            // Already closed.
        }
        serverSocket = null
        boundPort = -1

        val clientsSnapshot = activeClients.toList()
        activeClients.clear()
        for (client in clientsSnapshot) {
            try {
                client.close()
            } catch (_: IOException) {
                // Already closed.
            }
        }

        executor?.shutdownNow()
        executor = null

        val thread = acceptThread
        acceptThread = null
        if (thread != null && thread !== Thread.currentThread()) {
            try {
                thread.join(1000)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
    }

    fun urlFor(videoId: String): String {
        require(MAP_ID_REGEX.matches(videoId)) { "Invalid videoId: expected 12 digits" }
        val port = requireRunningPort()
        return "http://$LOOPBACK_HOST:$port/$sessionToken/video/$videoId.mp4"
    }

    fun thumbnailUrlFor(mapId: String): String {
        require(MAP_ID_REGEX.matches(mapId)) { "Invalid mapId: expected 12 digits" }
        val port = requireRunningPort()
        return "http://$LOOPBACK_HOST:$port/$sessionToken/thumb/$mapId.jpg"
    }

    private fun requireRunningPort(): Int {
        val port = boundPort
        check(running.get() && port > 0) { "LocalRangeServer is not started" }
        return port
    }

    private fun acceptLoop(socket: ServerSocket, pool: ExecutorService) {
        while (running.get()) {
            val client = try {
                socket.accept()
            } catch (_: IOException) {
                break
            }
            if (!client.inetAddress.isLoopbackAddress) {
                try {
                    client.close()
                } catch (_: IOException) {
                    // Ignore.
                }
                continue
            }
            activeClients.add(client)
            if (!running.get()) {
                activeClients.remove(client)
                try {
                    client.close()
                } catch (_: IOException) {
                    // Ignore.
                }
                break
            }
            try {
                pool.execute {
                    handleClient(client)
                }
            } catch (_: RuntimeException) {
                activeClients.remove(client)
                try {
                    client.close()
                } catch (_: IOException) {
                    // Ignore.
                }
            }
        }
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.use { client ->
                try {
                    client.soTimeout = SOCKET_TIMEOUT_MS
                    val input = BufferedInputStream(client.getInputStream())
                    val output = client.getOutputStream()

                    val requestLine = readAsciiLine(input) ?: return
                    val parts = requestLine.split(" ")
                    if (parts.size < 2) {
                        sendStatus(output, 400, "Bad Request")
                        return
                    }
                    val method = parts[0]
                    val rawTarget = parts[1]

                    val headers = readHeaders(input) ?: run {
                        sendStatus(output, 400, "Bad Request")
                        return
                    }

                    val pathOnly = rawTarget.substringBefore('?')
                    if (!pathOnly.startsWith("/")) {
                        sendStatus(output, 403, "Forbidden")
                        return
                    }

                    val segments = pathOnly.split("/")
                    // Valid path has exact form: /<token>/<video|thumb>/<12-digit-id>.<mp4|jpg>
                    val providedToken = if (segments.size >= 2) segments[1] else ""
                    if (!isValidToken(providedToken)) {
                        sendStatus(output, 403, "Forbidden")
                        return
                    }

                    val isHead = method == "HEAD"
                    if (method != "GET" && !isHead) {
                        sendStatus(output, 405, "Method Not Allowed", mapOf("Allow" to "GET, HEAD"))
                        return
                    }

                    if (segments.size != 4 || hasUnsafePathCharacters(pathOnly)) {
                        sendStatus(output, 404, "Not Found")
                        return
                    }

                    val kind = segments[2]
                    val fileName = segments[3]
                    val resolved = resolveMediaFile(kind, fileName) ?: run {
                        sendStatus(output, 404, "Not Found")
                        return
                    }

                    serveFile(
                        file = resolved.file,
                        contentType = resolved.contentType,
                        rangeHeader = headers["range"],
                        headOnly = isHead,
                        output = output,
                    )
                } catch (_: IOException) {
                    // Client disconnected, timed out, or server stopped while streaming.
                }
            }
        } finally {
            activeClients.remove(socket)
        }
    }

    private fun isValidToken(provided: String): Boolean {
        if (provided.isEmpty()) return false
        return MessageDigest.isEqual(
            provided.toByteArray(StandardCharsets.UTF_8),
            sessionTokenBytes,
        )
    }

    private fun hasUnsafePathCharacters(path: String): Boolean {
        return path.contains("..") ||
            path.contains('%') ||
            path.contains('\\') ||
            path.indexOf('\u0000') >= 0
    }

    private data class ResolvedMedia(val file: File, val contentType: String)

    private fun resolveMediaFile(kind: String, fileName: String): ResolvedMedia? {
        val (baseDir, regex, contentType) = when (kind) {
            "video" -> Triple(videosDir, VIDEO_FILE_REGEX, "video/mp4")
            "thumb" -> Triple(thumbnailsDir, THUMB_FILE_REGEX, "image/jpeg")
            else -> return null
        }
        if (!regex.matches(fileName)) return null
        val rootCanonical = baseDir.canonicalFile
        val targetCanonical = File(rootCanonical, fileName).canonicalFile
        if (targetCanonical.parentFile != rootCanonical) return null
        if (!targetCanonical.isFile || !targetCanonical.canRead()) return null
        return ResolvedMedia(targetCanonical, contentType)
    }

    private sealed class RangeParseResult {
        data object Ignore : RangeParseResult()
        data object Unsatisfiable : RangeParseResult()
        data class Satisfiable(val start: Long, val end: Long) : RangeParseResult()
    }

    private fun parseRangeHeader(rawHeader: String, fileLength: Long): RangeParseResult {
        val trimmed = rawHeader.trim()
        // RFC 7233 allows ignoring multi-range requests and returning 200 OK.
        if (trimmed.contains(',')) {
            return RangeParseResult.Ignore
        }
        val match = RANGE_REGEX.matchEntire(trimmed) ?: return RangeParseResult.Unsatisfiable
        if (fileLength <= 0L) return RangeParseResult.Unsatisfiable

        val startStr = match.groupValues[1]
        val endStr = match.groupValues[2]
        if (startStr.isEmpty() && endStr.isEmpty()) {
            return RangeParseResult.Unsatisfiable
        }

        return if (startStr.isEmpty()) {
            val suffix = endStr.toLongOrNull() ?: return RangeParseResult.Unsatisfiable
            if (suffix <= 0L) return RangeParseResult.Unsatisfiable
            val start = max(0L, fileLength - suffix)
            RangeParseResult.Satisfiable(start, fileLength - 1L)
        } else if (endStr.isEmpty()) {
            val start = startStr.toLongOrNull() ?: return RangeParseResult.Unsatisfiable
            if (start < 0L || start >= fileLength) return RangeParseResult.Unsatisfiable
            RangeParseResult.Satisfiable(start, fileLength - 1L)
        } else {
            val start = startStr.toLongOrNull() ?: return RangeParseResult.Unsatisfiable
            val end = endStr.toLongOrNull() ?: return RangeParseResult.Unsatisfiable
            if (start < 0L || end < start || start >= fileLength) {
                return RangeParseResult.Unsatisfiable
            }
            RangeParseResult.Satisfiable(start, min(end, fileLength - 1L))
        }
    }

    private fun serveFile(
        file: File,
        contentType: String,
        rangeHeader: String?,
        headOnly: Boolean,
        output: OutputStream,
    ) {
        val fileLength = file.length()
        val (statusCode, statusText, start, end, contentRange) = when {
            rangeHeader == null -> {
                ResponsePlan(200, "OK", 0L, fileLength - 1L, null)
            }

            else -> when (val parsed = parseRangeHeader(rangeHeader, fileLength)) {
                is RangeParseResult.Ignore -> {
                    ResponsePlan(200, "OK", 0L, fileLength - 1L, null)
                }

                is RangeParseResult.Unsatisfiable -> {
                    sendStatus(
                        output = output,
                        code = 416,
                        reason = "Range Not Satisfiable",
                        extraHeaders = mapOf(
                            "Accept-Ranges" to "bytes",
                            "Content-Range" to "bytes */$fileLength",
                        ),
                    )
                    return
                }

                is RangeParseResult.Satisfiable -> {
                    ResponsePlan(
                        statusCode = 206,
                        statusText = "Partial Content",
                        start = parsed.start,
                        end = parsed.end,
                        contentRange = "bytes ${parsed.start}-${parsed.end}/$fileLength",
                    )
                }
            }
        }

        val contentLength = if (fileLength == 0L) 0L else (end - start + 1L)
        val headerBuilder = StringBuilder()
            .append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\r\n")
            .append("Content-Type: ").append(contentType).append("\r\n")
            .append("Accept-Ranges: bytes\r\n")
            .append("Content-Length: ").append(contentLength).append("\r\n")
            .append("Cache-Control: no-store\r\n")
        if (contentRange != null) {
            headerBuilder.append("Content-Range: ").append(contentRange).append("\r\n")
        }
        headerBuilder.append("Connection: close\r\n\r\n")
        output.write(headerBuilder.toString().toByteArray(StandardCharsets.US_ASCII))
        output.flush()

        if (headOnly || contentLength <= 0L) {
            return
        }

        RandomAccessFile(file, "r").use { raf ->
            raf.seek(start)
            val buffer = ByteArray(BUFFER_SIZE)
            var remaining = contentLength
            while (remaining > 0L) {
                val toRead = min(buffer.size.toLong(), remaining).toInt()
                val read = raf.read(buffer, 0, toRead)
                if (read == -1) break
                output.write(buffer, 0, read)
                remaining -= read
            }
            output.flush()
        }
    }

    private data class ResponsePlan(
        val statusCode: Int,
        val statusText: String,
        val start: Long,
        val end: Long,
        val contentRange: String?,
    )

    private fun readAsciiLine(input: BufferedInputStream): String? {
        val buf = ByteArrayOutputStream()
        var sawAny = false
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (sawAny) buf.toString(StandardCharsets.US_ASCII.name()) else null
            }
            sawAny = true
            if (b == '\n'.code) {
                return buf.toString(StandardCharsets.US_ASCII.name())
            }
            if (b != '\r'.code) {
                if (buf.size() >= MAX_LINE_BYTES) {
                    throw IOException("HTTP line exceeds maximum length")
                }
                buf.write(b)
            }
        }
    }

    private fun readHeaders(input: BufferedInputStream): Map<String, String>? {
        val headers = HashMap<String, String>()
        var count = 0
        while (true) {
            val line = readAsciiLine(input) ?: return headers
            if (line.isEmpty()) {
                return headers
            }
            count++
            if (count > MAX_HEADERS) {
                return null
            }
            val colon = line.indexOf(':')
            if (colon <= 0) {
                return null
            }
            val name = line.substring(0, colon).trim().lowercase(Locale.ROOT)
            val value = line.substring(colon + 1).trim()
            headers[name] = value
        }
    }

    private fun sendStatus(
        output: OutputStream,
        code: Int,
        reason: String,
        extraHeaders: Map<String, String> = emptyMap(),
    ) {
        val sb = StringBuilder()
            .append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n")
            .append("Content-Length: 0\r\n")
            .append("Cache-Control: no-store\r\n")
        for ((k, v) in extraHeaders) {
            sb.append(k).append(": ").append(v).append("\r\n")
        }
        sb.append("Connection: close\r\n\r\n")
        output.write(sb.toString().toByteArray(StandardCharsets.US_ASCII))
        output.flush()
    }
}
