package com.aruvi.tir.ui.theme

import androidx.compose.ui.graphics.Color

// Primary colors (legacy compat)
val Purple80 = Color(0xFFD0BCFF)
val PurpleGrey80 = Color(0xFFCCC2DC)
val Pink80 = Color(0xFFEFB8C8)

val Purple40 = Color(0xFF6650a4)
val PurpleGrey40 = Color(0xFF625b71)
val Pink40 = Color(0xFF7D5260)

// ── Modern TV Color System ──────────────────────────────────────────

// Backgrounds
val TVBackground = Color(0xFF0B0E13)
val TVSurface = Color(0xFF12161F)
val TVSurfaceVariant = Color(0xFF1E2230)

// Primary accent — vibrant blue
val TVPrimary = Color(0xFF2979FF)
val TVPrimaryVariant = Color(0xFF1565C0)
val TVPrimaryLight = Color(0xFF82B1FF)

// Secondary accent — cyan
val TVSecondary = Color(0xFF00E5FF)
val TVSecondaryVariant = Color(0xFF00B8D4)

// Cards
val TVCardBackground = Color(0xFF171C26)
val TVCardFocused = Color(0xFF252D3D)
val TVCardSelected = Color(0xFF323842)

// Text
val TVTextPrimary = Color(0xFFF0F0F0)
val TVTextSecondary = Color(0xFFA8B2C1)
val TVTextDisabled = Color(0xFF555B66)

// Progress
val TVProgressBar = Color(0xFF2979FF)
val TVProgressBackground = Color(0xFF1E2532)

// Overlays
val TVOverlayDark = Color(0xCC000000)
val TVOverlayLight = Color(0x22FFFFFF)

// Status
val TVError = Color(0xFFFF5252)
val TVSuccess = Color(0xFF69F0AE)
val TVWarning = Color(0xFFFFD740)

// Gradients
val TVGradientStart = Color(0xFF2979FF)
val TVGradientEnd = Color(0xFF00E5FF)

// Focus glow
val TVAccentGlow = Color(0x442979FF)
val TVFocusRing = Color(0xFF82B1FF)

// Download states
val TVDownloadProgress = Color(0xFF00E5FF)
val TVDownloadComplete = Color(0xFF69F0AE)

// ── Material 3 surface / outline roles (TV) ─────────────────────────
// Material3 darkColorScheme() leaves these at its own baseline purple-grey values when
// they are not provided, which is why stray components looked purple next to the blue UI.
val TVSurfaceDim = Color(0xFF0A0C10)
val TVSurfaceBright = Color(0xFF2A2F3A)
val TVSurfaceContainerLowest = Color(0xFF090B0F)
val TVSurfaceContainerLow = Color(0xFF11141A)
val TVSurfaceContainer = TVSurface
val TVSurfaceContainerHigh = Color(0xFF1B1F28)
val TVSurfaceContainerHighest = Color(0xFF222732)
val TVOutline = Color(0xFF3A4150)
val TVOutlineVariant = Color(0xFF262C37)
val TVScrim = Color(0xFF000000)
val TVInverseSurface = Color(0xFFE6E8EE)
val TVInverseOnSurface = Color(0xFF151820)
val TVErrorContainer = Color(0xFF5C1A1A)
val TVOnErrorContainer = Color(0xFFFFDAD6)

// ── Mobile Modern Color System ──────────────────────────────────────

// Backgrounds (Darker, deeper)
val MobileBackground = Color(0xFF050505)
val MobileSurface = Color(0xFF101010)
val MobileSurfaceTransparent = Color(0xCC101010)
val MobileSurfaceVariant = Color(0xFF1A1A2E) // Card/placeholder variant

// Accents (Neon/Vibrant)
val MobilePrimary = Color(0xFF6C63FF) // Modern Purple-Blue
val MobileSecondary = Color(0xFF00BFA5) // Teal accent
val MobileAccent = Color(0xFFFF6584) // Pink/Salmon for highlights

// Gradients
val MobileGradientStart = Color(0xFF6C63FF)
val MobileGradientEnd = Color(0xFF3F3D56)
val MobileHeaderGradientStart = Color(0xFF2E3440)
val MobileHeaderGradientEnd = Color(0xFF050505)

// Text
val MobileTextPrimary = Color(0xFFFFFFFF)
val MobileTextSecondary = Color(0xFFB3B3B3)

// Glassmorphism
val GlassCorrectionColor = Color(0xFF1E1E1E) // Fallback or tint
