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

// Backgrounds — deep navy (v4 demo tokens)
val TVBackground = Color(0xFF0A0F1C)
val TVSurface = Color(0xFF101828)
val TVSurfaceVariant = Color(0xFF1D2B45)

// Primary accent — azure
val TVPrimary = Color(0xFF3D8BFF)
val TVPrimaryVariant = Color(0xFF1D4ED8)
val TVPrimaryLight = Color(0xFF8FBBFF)

// Secondary accent — cyan
val TVSecondary = Color(0xFF22D3EE)
val TVSecondaryVariant = Color(0xFF0891B2)

// Cards
val TVCardBackground = Color(0xFF17233A)
val TVCardFocused = Color(0xFF22304F)
val TVCardSelected = Color(0xFF2A3C5F)

// Text
val TVTextPrimary = Color(0xFFEDF2FA)
val TVTextSecondary = Color(0xFF9FB0C9)
val TVTextDisabled = Color(0xFF5B6B84)

// Progress
val TVProgressBar = Color(0xFF3D8BFF)
val TVProgressBackground = Color(0xFF22304F)

// Overlays
val TVOverlayDark = Color(0xCC000000)
val TVOverlayLight = Color(0x22FFFFFF)

// Status
val TVError = Color(0xFFFF5252)
val TVSuccess = Color(0xFF69F0AE)
val TVWarning = Color(0xFFFFD740)

// Gradients
val TVGradientStart = Color(0xFF3D8BFF)
val TVGradientEnd = Color(0xFF22D3EE)

// Focus glow
val TVAccentGlow = Color(0x443D8BFF)
val TVFocusRing = Color(0xFF8FBBFF)

// Download states
val TVDownloadProgress = Color(0xFF22D3EE)
val TVDownloadComplete = Color(0xFF69F0AE)

// ── Material 3 surface / outline roles (TV) ─────────────────────────
// Material3 darkColorScheme() leaves these at its own baseline purple-grey values when
// they are not provided, which is why stray components looked purple next to the blue UI.
val TVSurfaceDim = Color(0xFF080C15)
val TVSurfaceBright = Color(0xFF2A3C5F)
val TVSurfaceContainerLowest = Color(0xFF070B14)
val TVSurfaceContainerLow = Color(0xFF0D1524)
val TVSurfaceContainer = TVSurface
val TVSurfaceContainerHigh = Color(0xFF1D2B45)
val TVSurfaceContainerHighest = Color(0xFF22304F)
val TVOutline = Color(0xFF3D4E6E)
val TVOutlineVariant = Color(0xFF2A3C5F)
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
