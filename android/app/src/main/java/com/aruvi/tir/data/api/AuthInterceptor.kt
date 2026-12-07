package com.aruvi.tir.data.api

import com.aruvi.tir.data.repository.AuthRepository
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.Response
import javax.inject.Inject
import javax.inject.Singleton

/**
 * OkHttp Interceptor that adds JWT authentication header to requests.
 */
@Singleton
class AuthInterceptor @Inject constructor(
    private val authRepository: dagger.Lazy<AuthRepository>
) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val originalRequest = chain.request()

        // Skip auth for login endpoints
        val path = originalRequest.url.encodedPath
        if (path.contains("/auth/generate-code") ||
            path.contains("/auth/verify-code") ||
            path.contains("/auth/refresh")) {
            return chain.proceed(originalRequest)
        }

        // Read the token from memory. Only the very first request after process
        // start can fall back to the (blocking) DataStore read; after that this
        // is a plain field access — thumbnails used to pay a disk read each.
        val repo = authRepository.get()
        val accessToken = if (repo.isTokenPrimed()) {
            repo.peekAccessToken()
        } else {
            runBlocking { repo.getAccessToken() }
        }

        if (accessToken.isNullOrBlank()) {
            return chain.proceed(originalRequest)
        }

        // Add Authorization header
        val authenticatedRequest = originalRequest.newBuilder()
            .header("Authorization", "Bearer $accessToken")
            .build()

        var response = chain.proceed(authenticatedRequest)

        // If 401, try to refresh token
        if (response.code == 401) {
            val newToken = runBlocking { repo.refreshAccessToken(staleToken = accessToken) }

            if (newToken != null) {
                // Retry with new token (close the failed 401 first to free it).
                response.close()
                val retryRequest = originalRequest.newBuilder()
                    .header("Authorization", "Bearer $newToken")
                    .build()
                response = chain.proceed(retryRequest)
            }
            // Else: refresh failed — return the ORIGINAL 401 untouched.
            // Re-proceeding unauthenticated would just burn a second 401
            // round-trip; returning the closed response would throw
            // "IllegalStateException: closed".
        }

        return response
    }
}
