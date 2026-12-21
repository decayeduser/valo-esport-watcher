package com.valounivr.app.sync

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale

object ApkUpdateVerifier {
    private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")

    fun isValidSha256Hex(raw: String): Boolean {
        return SHA256_REGEX.matches(raw.trim().lowercase(Locale.ROOT))
    }

    fun downloadVerifiedApk(
        url: String,
        headers: Map<String, String> = emptyMap(),
        destApk: File,
        expectedSha256: String,
        client: OkHttpClient = ResumableDownloader.defaultClient(),
        onVerified: (File) -> Unit = {},
    ): File {
        val parsedUrl = url.toHttpUrlOrNull()
        if (parsedUrl == null || (parsedUrl.scheme != "http" && parsedUrl.scheme != "https")) {
            throw IllegalArgumentException("Invalid APK URL: expected http or https URL")
        }

        val normalizedExpected = expectedSha256.trim().lowercase(Locale.ROOT)
        if (!SHA256_REGEX.matches(normalizedExpected)) {
            throw IllegalArgumentException("Invalid expectedSha256: expected 64 hexadecimal characters")
        }

        destApk.parentFile?.mkdirs()
        val partFile = File(destApk.parentFile, "${destApk.name}.part")

        val requestBuilder = Request.Builder().url(parsedUrl).get()
        for ((name, value) in headers) {
            if (!name.equals("Range", ignoreCase = true)) {
                requestBuilder.header(name, value)
            }
        }

        try {
            client.newCall(requestBuilder.build()).execute().use { response ->
                if (response.code != 200) {
                    throw IOException("APK download failed with HTTP ${response.code}: ${response.message}")
                }
                val body = response.body ?: throw IOException("Empty APK response body")
                val expectedContentLength = body.contentLength()
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(ResumableDownloader.BUFFER_SIZE)
                var totalRead = 0L
                val actualHash: String
                val matched: Boolean

                FileOutputStream(partFile, false).use { output ->
                    body.byteStream().use { input ->
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            totalRead += read
                        }
                    }
                    output.flush()
                    if (expectedContentLength >= 0L && totalRead != expectedContentLength) {
                        throw IOException(
                            "Truncated APK download: expected $expectedContentLength bytes, received $totalRead",
                        )
                    }
                    actualHash = digest.digest().joinToString("") { "%02x".format(Locale.ROOT, it) }
                    matched = MessageDigest.isEqual(
                        actualHash.toByteArray(Charsets.UTF_8),
                        normalizedExpected.toByteArray(Charsets.UTF_8),
                    )
                    if (matched) {
                        output.fd.sync()
                    }
                }

                if (!matched) {
                    throw ChecksumMismatchException(
                        expected = normalizedExpected,
                        actual = actualHash,
                    )
                }
            }

            if (!ResumableDownloader.atomicRename(partFile, destApk)) {
                throw IOException("Failed to atomically move verified APK to ${destApk.name}")
            }
        } catch (e: ChecksumMismatchException) {
            partFile.delete()
            destApk.delete()
            throw e
        } catch (e: Throwable) {
            partFile.delete()
            destApk.delete()
            throw e
        }

        onVerified(destApk)
        return destApk
    }
}
