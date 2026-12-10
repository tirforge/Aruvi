package com.aruvi.tir.ui.animation

import android.content.Context
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.withContext

/**
 * A [MotionDurationScale] that always reports a scale factor of 1f.
 *
 * Compose multiplies every animation duration by the platform
 * `Settings.Global.ANIMATOR_DURATION_SCALE` (exposed as [MotionDurationScale] in the
 * composition's coroutine context). Many Android TV boxes ship with that scale at 0
 * ("Remove animations"), which makes every animation finish on the next frame — the UI
 * then looks like it has no animation at all.
 *
 * Focus feedback on a 10-foot UI is functional, not decorative, so we run it at a fixed
 * 1f scale. This mirrors what AndroidX itself does for [androidx.compose.foundation.basicMarquee]
 * and what Jellyfin Android TV does for its playback/timer animations.
 */
object FixedMotionDurationScale : MotionDurationScale {
    override val scaleFactor: Float get() = 1f
}

/**
 * Drop-in replacement for `animateFloatAsState` that ignores the system animator duration
 * scale, i.e. keeps animating even when the TV has animations disabled.
 *
 * Only use this for animations that carry focus/selection feedback. Everything else should
 * keep respecting the user's reduced-motion setting.
 *
 * Animation curve: a fixed 320ms tween with emphasized-decelerate easing
 * (cubic-bezier(.2,0,0,1)) instead of a spring. On low-end TV GPUs a
 * spring's velocity term integrates per-frame and reads as shake/wobble
 * while the lazy list simultaneously scrolls the focused card into view;
 * a deterministic ease tween ends exactly on target. 320ms (up from the
 * demo's snappy 180-200ms) reads fluid rather than instant on a 10-foot
 * UI: fast attack, long soft settle. The [animationSpec] parameter is
 * retained for call-site compatibility but deliberately not used.
 */
@Composable
fun animateFocusFloatAsState(
    targetValue: Float,
    @Suppress("UNUSED_PARAMETER") animationSpec: AnimationSpec<Float> = spring(
        dampingRatio = Spring.DampingRatioNoBouncy,
        stiffness = Spring.StiffnessMediumLow
    ),
    label: String = "focusFloat"
): State<Float> {
    val animatable = remember { Animatable(targetValue) }
    LaunchedEffect(targetValue, animationSpec) {
        withContext(FixedMotionDurationScale) {
            animatable.animateTo(
                targetValue,
                tween(durationMillis = 320, easing = CubicBezierEasing(0.2f, 0.0f, 0.0f, 1.0f))
            )
        }
    }
    return animatable.asState()
}

/**
 * True when the system animator duration scale is non-zero, i.e. the user has not asked the
 * platform to remove animations.
 *
 * The value is observed live through a [ContentObserver], so toggling "Remove animations" in
 * the TV settings is picked up without restarting the app.
 */
@Composable
fun rememberSystemMotionEnabled(): Boolean {
    val context = LocalContext.current
    var enabled by remember(context) { mutableStateOf(readSystemMotionEnabled(context)) }

    DisposableEffect(context) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                enabled = readSystemMotionEnabled(context)
            }
        }
        runCatching {
            context.contentResolver.registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
                false,
                observer
            )
        }
        onDispose {
            runCatching { context.contentResolver.unregisterContentObserver(observer) }
        }
    }

    return enabled
}

private fun readSystemMotionEnabled(context: Context): Boolean = runCatching {
    Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f
    ) > 0f
}.getOrDefault(true)
