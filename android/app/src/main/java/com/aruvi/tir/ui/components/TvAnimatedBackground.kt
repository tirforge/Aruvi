package com.aruvi.tir.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import com.aruvi.tir.ui.animation.rememberSystemMotionEnabled
import com.aruvi.tir.ui.theme.TVBackground
import com.aruvi.tir.ui.theme.TVPrimary
import com.aruvi.tir.ui.theme.TVSecondary
import com.aruvi.tir.ui.theme.TVSurface
import kotlinx.coroutines.isActive
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/**
 * "Gif-like" animated background for TV screens: brand-blue radial glows
 * drifting slowly across a dark gradient. Runs entirely in the draw phase
 * ([Modifier.drawBehind]) so screen content never recomposes.
 *
 * The glows are intentionally throttled to [TARGET_FPS] instead of the
 * display's refresh rate. This pattern used to drive two full-screen
 * radial-gradient fills every 60 fps frame, which stutters on low-end TV
 * SoCs while cards are being scrolled. The motion is a slow drift, so 30 fps
 * is visually identical while halving the GPU/CPU cost.
 */
@Composable
fun TvAnimatedBackground(modifier: Modifier = Modifier) {
    // When the user disabled animations we render a static gradient (same look,
    // zero motion) and never start the loop.
    val motionEnabled = rememberSystemMotionEnabled()
    val angle = remember { mutableFloatStateOf(0f) }
    val angle2 = remember { mutableFloatStateOf(120f) }

    if (motionEnabled) {
        LaunchedEffect(Unit) {
            val startNanos = withFrameNanos { it }
            var lastUpdateNanos = -FRAME_INTERVAL_NANOS
            while (isActive) {
                withFrameNanos { now ->
                    val elapsed = now - startNanos
                    // Skip frames until the throttle interval has elapsed.
                    if (elapsed - lastUpdateNanos >= FRAME_INTERVAL_NANOS) {
                        lastUpdateNanos = elapsed
                        val seconds = elapsed / 1_000_000_000f
                        angle.floatValue = (seconds * 360f / 24f) % 360f
                        angle2.floatValue = (120f + seconds * 360f / 19f) % 360f
                    }
                }
            }
        }
    }

    Box(
        modifier = modifier.drawBehind {
            val w = size.width
            val h = size.height
            val diagonal = max(w, h)

            drawRect(
                brush = Brush.verticalGradient(
                    colors = listOf(TVBackground, TVSurface, TVBackground)
                )
            )

            // Read the animated values in the draw phase: snapshot reads here
            // invalidate only the draw, never recomposition.
            val rad1 = angle.floatValue * PI.toFloat() / 180f
            val rad2 = angle2.floatValue * PI.toFloat() / 180f
            val center1 = Offset(
                w * (0.5f + 0.6f * cos(rad1)),
                h * (0.5f + 0.6f * sin(rad1))
            )
            val center2 = Offset(
                w * (0.5f + 0.6f * cos(rad2)),
                h * (0.5f + 0.6f * sin(rad2))
            )

            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(TVPrimary.copy(alpha = 0.10f), Color.Transparent),
                    center = center1,
                    radius = diagonal * 0.9f
                ),
                radius = diagonal * 0.9f,
                center = center1
            )
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(TVSecondary.copy(alpha = 0.07f), Color.Transparent),
                    center = center2,
                    radius = diagonal * 0.7f
                ),
                radius = diagonal * 0.7f,
                center = center2
            )
        }
    )
}

private const val TARGET_FPS = 30
private const val FRAME_INTERVAL_NANOS = 1_000_000_000L / TARGET_FPS
