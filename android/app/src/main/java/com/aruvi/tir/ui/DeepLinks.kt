package com.aruvi.tir.ui

import android.content.Intent

/**
 * `aruvi://watch/<hash>?server=<origin>` deep links produced by the public
 * watch page. They carry the share hash and the owner's server origin, so the
 * app can open the same public stream that the web page plays.
 *
 * Only the public stream URL is derived here — no token, no account.
 */
object DeepLinks {
    private val HASH = Regex("^[A-Za-z0-9_-]{8,64}$")

    fun streamUrl(intent: Intent?): String? {
        val uri = intent?.data ?: return null
        if (!uri.scheme.equals("aruvi", ignoreCase = true)) return null
        if (!uri.host.equals("watch", ignoreCase = true)) return null

        val hash = uri.pathSegments?.firstOrNull()
            ?.takeIf { HASH.matches(it) }
            ?: return null

        val server = uri.getQueryParameter("server")
            ?.trim()
            ?.trimEnd('/')
            ?: return null
        // Plain HTTP only for loopback/LAN dev servers — a crafted link
        // must not downgrade the stream (or the player requests that
        // follow it) to a MITM-able cleartext origin.
        val serverUri = runCatching { android.net.Uri.parse(server) }.getOrNull() ?: return null
        val host = serverUri.host ?: return null
        val isLocal = host == "localhost" ||
            host == "127.0.0.1" ||
            host == "::1" ||
            host.startsWith("10.") ||
            host.startsWith("192.168.") ||
            host.startsWith("172.16.") || host.startsWith("172.17.") ||
            host.startsWith("172.18.") || host.startsWith("172.19.") ||
            host.startsWith("172.2") || host.startsWith("172.30.") ||
            host.startsWith("172.31.")
        if (serverUri.scheme == "https") {
            // ok
        } else if (serverUri.scheme == "http" && isLocal) {
            // ok (dev/LAN)
        } else {
            return null
        }

        return "$server/api/stream/s/$hash"
    }
}
