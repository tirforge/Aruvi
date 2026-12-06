package com.aruvi.tir.di

import android.content.Context
import androidx.annotation.OptIn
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
        // Buffer tuning: keep a healthy reserve for smooth streaming, but do
        // NOT make the user wait for 10s of video before playback can start.
        // The old 10_000ms bufferForPlayback made every movie sit on the
        // "Preparing video..." overlay long after the backend had responded.
        // 1.5s is enough to guarantee smooth start; ExoPlayer keeps buffering
        // the larger reserve (min/max) in the background.
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                15_000, // min buffer
                50_000, // max buffer
                1_500,  // buffer for playback (start fast)
                3_000   // buffer for rebuffering
            )
            .build()

        return ExoPlayer.Builder(context, renderersFactory)
            .setLoadControl(loadControl)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .setHandleAudioBecomingNoisy(true)
            .build()
    }
}
