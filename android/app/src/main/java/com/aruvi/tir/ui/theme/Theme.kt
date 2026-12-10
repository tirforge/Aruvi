package com.aruvi.tir.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.shape.RoundedCornerShape

private val DarkColorScheme = darkColorScheme(
    primary = TVPrimary,
    onPrimary = Color.White,
    primaryContainer = TVPrimaryVariant,
    onPrimaryContainer = Color.White,
    inversePrimary = TVPrimaryLight,
    secondary = TVSecondary,
    onSecondary = Color.Black,
    secondaryContainer = TVSecondary.copy(alpha = 0.3f),
    onSecondaryContainer = TVSecondary,
    tertiary = TVSecondaryVariant,
    onTertiary = Color.Black,
    tertiaryContainer = TVSurfaceVariant,
    onTertiaryContainer = TVTextPrimary,
    background = TVBackground,
    onBackground = TVTextPrimary,
    surface = TVSurface,
    onSurface = TVTextPrimary,
    surfaceVariant = TVSurfaceVariant,
    onSurfaceVariant = TVTextSecondary,
    surfaceTint = TVPrimary,
    inverseSurface = TVInverseSurface,
    inverseOnSurface = TVInverseOnSurface,
    error = TVError,
    onError = Color.Black,
    errorContainer = TVErrorContainer,
    onErrorContainer = TVOnErrorContainer,
    outline = TVOutline,
    outlineVariant = TVOutlineVariant,
    scrim = TVScrim,
    surfaceBright = TVSurfaceBright,
    surfaceDim = TVSurfaceDim,
    surfaceContainer = TVSurfaceContainer,
    surfaceContainerHigh = TVSurfaceContainerHigh,
    surfaceContainerHighest = TVSurfaceContainerHighest,
    surfaceContainerLow = TVSurfaceContainerLow,
    surfaceContainerLowest = TVSurfaceContainerLowest,
)

/**
 * tv-material has its own ColorScheme with a different role set (border/borderVariant
 * instead of outline/outlineVariant, no surfaceContainer*). Components from
 * androidx.tv.material3 read this scheme, not the compose.material3 one, so both themes
 * must be provided at the root (Google: issuetracker 316676796).
 */
@OptIn(androidx.tv.material3.ExperimentalTvMaterial3Api::class)
private val TvColorScheme = androidx.tv.material3.darkColorScheme(
    primary = TVPrimary,
    onPrimary = Color.White,
    primaryContainer = TVPrimaryVariant,
    onPrimaryContainer = Color.White,
    inversePrimary = TVPrimaryLight,
    secondary = TVSecondary,
    onSecondary = Color.Black,
    secondaryContainer = TVSecondary.copy(alpha = 0.3f),
    onSecondaryContainer = TVSecondary,
    tertiary = TVSecondaryVariant,
    onTertiary = Color.Black,
    tertiaryContainer = TVSurfaceVariant,
    onTertiaryContainer = TVTextPrimary,
    background = TVBackground,
    onBackground = TVTextPrimary,
    surface = TVSurface,
    onSurface = TVTextPrimary,
    surfaceVariant = TVSurfaceVariant,
    onSurfaceVariant = TVTextSecondary,
    surfaceTint = TVPrimary,
    inverseSurface = TVInverseSurface,
    inverseOnSurface = TVInverseOnSurface,
    error = TVError,
    onError = Color.Black,
    errorContainer = TVErrorContainer,
    onErrorContainer = TVOnErrorContainer,
    border = TVOutline,
    borderVariant = TVOutlineVariant,
    scrim = TVScrim,
)

// TV apps typically use dark theme only

@OptIn(androidx.tv.material3.ExperimentalTvMaterial3Api::class)
@Composable
fun TelePlayTheme(
    @Suppress("UNUSED_PARAMETER") darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    // Always use dark theme for TV
    val colorScheme = DarkColorScheme

    androidx.tv.material3.MaterialTheme(colorScheme = TvColorScheme) {
        MaterialTheme(
            colorScheme = colorScheme,
            shapes = Shapes,
            typography = TvTypography,
            content = content
        )
    }
}

private val MobileColorScheme = darkColorScheme(
    primary = MobilePrimary,
    onPrimary = Color.White,
    primaryContainer = MobilePrimary.copy(alpha = 0.5f),
    secondary = MobileSecondary,
    onSecondary = Color.Black,
    background = MobileBackground,
    onBackground = MobileTextPrimary,
    surface = MobileSurface,
    onSurface = MobileTextPrimary,
    surfaceVariant = MobileSurfaceTransparent,
)

// Material 3 Expressive Shapes
val ExpressiveShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp), 
    extraLarge = RoundedCornerShape(32.dp)
)

@Composable
fun TelePlayMobileTheme(
    content: @Composable () -> Unit
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    
    val colorScheme = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
        androidx.compose.material3.dynamicDarkColorScheme(context)
    } else {
        MobileColorScheme
    }

    if (!view.isInEditMode) {
        androidx.compose.runtime.SideEffect {
            // view.context may be a ContextWrapper (dialogs, previews) — never hard-cast.
            var ctx: android.content.Context? = view.context
            while (ctx is android.content.ContextWrapper && ctx !is android.app.Activity) {
                if (ctx.baseContext === ctx) { ctx = null; break }
                ctx = ctx.baseContext
            }
            val window = (ctx as? android.app.Activity)?.window ?: return@SideEffect
            window.statusBarColor = android.graphics.Color.TRANSPARENT
            window.navigationBarColor = android.graphics.Color.TRANSPARENT
            androidx.core.view.WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = false
            androidx.core.view.WindowCompat.getInsetsController(window, view).isAppearanceLightNavigationBars = false
        }
    }

    MaterialTheme(
        colorScheme = colorScheme,
        shapes = ExpressiveShapes,
        typography = Typography,
        content = content
    )
}

@Composable
fun GlassmorphismSurface(
    modifier: Modifier = Modifier,
    shape: androidx.compose.ui.graphics.Shape = MaterialTheme.shapes.large,
    borderColor: Color? = null,
    content: @Composable () -> Unit
) {
    // Basic Glassmorphism simulation for Android < 12 (Blur is expensive/API dependent)
    androidx.compose.material3.Surface(
        modifier = modifier,
        color = MobileSurface.copy(alpha = 0.75f), // High transparency
        border = androidx.compose.foundation.BorderStroke(1.dp, if (borderColor != null) {
            androidx.compose.ui.graphics.Brush.linearGradient(listOf(borderColor, borderColor))
        } else {
            androidx.compose.ui.graphics.Brush.linearGradient(
                colors = listOf(
                    Color.White.copy(alpha = 0.15f),
                    Color.Transparent
                )
            )
        }),
        shape = shape,
        content = content
    )
}
