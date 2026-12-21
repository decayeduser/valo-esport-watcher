package com.valounivr.app.sync

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max

class DownloadCancelToken {
    private val cancelled = AtomicBoolean(false)
    private val activeCall = AtomicReference<Call?>(null)

    fun isCancelled(): Boolean = cancelled.get()

    fun cancel() {
        cancelled.set(true)
        activeCall.getAndSet(null)?.cancel()
    }

    internal fun attach(call: Call) {
        activeCall.set(call)
        if (cancelled.get()) {
            activeCall.compareAndSet(call, null)
            call.cancel()
        }
    }

    internal fun detach(call: Call) {
        activeCall.compareAndSet(call, null)
    }
}

class ChecksumMismatchException(
    val expected: String,
    val actual: String,
) : IOException("SHA-256 mismatch: expected $expected, got $actual")

class DownloadCancelledException : IOException("Download cancelled")

data class DownloadProgress(
    val bytesDownloaded: Long,
    val totalBytes: Long,
    val speedBps: Long,
)

class ResumableDownloader(
    private val client: OkHttpClient = defaultClient(),
) {
    companion object {
        const val BUFFER_SIZE = 64 * 1024
        const val TOKEN_HEADER = "X-ValoUnivr-Token"
        private const val PROGRESS_INTERVAL_NANOS = 150_000_000L

        private val CONTENT_RANGE_PARTIAL_REGEX =
            Regex("^bytes\\s+(\\d+)-(\\d+)/(\\d+|\\*)$", RegexOption.IGNORE_CASE)
        private val CONTENT_RANGE_UNSAT_REGEX =
            Regex("^bytes\\s+\\*/(\\d+)$", RegexOption.IGNORE_CASE)

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(true)
            .build()

        fun sha256Hex(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(BUFFER_SIZE)
            FileInputStream(file).use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(Locale.ROOT, it) }
        }

        fun atomicRename(source: File, destination: File): Boolean {
            if (source.renameTo(destination)) {
                return true
            }
            // Fallback for non-POSIX filesystems (e.g. Windows JVM tests) where renameTo fails if destination exists.
            if (destination.exists()) {
                val backup = File(destination.parentFile, "${destination.name}.bak")
                if (backup.exists()) backup.delete()
                if (destination.renameTo(backup)) {
                    if (source.renameTo(destination)) {
                        backup.delete()
                        return true
                    }
                    backup.renameTo(destination)
                }
            }
            return false
        }

        fun parseContentRangeStart(contentRange: String?): Long? {
            if (contentRange.isNullOrBlank()) return null
            val match = CONTENT_RANGE_PARTIAL_REGEX.matchEntire(contentRange.trim()) ?: return null
            return match.groupValues[1].toLongOrNull()
        }

        fun parseContentRangeTotal(contentRange: String?): Long? {
            if (contentRange.isNullOrBlank()) return null
            val trimmed = contentRange.trim()
            CONTENT_RANGE_PARTIAL_REGEX.matchEntire(trimmed)?.let { match ->
                val rawTotal = match.groupValues[3]
                return if (rawTotal == "*") null else rawTotal.toLongOrNull()
            }
            CONTENT_RANGE_UNSAT_REGEX.matchEntire(trimmed)?.let { match ->
                return match.groupValues[1].toLongOrNull()
            }
            return null
        }
    }

    fun downloadWithResume(
        url: String,
        headers: Map<String, String> = emptyMap(),
        destFile: File,
        expectedSha256: String,
        fileSizeBytes: Long? = null,
        isCancelled: () -> Boolean = { false },
        cancelToken: DownloadCancelToken? = null,
        onVerifying: () -> Unit = {},
        onProgress: (DownloadProgress) -> Unit = {},
    ) {
        val normalizedExpected = expectedSha256.trim().lowercase(Locale.ROOT)
        if (normalizedExpected.isEmpty()) {
            throw IllegalArgumentException("expectedSha256 must not be blank")
        }

        val checkCancelled = { isCancelled() || (cancelToken?.isCancelled() == true) }
        if (checkCancelled()) {
            throw DownloadCancelledException()
        }

        destFile.parentFile?.mkdirs()
        val partFile = File(destFile.parentFile, "${destFile.name}.part")
        val existingBytes = if (partFile.exists()) partFile.length() else 0L

        val requestBuilder = Request.Builder().url(url).get()
        for ((name, value) in headers) {
            if (!name.equals("Range", ignoreCase = true)) {
                requestBuilder.header(name, value)
            }
        }
        if (existingBytes > 0L) {
            requestBuilder.header("Range", "bytes=$existingBytes-")
        }

        val startNanos = System.nanoTime()
        var lastEmitNanos = 0L
        var bytesDownloaded: Long
        var totalBytes: Long
        var sessionBytes = 0L

        val call = client.newCall(requestBuilder.build())
        cancelToken?.attach(call)
        try {
            if (checkCancelled()) {
                call.cancel()
                throw DownloadCancelledException()
            }
            call.execute().use { response ->
                val code = response.code
                val contentRange = response.header("Content-Range")
                val body = response.body

                when {
                    code == 416 -> {
                        if (existingBytes <= 0L) {
                            throw IOException("HTTP 416 Range Not Satisfiable with empty partial file")
                        }
                        val remoteTotal = parseContentRangeTotal(contentRange)
                        if (remoteTotal != null && existingBytes > remoteTotal) {
                            partFile.delete()
                            throw IOException("Partial file exceeds server length: $existingBytes > $remoteTotal")
                        }
                        verifyAndPromote(partFile, destFile, normalizedExpected, onVerifying)
                        val finalSize = destFile.length()
                        onProgress(DownloadProgress(finalSize, finalSize, 0L))
                        return
                    }

                    code == 206 -> {
                        if (existingBytes > 0L) {
                            val rangeStart = parseContentRangeStart(contentRange)
                            if (rangeStart != null && rangeStart != existingBytes) {
                                throw IOException(
                                    "Server returned unexpected Content-Range start: $rangeStart (expected $existingBytes)",
                                )
                            }
                        }
                        if (body == null) throw IOException("Empty response body for HTTP 206")
                        val append = existingBytes > 0L
                        bytesDownloaded = if (append) existingBytes else 0L
                        val bodyLen = body.contentLength()
                        totalBytes = parseContentRangeTotal(contentRange)
                            ?: if (bodyLen >= 0L) bytesDownloaded + bodyLen else (fileSizeBytes ?: -1L)

                        streamToFile(
                            body = body.byteStream(),
                            partFile = partFile,
                            append = append,
                            initialBytes = bytesDownloaded,
                            totalBytes = totalBytes,
                            startNanos = startNanos,
                            isCancelled = checkCancelled,
                            onProgress = { progress, elapsedSessionBytes, now ->
                                bytesDownloaded = progress.bytesDownloaded
                                sessionBytes = elapsedSessionBytes
                                lastEmitNanos = now
                                onProgress(progress)
                            },
                            lastEmitNanosProvider = { lastEmitNanos },
                        ).also { written ->
                            sessionBytes = written
                            bytesDownloaded += written
                        }
                    }

                    code == 200 -> {
                        if (body == null) throw IOException("Empty response body for HTTP 200")
                        bytesDownloaded = 0L
                        val bodyLen = body.contentLength()
                        totalBytes = if (bodyLen >= 0L) bodyLen else (fileSizeBytes ?: -1L)

                        streamToFile(
                            body = body.byteStream(),
                            partFile = partFile,
                            append = false,
                            initialBytes = 0L,
                            totalBytes = totalBytes,
                            startNanos = startNanos,
                            isCancelled = checkCancelled,
                            onProgress = { progress, elapsedSessionBytes, now ->
                                bytesDownloaded = progress.bytesDownloaded
                                sessionBytes = elapsedSessionBytes
                                lastEmitNanos = now
                                onProgress(progress)
                            },
                            lastEmitNanosProvider = { lastEmitNanos },
                        ).also { written ->
                            sessionBytes = written
                            bytesDownloaded = written
                        }
                    }

                    else -> {
                        throw IOException("Download failed with HTTP $code: ${response.message}")
                    }
                }
            }
        } catch (e: DownloadCancelledException) {
            throw e
        } catch (e: IOException) {
            if (checkCancelled() || call.isCanceled()) {
                throw DownloadCancelledException()
            }
            throw e
        } finally {
            cancelToken?.detach(call)
        }

        if (checkCancelled()) {
            throw DownloadCancelledException()
        }

        verifyAndPromote(partFile, destFile, normalizedExpected, onVerifying)

        val finalSize = destFile.length()
        val elapsedSec = max((System.nanoTime() - startNanos) / 1_000_000_000.0, 0.001)
        val speedBps = (sessionBytes / elapsedSec).toLong()
        onProgress(DownloadProgress(finalSize, finalSize, speedBps))
    }

    fun downloadThumbnail(
        url: String,
        headers: Map<String, String> = emptyMap(),
        destFile: File,
        isCancelled: () -> Boolean = { false },
        cancelToken: DownloadCancelToken? = null,
    ) {
        val checkCancelled = { isCancelled() || (cancelToken?.isCancelled() == true) }
        if (checkCancelled()) {
            throw DownloadCancelledException()
        }

        destFile.parentFile?.mkdirs()
        val tmpFile = File(destFile.parentFile, "${destFile.name}.tmp")
        val requestBuilder = Request.Builder().url(url).get()
        for ((name, value) in headers) {
            requestBuilder.header(name, value)
        }

        val call = client.newCall(requestBuilder.build())
        cancelToken?.attach(call)
        try {
            if (checkCancelled()) {
                call.cancel()
                throw DownloadCancelledException()
            }
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    throw IOException("Thumbnail download failed with HTTP ${response.code}: ${response.message}")
                }
                val body = response.body ?: throw IOException("Empty thumbnail response body")
                val buffer = ByteArray(BUFFER_SIZE)
                body.byteStream().use { input ->
                    FileOutputStream(tmpFile, false).use { output ->
                        while (true) {
                            if (checkCancelled()) {
                                throw DownloadCancelledException()
                            }
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                        }
                        output.flush()
                    }
                }
            }

            if (checkCancelled()) {
                throw DownloadCancelledException()
            }
            if (!atomicRename(tmpFile, destFile)) {
                throw IOException("Failed to rename ${tmpFile.name} to ${destFile.name}")
            }
        } catch (e: Exception) {
            tmpFile.delete()
            if (e is DownloadCancelledException) throw e
            if (checkCancelled() || call.isCanceled()) throw DownloadCancelledException()
            throw e
        } finally {
            cancelToken?.detach(call)
        }
    }

    private fun streamToFile(
        body: java.io.InputStream,
        partFile: File,
        append: Boolean,
        initialBytes: Long,
        totalBytes: Long,
        startNanos: Long,
        isCancelled: () -> Boolean,
        onProgress: (DownloadProgress, Long, Long) -> Unit,
        lastEmitNanosProvider: () -> Long,
    ): Long {
        val buffer = ByteArray(BUFFER_SIZE)
        var sessionBytes = 0L
        FileOutputStream(partFile, append).use { output ->
            body.use { input ->
                while (true) {
                    if (isCancelled()) {
                        output.flush()
                        throw DownloadCancelledException()
                    }
                    val read = input.read(buffer)
                    if (read == -1) break
                    output.write(buffer, 0, read)
                    sessionBytes += read

                    val now = System.nanoTime()
                    val lastEmit = lastEmitNanosProvider()
                    if (lastEmit == 0L || now - lastEmit >= PROGRESS_INTERVAL_NANOS) {
                        val elapsedSec = max((now - startNanos) / 1_000_000_000.0, 0.001)
                        val speedBps = (sessionBytes / elapsedSec).toLong()
                        val totalNow = if (totalBytes >= 0L) totalBytes else -1L
                        onProgress(
                            DownloadProgress(
                                bytesDownloaded = initialBytes + sessionBytes,
                                totalBytes = totalNow,
                                speedBps = speedBps,
                            ),
                            sessionBytes,
                            now,
                        )
                    }
                }
            }
            output.flush()
        }
        return sessionBytes
    }

    private fun verifyAndPromote(
        partFile: File,
        destFile: File,
        normalizedExpected: String,
        onVerifying: () -> Unit,
    ) {
        onVerifying()
        val actualHash = sha256Hex(partFile)
        val matched = MessageDigest.isEqual(
            actualHash.toByteArray(Charsets.UTF_8),
            normalizedExpected.toByteArray(Charsets.UTF_8),
        )
        if (!matched) {
            partFile.delete()
            throw ChecksumMismatchException(expected = normalizedExpected, actual = actualHash)
        }
        if (!atomicRename(partFile, destFile)) {
            throw IOException("Failed to atomically move verified download to ${destFile.name}")
        }
    }
}
