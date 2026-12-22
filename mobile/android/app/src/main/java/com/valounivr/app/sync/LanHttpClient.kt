package com.valounivr.app.sync

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.TimeUnit

data class LanHttpResponse(
    val status: Int,
    val statusText: String,
    val body: String,
)

data class DiscoveredLanHub(
    val host: String,
    val port: Int,
    val name: String,
)

object LanDiscoveryParser {
    const val DISCOVERY_UDP_PORT = 8743
    const val DISCOVERY_MAGIC = "VALO_UNIVR_DISCOVER"

    fun isLoopbackOrInvalidHost(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return true
        val normalized = raw.trim().substringBefore('%').lowercase(Locale.ROOT)
        if (normalized.isEmpty()) return true
        if (
            normalized == "localhost" ||
            normalized == "::1" ||
            normalized == "0:0:0:0:0:0:0:1" ||
            normalized == "0.0.0.0" ||
            normalized.startsWith("127.")
        ) {
            return true
        }
        return false
    }

    private val STRING_FIELD_REGEX = Regex(""""([a-zA-Z0-9_]+)"\s*:\s*"((?:\\.|[^"\\])*)"""")
    private val INT_FIELD_REGEX = Regex(""""([a-zA-Z0-9_]+)"\s*:\s*(\d+)""")

    private fun unescapeJsonString(raw: String): String {
        if (!raw.contains('\\')) return raw
        val sb = StringBuilder(raw.length)
        var i = 0
        while (i < raw.length) {
            val ch = raw[i]
            if (ch == '\\' && i + 1 < raw.length) {
                when (val next = raw[i + 1]) {
                    '"', '\\', '/' -> sb.append(next)
                    'b' -> sb.append('\b')
                    'f' -> sb.append('\u000C')
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    't' -> sb.append('\t')
                    else -> sb.append(next)
                }
                i += 2
            } else {
                sb.append(ch)
                i += 1
            }
        }
        return sb.toString()
    }

    fun parseUdpReply(rawJson: String, senderIp: String?): DiscoveredLanHub? {
        val trimmed = rawJson.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
            return null
        }
        val strings = HashMap<String, String>()
        for (match in STRING_FIELD_REGEX.findAll(trimmed)) {
            strings[match.groupValues[1]] = unescapeJsonString(match.groupValues[2])
        }
        val ints = HashMap<String, Int>()
        for (match in INT_FIELD_REGEX.findAll(trimmed)) {
            match.groupValues[2].toIntOrNull()?.let { ints[match.groupValues[1]] = it }
        }
        if (strings["app"] != "valo-univr") {
            return null
        }
        val port = ints["port"] ?: -1
        if (port !in 1..65535) {
            return null
        }
        val reportedHost = (strings["host"] ?: "").trim()
        val chosenHost = when {
            !isLoopbackOrInvalidHost(reportedHost) -> reportedHost
            !isLoopbackOrInvalidHost(senderIp) -> senderIp!!.trim().substringBefore('%')
            else -> return null
        }
        val name = (strings["name"] ?: "").trim().ifEmpty { chosenHost }
        return DiscoveredLanHub(host = chosenHost, port = port, name = name)
    }
}

object LanHttpClient {

    private val IPV4_REGEX = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

    fun isTailscaleHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val cleaned = host.trim().trimEnd('.').lowercase(Locale.ROOT)
        if (cleaned.endsWith(".ts.net")) return true
        val match = IPV4_REGEX.matchEntire(cleaned) ?: return false
        val a = match.groupValues[1].toIntOrNull() ?: return false
        val b = match.groupValues[2].toIntOrNull() ?: return false
        val c = match.groupValues[3].toIntOrNull() ?: return false
        val d = match.groupValues[4].toIntOrNull() ?: return false
        if (a !in 0..255 || b !in 0..255 || c !in 0..255 || d !in 0..255) return false
        return a == 100 && b in 64..127
    }

    fun isPrivateLanHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val cleaned = host.trim().trimEnd('.').lowercase(Locale.ROOT)
        if (isTailscaleHost(cleaned)) return false
        if (cleaned.endsWith(".local")) return true
        val match = IPV4_REGEX.matchEntire(cleaned) ?: return false
        val a = match.groupValues[1].toIntOrNull() ?: return false
        val b = match.groupValues[2].toIntOrNull() ?: return false
        val c = match.groupValues[3].toIntOrNull() ?: return false
        val d = match.groupValues[4].toIntOrNull() ?: return false
        if (a !in 0..255 || b !in 0..255 || c !in 0..255 || d !in 0..255) return false
        if (a == 10) return true
        if (a == 192 && b == 168) return true
        if (a == 172 && b in 16..31) return true
        if (a == 169 && b == 254) return true
        return false
    }

    @Suppress("DEPRECATION")
    fun findActiveWifiNetwork(context: Context): Network? {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE)
            as? ConnectivityManager ?: return null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return null
        }
        var fallbackWifi: Network? = null
        val networks = try {
            cm.allNetworks
        } catch (_: SecurityException) {
            return null
        } catch (_: RuntimeException) {
            return null
        }
        for (network in networks) {
            val caps = try {
                cm.getNetworkCapabilities(network)
            } catch (_: SecurityException) {
                null
            } catch (_: RuntimeException) {
                null
            } ?: continue
            if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) continue
            if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) {
                return network
            }
            if (fallbackWifi == null) {
                fallbackWifi = network
            }
        }
        return fallbackWifi
    }

    fun isWifiConnected(context: Context): Boolean {
        return findActiveWifiNetwork(context) != null
    }

    fun buildClientForUrl(
        context: Context,
        url: String,
        connectTimeoutMs: Long = 8000L,
        readTimeoutMs: Long = 15000L,
        writeTimeoutMs: Long = 15000L,
    ): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(connectTimeoutMs.coerceAtLeast(1000L), TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs.coerceAtLeast(1000L), TimeUnit.MILLISECONDS)
            .writeTimeout(writeTimeoutMs.coerceAtLeast(1000L), TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(true)

        val host = url.toHttpUrlOrNull()?.host
        if (isPrivateLanHost(host)) {
            val wifiNetwork = findActiveWifiNetwork(context)
            if (wifiNetwork != null) {
                builder.socketFactory(wifiNetwork.socketFactory)
            }
        }
        return builder.build()
    }

    fun execute(
        client: OkHttpClient,
        url: String,
        method: String,
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
    ): LanHttpResponse {
        val parsed = url.toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Invalid URL: expected http or https URL")
        if (parsed.scheme != "http" && parsed.scheme != "https") {
            throw IllegalArgumentException("Invalid URL scheme: expected http or https")
        }

        val upperMethod = method.trim().uppercase(Locale.ROOT).ifEmpty { "GET" }
        val builder = Request.Builder().url(parsed)
        var contentTypeHeader: String? = null
        for ((key, value) in headers) {
            if (key.equals("Content-Type", ignoreCase = true)) {
                contentTypeHeader = value
            }
            builder.header(key, value)
        }

        when (upperMethod) {
            "GET", "HEAD" -> builder.method(upperMethod, null)
            "DELETE" -> {
                val reqBody = body?.toRequestBody(
                    (contentTypeHeader ?: "application/json; charset=utf-8").toMediaTypeOrNull(),
                )
                builder.method("DELETE", reqBody)
            }
            "POST", "PUT", "PATCH" -> {
                val mediaType = (contentTypeHeader ?: "application/json; charset=utf-8").toMediaTypeOrNull()
                builder.method(upperMethod, (body ?: "").toRequestBody(mediaType))
            }
            else -> throw IllegalArgumentException("Unsupported HTTP method: $upperMethod")
        }

        client.newCall(builder.build()).execute().use { response ->
            val responseBody = response.body?.string() ?: ""
            return LanHttpResponse(
                status = response.code,
                statusText = response.message,
                body = responseBody,
            )
        }
    }

    fun formatNetworkError(
        url: String,
        error: Throwable,
        wifiConnected: Boolean = true,
    ): String {
        val parsed = url.toHttpUrlOrNull()
        val host = parsed?.host ?: url
        val port = parsed?.port ?: 8742
        val isDefaultPort =
            (parsed?.scheme == "https" && port == 443) ||
            (parsed?.scheme == "http" && port == 80)
        val origin = when {
            parsed == null -> url
            isDefaultPort -> "${parsed.scheme}://$host"
            else -> "${parsed.scheme}://$host:$port"
        }

        val remoteTailscale = isTailscaleHost(host) || parsed?.scheme == "https"
        if (remoteTailscale) {
            return when (error) {
                is SocketTimeoutException ->
                    "Timed out connecting to $origin. Verify Tailscale is connected on your phone and Raspberry Pi 5, and confirm the server is running."

                is ConnectException ->
                    "Connection refused at $origin. Verify the Valo Univr service and tailscale serve are running on your Raspberry Pi 5."

                is NoRouteToHostException, is UnknownHostException ->
                    "Cannot reach $host. Check that Tailscale is connected on this device and verify the Server URL."

                else -> {
                    val detail = error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
                    "Cannot reach $origin ($detail). Check that Tailscale is connected and the Valo Univr server is running."
                }
            }
        }

        if (!wifiConnected && isPrivateLanHost(host)) {
            return "Phone is not connected to Wi-Fi. Connect to the same Wi-Fi network as your PC to reach $origin."
        }

        return when (error) {
            is SocketTimeoutException ->
                "Timed out connecting to $origin. Check that your PC firewall allows TCP port $port and both devices are on the same Wi-Fi."

            is ConnectException ->
                "Connection refused at $host:$port. Start Valo Univr on your PC and check that the port matches Settings."

            is NoRouteToHostException, is UnknownHostException ->
                "Cannot reach $host. Check that your phone and PC are on the same Wi-Fi network and verify the Host IP."

            else -> {
                val detail = error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
                "Cannot reach $origin ($detail). Check Wi-Fi, PC Hub status, and firewall port $port."
            }
        }
    }

    fun discoverViaUdpBroadcast(
        context: Context,
        timeoutMs: Long = 2000L,
    ): List<DiscoveredLanHub> {
        val results = LinkedHashMap<String, DiscoveredLanHub>()
        val probeBytes = LanDiscoveryParser.DISCOVERY_MAGIC.toByteArray(Charsets.UTF_8)
        val targets = collectBroadcastTargets()
        val deadline = System.currentTimeMillis() + timeoutMs.coerceIn(500L, 4000L)

        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 350
            }
            val wifiNetwork = findActiveWifiNetwork(context)
            if (wifiNetwork != null) {
                try {
                    wifiNetwork.bindSocket(socket)
                } catch (_: IOException) {
                    // Continue with default route if explicit socket binding is rejected.
                }
            }

            fun sendProbes() {
                for (target in targets) {
                    try {
                        val packet = DatagramPacket(
                            probeBytes,
                            probeBytes.size,
                            target,
                            LanDiscoveryParser.DISCOVERY_UDP_PORT,
                        )
                        socket.send(packet)
                    } catch (_: IOException) {
                        // Best-effort per broadcast target.
                    }
                }
            }

            sendProbes()
            var resent = false
            val firstSendTime = System.currentTimeMillis()
            val recvBuf = ByteArray(2048)

            while (System.currentTimeMillis() < deadline) {
                if (!resent && System.currentTimeMillis() - firstSendTime >= 600L) {
                    sendProbes()
                    resent = true
                }
                val packet = DatagramPacket(recvBuf, recvBuf.size)
                try {
                    socket.receive(packet)
                    val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                    val senderIp = packet.address?.hostAddress
                    val hub = LanDiscoveryParser.parseUdpReply(text, senderIp)
                    if (hub != null) {
                        results["${hub.host}:${hub.port}"] = hub
                    }
                } catch (_: SocketTimeoutException) {
                    // Continue polling until deadline.
                } catch (_: IOException) {
                    break
                }
            }
        } catch (_: Exception) {
            // Return any hubs already discovered.
        } finally {
            try {
                socket?.close()
            } catch (_: RuntimeException) {
            }
        }

        return results.values.toList()
    }

    private fun collectBroadcastTargets(): List<InetAddress> {
        val seen = LinkedHashSet<String>()
        val addresses = mutableListOf<InetAddress>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces != null && interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (!iface.isUp || iface.isLoopback) continue
                for (ifaceAddr in iface.interfaceAddresses) {
                    val addr = ifaceAddr.address
                    if (addr !is Inet4Address || addr.isLoopbackAddress) continue
                    val bcast = ifaceAddr.broadcast ?: continue
                    val ip = bcast.hostAddress ?: continue
                    if (seen.add(ip)) {
                        addresses.add(bcast)
                    }
                }
            }
        } catch (_: Exception) {
            // Fall back to global broadcast below.
        }
        try {
            val global = InetAddress.getByName("255.255.255.255")
            if (seen.add("255.255.255.255")) {
                addresses.add(global)
            }
        } catch (_: Exception) {
        }
        return addresses
    }
}
