package com.aruvi.tir.data.repository

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.aruvi.tir.data.api.TelePlayApi
import com.aruvi.tir.data.model.*
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicReference
import javax.inject.Inject
import javax.inject.Singleton

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "auth_prefs")

/**
 * Repository for authentication operations.
 */
@Singleton
class AuthRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: TelePlayApi,
    private val responseStore: ResponseStore
) {
    private object PreferencesKeys {
        val ACCESS_TOKEN = stringPreferencesKey("access_token")
        val REFRESH_TOKEN = stringPreferencesKey("refresh_token")
        val USER_ID = stringPreferencesKey("user_id")
        val USER_NAME = stringPreferencesKey("user_name")
    }

    // In-memory mirror of the access token. The OkHttp AuthInterceptor runs on
    // every request — including every thumbnail — and used to `runBlocking` a
    // DataStore read each time. One disk-backed read on startup, then plain
    // memory reads, removes that latency and the thread blocking.
    private val accessTokenCache = AtomicReference<String?>(null)

    @Volatile
    private var tokenPrimed = false

    init {
        // Prime the cache off the main thread so the first request usually
        // never has to block on disk.
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            runCatching { getAccessToken() }
        }
    }

    /** True once the token cache has been read at least once. */
    fun isTokenPrimed(): Boolean = tokenPrimed

    /** Last known access token, with no IO. */
    fun peekAccessToken(): String? = accessTokenCache.get()

    /**
     * Get access token from storage.
     */
    suspend fun getAccessToken(): String? {
        val before = accessTokenCache.get()
        val token = context.dataStore.data.first()[PreferencesKeys.ACCESS_TOKEN]
        // Publish only if nobody updated the cache while the read was in
        // flight: a refresh (saveTokens) or logout (clearAuth) racing this
        // read must not be overwritten by the older snapshot read here.
        if (accessTokenCache.get() == before) {
            accessTokenCache.set(token)
        }
        tokenPrimed = true
        return accessTokenCache.get()
    }

    /**
     * Get refresh token from storage.
     */
    suspend fun getRefreshToken(): String? {
        return context.dataStore.data.first()[PreferencesKeys.REFRESH_TOKEN]
    }

    /**
     * Save tokens to secure storage.
     */
    suspend fun saveTokens(accessToken: String, refreshToken: String) {
        accessTokenCache.set(accessToken)
        tokenPrimed = true
        context.dataStore.edit { prefs ->
            prefs[PreferencesKeys.ACCESS_TOKEN] = accessToken
            prefs[PreferencesKeys.REFRESH_TOKEN] = refreshToken
        }
    }

    /**
     * Save user info.
     */
    suspend fun saveUser(user: User) {
        context.dataStore.edit { prefs ->
            prefs[PreferencesKeys.USER_ID] = user.id.toString()
            prefs[PreferencesKeys.USER_NAME] = user.displayName
        }
    }

    /**
     * Clear all auth data (logout).
     */
    suspend fun clearAuth() {
        accessTokenCache.set(null)
        tokenPrimed = true
        responseStore.clear()
        context.dataStore.edit { prefs ->
            prefs.remove(PreferencesKeys.ACCESS_TOKEN)
            prefs.remove(PreferencesKeys.REFRESH_TOKEN)
            prefs.remove(PreferencesKeys.USER_ID)
            prefs.remove(PreferencesKeys.USER_NAME)
        }
    }

    /**
     * Check if user is logged in.
     */
    val isLoggedIn: Flow<Boolean> = context.dataStore.data.map { prefs ->
        !prefs[PreferencesKeys.ACCESS_TOKEN].isNullOrBlank() &&
            !prefs[PreferencesKeys.REFRESH_TOKEN].isNullOrBlank()
    }

    /**
     * Get current user display name.
     */
    val userName: Flow<String?> = context.dataStore.data.map { prefs ->
        prefs[PreferencesKeys.USER_NAME]
    }

    // Serializes concurrent 401-triggered refreshes so a rotated (single-use)
    // refresh token is never used by two callers at once (one would 4xx and
    // spuriously clear the freshly-issued tokens).
    private val refreshMutex = Mutex()

    /**
     * Refresh the access token using stored refresh token.
     *
     * [staleToken] is the token that just got a 401. Refresh tokens rotate, so
     * when many requests fail at once (thumbnails!) only the first should
     * spend a refresh round-trip; the rest reuse the token it produced instead
     * of burning the freshly rotated refresh token again.
     *
     * Returns the new/current access token or null if refresh failed.
     */
    suspend fun refreshAccessToken(staleToken: String? = null): String? {
        return refreshMutex.withLock {
            val current = accessTokenCache.get()
            if (staleToken != null && current != null && current != staleToken) {
                return@withLock current
            }
            val refreshToken = getRefreshToken() ?: return@withLock null

            try {
                val response = api.refreshToken(RefreshRequest(refreshToken))
                if (response.isSuccessful) {
                    val body = response.body()
                    if (body != null) {
                        saveTokens(body.accessToken, body.refreshToken)
                        body.accessToken
                    } else {
                        clearAuth()
                        null
                    }
                } else if (response.code() == 401 || response.code() == 403) {
                    // Refresh rejected (invalid/expired session) - clear auth
                    clearAuth()
                    null
                } else {
                    // Transient server failure (429/5xx): keep the stored
                    // tokens so a later refresh can retry instead of forcing
                    // a full re-login on a server hiccup.
                    null
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // Transient network failure - keep tokens so a later refresh can retry
                null
            }
        }
    }

    /**
     * Generate a login code for TV auth.
     */
    suspend fun generateLoginCode(): Result<LoginCodeResponse> {
        return try {
            val response = api.generateLoginCode()
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                val errorMsg = response.errorBody()?.string() ?: "Unknown error"
                Result.failure(Exception("HTTP ${response.code()}: $errorMsg"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Verify login code and get tokens.
     */
    suspend fun verifyLoginCode(code: String): Result<AuthResponse> {
        return try {
            // Long-poll 8s server-side: the 202 only comes back after the
            // wait window, so the poll loop needs far fewer round-trips and
            // login completes within ~300ms of the bot claim.
            val response = api.verifyCode(VerifyCodeRequest(code, wait = 8))
            when (response.code()) {
                200 -> {
                    val auth = response.body()
                    if (auth != null) {
                        saveTokens(auth.accessToken, auth.refreshToken)
                        saveUser(auth.user)
                        Result.success(auth)
                    } else {
                        Result.failure(Exception("Empty response from server"))
                    }
                }
                202 -> Result.failure(Exception("Code not yet confirmed"))
                410 -> Result.failure(Exception("Code no longer valid. Please generate a new one."))
                404 -> Result.failure(Exception("Code invalid or expired. Please generate a new one."))
                429 -> Result.failure(Exception("Too many requests. Please wait a moment."))
                else -> Result.failure(Exception("Verification failed"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Logout user.
     */
    suspend fun logout() {
        try {
            api.logout()
        } catch (e: Exception) {
            // Ignore logout API errors
        }
        clearAuth()
    }

    /**
     * Get bot info for the login screen.
     */
    suspend fun getBotInfo(): Result<BotInfo> {
        return try {
            val response = api.getBotInfo()
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to fetch bot info"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
