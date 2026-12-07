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
        if (!server.startsWith("https://") && !server.startsWith("http://")) return null

        return "$server/api/stream/s/$hash"
    }
}
