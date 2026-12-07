package com.aruvi.tir.data.repository

import android.content.Context
import com.google.gson.Gson
import dagger.hilt.android.qualifiers.ApplicationContext
import java.lang.reflect.Type
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Tiny synchronous JSON cache for API payloads.
 *
 * The app used to show a full-screen spinner on every cold start and every
 * folder visit until the network answered (a Cloudflare round-trip is
 * ~250-400 ms from India, and slow TV boxes kill the process often). Caching
 * the last successful payload lets the UI paint instantly and refresh silently
 * in the background.
 *
 * SharedPreferences is used instead of DataStore because these reads happen on
 * the main thread during first composition and must never suspend. Writes use
 * `apply()` so they never block either. Entries are cleared on logout.
 */
@Singleton
class ResponseStore @Inject constructor(
    @ApplicationContext context: Context,
    private val gson: Gson
) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun <T> read(key: String, type: Type): T? {
        val raw = prefs.getString(key, null) ?: return null
        return runCatching { gson.fromJson<T>(raw, type) }.getOrNull()
    }

    fun write(key: String, value: Any) {
        runCatching { prefs.edit().putString(key, gson.toJson(value)).apply() }
    }

    fun remove(key: String) {
        runCatching { prefs.edit().remove(key).apply() }
    }

    fun clear() {
        runCatching { prefs.edit().clear().apply() }
    }

    private companion object {
        const val PREFS_NAME = "payload_cache"
    }
}
