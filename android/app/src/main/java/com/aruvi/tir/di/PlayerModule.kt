package com.aruvi.tir.di

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DefaultLoadControl
import com.aruvi.tir.data.api.AuthInterceptor
import com.aruvi.tir.data.api.DynamicBaseUrlInterceptor
import io.github.anilbeesetti.nextlib.media3ext.ffdecoder.NextRenderersFactory
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import javax.inject.Singleton

/**
 * Hilt module for media player dependencies.
 */
@Module
@InstallIn(SingletonComponent::class)
object PlayerModule {

    /**
     * Provide RenderersFactory for ExoPlayer.
     * 
     * EXTENSION_RENDERER_MODE_ON means:
     * - Extension decoders will be used if available
     * - Standard ExoPlayer supports HEVC, VP9, Opus, AAC, MP3, and most common formats
     */
    @OptIn(UnstableApi::class)
    @Provides
    @Singleton
    fun provideRenderersFactory(
        @ApplicationContext context: Context
    ): DefaultRenderersFactory {
        return NextRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
    }

    /**
     * Provide HTTP data source factory using OkHttp with AuthInterceptor.
     * Uses its own OkHttpClient (no body-level logging — that would OOM on large streams).
     */
    @OptIn(UnstableApi::class)
    @Provides
    @Singleton
    fun provideDataSourceFactory(
        @ApplicationContext context: Context,
        authInterceptor: AuthInterceptor,
        dynamicBaseUrlInterceptor: DynamicBaseUrlInterceptor
    ): DefaultDataSource.Factory {
        val streamingClient = OkHttpClient.Builder()
            // URL rewrite must run before auth so playback hits the CURRENT
            // server (same order as NetworkModule); otherwise a server switch
            // leaves ExoPlayer on the stale host with a leaked auth header.
            .addInterceptor(dynamicBaseUrlInterceptor)
            .addInterceptor(authInterceptor)
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
        val httpFactory = OkHttpDataSource.Factory(streamingClient)
        return DefaultDataSource.Factory(context, httpFactory)
    }

    /**
     * Provide ExoPlayer instance.
     */
    @OptIn(UnstableApi::class)
    @Provides
    @Singleton
    fun provideExoPlayer(
        @ApplicationContext context: Context,
        renderersFactory: DefaultRenderersFactory
    ): ExoPlayer {
        // Keep a deep forward buffer for smooth streaming, but require far less
        // before starting playback. The old 10s startup threshold made every
        // movie sit on a spinner even when the first seconds were already
        // available.
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                32_000, // min buffer
                64_000, // max buffer
                1_500,  // buffer for playback (time-to-first-frame)
                3_000   // buffer for rebuffering
            )
            .build()

        return ExoPlayer.Builder(context, renderersFactory)
            .setLoadControl(loadControl)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            // Keyframe seeks: exact seeks force decoders (esp. software HEVC
            // on low-end phones) to decode-and-discard from the previous
            // keyframe, which can lag seconds behind the reported position
            // and look like playback restarted from the intro.
            .setSeekParameters(SeekParameters.CLOSEST_SYNC)
            .setHandleAudioBecomingNoisy(true)
            .build()
    }
}
