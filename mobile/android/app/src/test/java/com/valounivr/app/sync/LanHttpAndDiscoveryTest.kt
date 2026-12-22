package com.valounivr.app.sync

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

class LanHttpAndDiscoveryTest {

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun executesGetAndPostRequestsAndPreservesNon2xxResponses() {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"ok","hub_name":"VALO-PC"}"""),
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .setBody("""{"detail":"Invalid pairing PIN"}"""),
        )

        val client = OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .build()

        val getRes = LanHttpClient.execute(
            client = client,
            url = server.url("/api/health").toString(),
            method = "GET",
            headers = mapOf("X-ValoUnivr-Token" to "secret-tok"),
            body = null,
        )
        assertEquals(200, getRes.status)
        assertTrue(getRes.body.contains("VALO-PC"))
        val recordedGet = server.takeRequest()
        assertEquals("GET", recordedGet.method)
        assertEquals("secret-tok", recordedGet.getHeader("X-ValoUnivr-Token"))

        val postRes = LanHttpClient.execute(
            client = client,
            url = server.url("/api/pair/pin").toString(),
            method = "POST",
            headers = mapOf("Content-Type" to "application/json"),
            body = """{"pin":"000000"}""",
        )
        assertEquals(401, postRes.status)
        assertTrue(postRes.body.contains("Invalid pairing PIN"))
        val recordedPost = server.takeRequest()
        assertEquals("POST", recordedPost.method)
        assertEquals("""{"pin":"000000"}""", recordedPost.body.readUtf8())
    }

    @Test
    fun detectsPrivateLanHostsAndFormatsActionableErrors() {
        assertTrue(LanHttpClient.isPrivateLanHost("192.168.1.147"))
        assertTrue(LanHttpClient.isPrivateLanHost("10.0.0.5"))
        assertTrue(LanHttpClient.isPrivateLanHost("172.16.4.12"))
        assertTrue(LanHttpClient.isPrivateLanHost("valo-desk.local"))
        assertFalse(LanHttpClient.isPrivateLanHost("127.0.0.1"))
        assertFalse(LanHttpClient.isPrivateLanHost("8.8.8.8"))

        val timeoutMsg = LanHttpClient.formatNetworkError(
            url = "http://192.168.1.147:8742/api/health",
            error = SocketTimeoutException("connect timed out"),
        )
        assertTrue(timeoutMsg.contains("Timed out connecting to http://192.168.1.147:8742"))
        assertTrue(timeoutMsg.contains("8742"))

        val refusedMsg = LanHttpClient.formatNetworkError(
            url = "http://192.168.1.147:8742/api/health",
            error = ConnectException("Connection refused"),
        )
        assertTrue(refusedMsg.contains("Connection refused"))
        assertTrue(refusedMsg.contains("192.168.1.147:8742"))
    }

    @Test
    fun parsesUdpDiscoveryReplyAndRejectsLoopbackAddresses() {
        val parsed = LanDiscoveryParser.parseUdpReply(
            rawJson = """{"app":"valo-univr","name":"valo-desk","host":"192.168.1.147","port":8742}""",
            senderIp = "192.168.1.147",
        )
        assertNotNull(parsed)
        assertEquals("192.168.1.147", parsed!!.host)
        assertEquals(8742, parsed.port)
        assertEquals("valo-desk", parsed.name)

        // Falls back to sender IP when payload reports loopback
        val fallback = LanDiscoveryParser.parseUdpReply(
            rawJson = """{"app":"valo-univr","name":"valo-desk","host":"127.0.0.1","port":8742}""",
            senderIp = "192.168.1.147",
        )
        assertNotNull(fallback)
        assertEquals("192.168.1.147", fallback!!.host)

        // Rejects loopback when both payload and sender are loopback
        val rejected = LanDiscoveryParser.parseUdpReply(
            rawJson = """{"app":"valo-univr","name":"valo-desk","host":"127.0.0.1","port":8742}""",
            senderIp = "127.0.0.1",
        )
        assertNull(rejected)

        // Rejects unrelated apps
        val wrongApp = LanDiscoveryParser.parseUdpReply(
            rawJson = """{"app":"other","name":"x","host":"192.168.1.5","port":8080}""",
            senderIp = "192.168.1.5",
        )
        assertNull(wrongApp)
    }

    @Test
    fun detectsTailscaleHostsAndDoesNotBindThemToWifiOrRequireWifiInErrors() {
        assertFalse(LanHttpClient.isPrivateLanHost("100.64.12.5"))
        assertFalse(LanHttpClient.isPrivateLanHost("100.127.255.254"))
        assertFalse(LanHttpClient.isPrivateLanHost("valo-pi.tail123.ts.net"))
        assertTrue(LanHttpClient.isTailscaleHost("100.64.12.5"))
        assertTrue(LanHttpClient.isTailscaleHost("100.100.5.9"))
        assertTrue(LanHttpClient.isTailscaleHost("valo-pi.tail123.ts.net"))
        assertFalse(LanHttpClient.isTailscaleHost("192.168.1.147"))
        assertFalse(LanHttpClient.isTailscaleHost("100.63.0.1"))
        assertFalse(LanHttpClient.isTailscaleHost("100.128.0.1"))

        val tsTimeout = LanHttpClient.formatNetworkError(
            url = "https://valo-pi.tail123.ts.net/api/health",
            error = SocketTimeoutException("timeout"),
            wifiConnected = false,
        )
        assertTrue(tsTimeout.contains("Tailscale", ignoreCase = true))
        assertFalse(tsTimeout.contains("Wi-Fi", ignoreCase = true))
    }
}
