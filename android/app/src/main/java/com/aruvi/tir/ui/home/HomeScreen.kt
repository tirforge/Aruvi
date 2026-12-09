package com.aruvi.tir.ui.home

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.tv.foundation.PivotOffsets
import androidx.tv.foundation.lazy.list.TvLazyColumn
import coil.compose.AsyncImage
import com.aruvi.tir.data.model.FileItem
import com.aruvi.tir.ui.animation.animateFocusFloatAsState
import com.aruvi.tir.ui.animation.rememberSystemMotionEnabled
import com.aruvi.tir.ui.components.*
import com.aruvi.tir.ui.theme.*

/**
 * Modern home screen with enhanced aesthetics for TV.
 *
 * Visual language matches the TelePlay TV UI: a static vertical-gradient
 * backdrop, a branded top bar, section headers with an accent bar, and rows of
 * spring-animated cards. The previous full-screen animated background and
 * hero banner were removed because they competed with card scrolling on
 * low-end TV hardware.
 */
@Composable
fun HomeScreen(
    onFileClick: (Int) -> Unit,
    onFolderClick: (Int) -> Unit,
    onSearchClick: () -> Unit,
    onGrabClick: () -> Unit,
    onSettingsClick: () -> Unit,
    viewModel: HomeViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsState()
    val focusRequester = remember { FocusRequester() }
    val heroFocusRequester = remember { FocusRequester() }
    var heroFocusRequested by remember { mutableStateOf(false) }
    // Immersive hero backdrop: last focused Continue Watching item.
    var heroFile by remember { mutableStateOf<FileItem?>(null) }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner, viewModel) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> viewModel.startAutoRefresh()
                Lifecycle.Event.ON_PAUSE -> viewModel.stopAutoRefresh()
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        // The observer only receives FUTURE events. When this screen is
        // composed while the activity is already RESUMED (e.g. navigating back
        // to Home), ON_RESUME has already fired, so start refreshing now.
        if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            viewModel.startAutoRefresh()
        }
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        TVBackground,
                        TVSurface,
                        TVBackground
                    )
                )
            )
    ) {
        // Static top glow (v4): a faint accent wash under the top bar.
        // Drawn once per frame like the gradient itself — no animation,
        // no recomposition cost while scrolling.
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(340.dp)
                .align(Alignment.TopCenter)
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            TVPrimary.copy(alpha = 0.10f),
                            Color.Transparent
                        )
                    )
                )
        )

        when {
            uiState.isLoading -> {
                ModernLoadingState()
            }

            uiState.error != null -> {
                ModernErrorState(
                    message = uiState.error!!,
                    onRetry = { viewModel.refresh() },
                    onSettings = onSettingsClick
                )
            }

            else -> {
                Column(modifier = Modifier.fillMaxSize()) {
                    // Modern top bar
                    ModernTopBar(
                        onSearchClick = onSearchClick,
                        onGrabClick = onGrabClick,
                        onSettingsClick = onSettingsClick
                    )

                    // Content rows
                    TvLazyColumn(
                        modifier = Modifier
                            .fillMaxSize()
                            .focusRequester(focusRequester),
                        contentPadding = PaddingValues(bottom = 48.dp),
                        // No pivot pull (default 0.25/0.1 scrolled the whole
                        // screen on every focus move = shake): the column
                        // now scrolls only when the focused item would
                        // actually leave the viewport.
                        pivotOffsets = PivotOffsets(0f, 0f),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        // Hero banner (v4): featured continue-watching item.
                        // Lives INSIDE the lazy column so ↓ scrolls it away,
                        // like the original list. Static art + gradients only.
                        if (uiState.continueWatching.isNotEmpty()) {
                            // Stable item key: the Surface persists while
                            // Crossfade inside swaps art/title as focus moves
                            // across the Continue Watching row (immersive).
                            item(key = "hero") {
                                HeroBanner(
                                    file = heroFile ?: uiState.continueWatching.first(),
                                    serverUrl = uiState.serverUrl,
                                    onFileClick = onFileClick,
                                    focusRequester = heroFocusRequester
                                )
                            }
                        }

                        // Continue Watching section
                        if (uiState.continueWatching.isNotEmpty()) {
                            item {
                                ContentSection(
                                    index = "01",
                                    title = "Continue Watching",
                                    subtitle = "${uiState.continueWatching.size} in progress",
                                    icon = Icons.Default.PlayCircle
                                ) {
                                    ContentRow(
                                        title = "",
                                        files = uiState.continueWatching,
                                        serverUrl = uiState.serverUrl,
                                        onFileClick = onFileClick,
                                        useLargeCards = true,
                                        onItemFocused = { heroFile = it }
                                    )
                                }
                            }
                        }

                        // Recently Added section
                        if (uiState.recentFiles.isNotEmpty()) {
                            item {
                                ContentSection(
                                    index = "02",
                                    title = "Recently Added",
                                    subtitle = "Latest uploads",
                                    icon = Icons.Default.Schedule
                                ) {
                                    ContentRow(
                                        title = "",
                                        files = uiState.recentFiles,
                                        serverUrl = uiState.serverUrl,
                                        onFileClick = onFileClick
                                    )
                                }
                            }
                        }

                        // Folders section
                        if (uiState.folders.isNotEmpty()) {
                            item {
                                ContentSection(
                                    index = "03",
                                    title = "Your Library",
                                    subtitle = "${uiState.folders.size} folders",
                                    icon = Icons.Default.Folder
                                ) {
                                    FolderRow(
                                        title = "",
                                        folders = uiState.folders,
                                        onFolderClick = onFolderClick
                                    )
                                }
                            }
                        }

                        // Empty state
                        if (uiState.continueWatching.isEmpty() &&
                            uiState.recentFiles.isEmpty() &&
                            uiState.folders.isEmpty()) {
                            item {
                                ModernEmptyState()
                            }
                        }
                    }
                }
            }
        }
    }

    // Request focus on first load
    LaunchedEffect(uiState.isLoading) {
        if (!uiState.isLoading) {
            kotlinx.coroutines.delay(100)
            try {
                focusRequester.requestFocus()
            } catch (e: IllegalStateException) {
                // Ignore
            }
        }
    }

    // Home opens ON the hero (demo spec): once the featured item exists,
    // focus it directly instead of relying on the lazy-container search
    // (which landed on Search). One-shot: auto-refresh changing the
    // featured item later must not steal focus from where the user is.
    LaunchedEffect(uiState.isLoading, uiState.continueWatching.firstOrNull()?.id) {
        if (!uiState.isLoading && !heroFocusRequested && uiState.continueWatching.isNotEmpty()) {
            heroFocusRequested = true
            kotlinx.coroutines.delay(300)
            try {
                heroFocusRequester.requestFocus()
            } catch (e: IllegalStateException) {
                // Hero scrolled out / not composed yet — container focus stands.
            }
        }
    }
}

/**
 * Modern top bar with gradient and refined styling.
 */
@Composable
private fun ModernTopBar(
    onSearchClick: () -> Unit,
    onGrabClick: () -> Unit,
    onSettingsClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        Color.Black.copy(alpha = 0.8f),
                        Color.Transparent
                    )
                )
            )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 48.dp, vertical = 24.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            // App branding
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Logo: trimmed inner tile (res/drawable/app_logo_trimmed) at
                // 44dp like the demo — fills the box, optically centred,
                // no backing tile behind the asset's own tile.
                Image(
                    painter = painterResource(id = com.aruvi.tir.R.drawable.app_logo_trimmed),
                    contentDescription = null,
                    modifier = Modifier
                        .size(44.dp)
                        .clip(RoundedCornerShape(12.dp)),
                    contentScale = ContentScale.Crop
                )

                Spacer(modifier = Modifier.width(14.dp))

                Column {
                    Text(
                        text = "ARUVI",
                        style = MaterialTheme.typography.titleLarge,
                        color = TVTextPrimary,
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 19.sp,
                        lineHeight = 22.sp,
                        letterSpacing = 4.sp
                    )
                    Text(
                        text = "STREAM YOUR FILES",
                        style = MaterialTheme.typography.bodySmall,
                        color = TVTextSecondary.copy(alpha = 0.75f),
                        fontSize = 10.sp,
                        lineHeight = 12.sp,
                        letterSpacing = 1.sp
                    )
                }
            }

            // Action buttons
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ModernActionButton(
                    icon = Icons.Outlined.Search,
                    label = "Search",
                    onClick = onSearchClick
                )

                ModernActionButton(
                    icon = Icons.Outlined.Settings,
                    label = "Settings",
                    onClick = onSettingsClick
                )
                // v4 demo top bar has Search + Settings only. The Movies/grab
                // pill is intentionally not rendered (onGrabClick kept in the
                // signatures above for compatibility; TvGrabScreen untouched).
            }
        }
    }
}

/**
 * Modern action button for top bar.
 */
@Composable
private fun ModernActionButton(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit
) {
    val context = LocalContext.current
    var isFocused by remember { mutableStateOf(false) }

    Surface(
        onClick = {
            TvSound.click(context)
            onClick()
        },
        color = if (isFocused) TVPrimary.copy(alpha = 0.2f) else Color.White.copy(alpha = 0.05f),
        shape = RoundedCornerShape(50),
        modifier = Modifier
            .onFocusChanged { state ->
                if (state.isFocused && !isFocused) TvSound.navigate(context)
                isFocused = state.isFocused
            }
            .border(
                // Always 2.dp (transparent when unfocused): swapping 0.dp/2.dp
                // made the button's content shift on focus.
                width = 2.dp,
                color = if (isFocused) TVPrimary else Color.Transparent,
                shape = RoundedCornerShape(50)
            )
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = label,
                tint = if (isFocused) TVPrimary else TVTextSecondary,
                modifier = Modifier.size(18.dp)
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                color = if (isFocused) TVTextPrimary else TVTextSecondary,
                fontWeight = if (isFocused) FontWeight.Medium else FontWeight.Normal,
                fontSize = 13.sp
            )
        }
    }
}

/**
 * Content section with header.
 */
@Composable
private fun ContentSection(
    index: String,
    title: String,
    subtitle: String,
    icon: ImageVector,
    content: @Composable () -> Unit
) {
    Column(
        modifier = Modifier.padding(top = 16.dp)
    ) {
        // Section header (v4): italic Fraunces number, accent bar, title,
        // count pill pushed to the end, editorial rule below. One centred
        // row — number/bar/title/count share a single baseline.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 48.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = index,
                fontFamily = AruviDisplayFontFamily,
                fontStyle = FontStyle.Italic,
                fontWeight = FontWeight.SemiBold,
                fontSize = 15.sp,
                letterSpacing = 1.sp,
                color = TVPrimary
            )

            Spacer(modifier = Modifier.width(11.dp))

            // Accent bar
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .height(24.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(TVPrimary)
            )

            Spacer(modifier = Modifier.width(11.dp))

            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = TVTextPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                letterSpacing = 0.sp
            )

            Spacer(modifier = Modifier.weight(1f))

            Surface(
                color = Color.White.copy(alpha = 0.08f),
                shape = RoundedCornerShape(50),
                border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f))
            ) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = TVTextSecondary,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 4.dp)
                )
            }
        }

        // Editorial rule under the header (static paint, no cost)
        Box(
            modifier = Modifier
                .padding(horizontal = 48.dp)
                .fillMaxWidth()
                .height(1.dp)
                .background(Color.White.copy(alpha = 0.14f))
        )

        Spacer(modifier = Modifier.height(8.dp))

        content()
    }
}

/**
 * Hero banner (v4): featured continue-watching item with diagonal-cut
 * artwork, film-perforation strip, serif title, real meta fields only
 * (size/duration/resolution), Resume/Play pill and a reserved progress
 * track. Everything is static paint (gradients, one Canvas) — no blur,
 * no filters, safe on low-end TV GPUs. Click opens details (same
 * onFileClick as the cards).
 */
@Composable
private fun HeroBanner(
    file: FileItem,
    serverUrl: String,
    onFileClick: (Int) -> Unit,
    focusRequester: FocusRequester
) {
    val context = LocalContext.current
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFocusFloatAsState(
        targetValue = if (isFocused) 1.035f else 1f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMedium
        ),
        label = "heroScale"
    )

    Surface(
        onClick = {
            TvSound.click(context)
            onFileClick(file.id)
        },
        color = TVSurface,
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier
            .padding(horizontal = 48.dp, vertical = 8.dp)
            .focusRequester(focusRequester)
            .fillMaxWidth()
            .height(300.dp)
            .zIndex(if (isFocused) 1f else 0f)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .onFocusChanged { state ->
                if (state.isFocused && !isFocused) TvSound.navigate(context)
                isFocused = state.isFocused
            }
            .border(
                width = 2.dp,
                // Single white focus ring (matches cards; material3 Surface
                // has no library border of its own).
                color = if (isFocused) Color.White else Color.White.copy(alpha = 0.12f),
                shape = RoundedCornerShape(20.dp)
            )
    ) {
        // Immersive backdrop (compose-tv-rails pattern): crossfade art,
        // title and meta to the focused Continue Watching item.
        Crossfade(
            targetState = file,
            animationSpec = tween(durationMillis = 450),
            modifier = Modifier.fillMaxSize()
        ) { f ->
        Box(modifier = Modifier.fillMaxSize()) {
            // Diagonal-cut artwork (right side): polygon 52% 0 → 100% 0 →
            // 100% 100% → 36% 100%, same clip as the demo.
            AsyncImage(
                model = "$serverUrl/api/stream/${f.id}/thumbnail",
                contentDescription = f.fileName,
                onError = { result ->
                    android.util.Log.w("AruviThumb", "Hero thumb failed: file=${f.fileName} err=${result.result.throwable}")
                },
                modifier = Modifier
                    .fillMaxSize()
                    .clip(
                        GenericShape { size, _ ->
                            Path().apply {
                                moveTo(size.width * 0.52f, 0f)
                                lineTo(size.width, 0f)
                                lineTo(size.width, size.height)
                                lineTo(size.width * 0.36f, size.height)
                                close()
                            }
                        }
                    ),
                contentScale = ContentScale.Crop
            )

            // Left-to-right scrim (static gradient)
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.horizontalGradient(
                            colors = listOf(
                                Color.Black.copy(alpha = 0.85f),
                                Color.Black.copy(alpha = 0.25f),
                                Color.Transparent
                            )
                        )
                    )
            )

            Column(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(24.dp)
            ) {
                Text(
                    text = "CONTINUE WATCHING",
                    color = TVPrimaryLight,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.8.sp
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = f.fileName,
                    fontFamily = AruviDisplayFontFamily,
                    fontWeight = FontWeight.Bold,
                    fontSize = 34.sp,
                    lineHeight = 40.sp,
                    letterSpacing = (-0.5).sp,
                    color = TVTextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(4.dp))
                // Meta row always rendered (reserved height) so rows below
                // the play pill never shift between items.
                Text(
                    text = listOfNotNull(
                        f.formattedSize,
                        f.formattedDuration,
                        f.resolution
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = TVTextSecondary,
                    fontSize = 13.sp
                )
                Spacer(modifier = Modifier.height(12.dp))
                // Play pill: visual button (whole banner is the click target);
                // brightens when the banner is focused, like the demo.
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(if (isFocused) Color(0xFF5EA0FF) else TVPrimary)
                        .padding(horizontal = 22.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Default.PlayArrow,
                        contentDescription = null,
                        tint = Color.White,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(9.dp))
                    Text(
                        text = if (f.progressPercent > 0f) "Resume" else "Play",
                        color = Color.White,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp
                    )
                }
                Spacer(modifier = Modifier.height(12.dp))
                // Progress: only the azure fill paints (no white track bar,
                // user-reported). Height stays reserved so the pill above
                // never shifts between watched/unwatched items.
                Box(
                    modifier = Modifier
                        .width(340.dp)
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(Color.Transparent)
                ) {
                    if (f.progressPercent > 0f) {
                        Box(
                            modifier = Modifier
                                .fillMaxHeight()
                                .fillMaxWidth(f.progressPercent / 100f)
                                .background(TVPrimary)
                        )
                    }
                }
            }

            // Film-perforation strip: static dots along the bottom edge
            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(12.dp)
                    .align(Alignment.BottomCenter)
            ) {
                val radius = 2.2.dp.toPx()
                var x = radius + 4.dp.toPx()
                while (x < size.width) {
                    drawCircle(
                        color = Color.Black.copy(alpha = 0.55f),
                        radius = radius,
                        center = Offset(x, size.height / 2)
                    )
                    x += 22.dp.toPx()
                }
            }
        }
        }
    }
}

/**
 * Modern loading state with animation.
 */
@Composable
private fun ModernLoadingState() {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 48.dp, vertical = 80.dp)
    ) {
        // Fake top bar shimmer
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 32.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            ShimmerBlock(width = 200.dp, height = 40.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                ShimmerBlock(width = 44.dp, height = 44.dp, shape = CircleShape)
                ShimmerBlock(width = 44.dp, height = 44.dp, shape = CircleShape)
            }
        }

        // Section title shimmer
        ShimmerBlock(width = 180.dp, height = 20.dp)
        Spacer(modifier = Modifier.height(16.dp))

        // Row of shimmer cards
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            repeat(5) {
                ShimmerCard()
            }
        }

        Spacer(modifier = Modifier.height(32.dp))

        // Second section
        ShimmerBlock(width = 150.dp, height = 20.dp)
        Spacer(modifier = Modifier.height(16.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            repeat(5) {
                ShimmerCard()
            }
        }

        Spacer(modifier = Modifier.height(24.dp))

        // Loading message
        Box(
            modifier = Modifier.fillMaxWidth(),
            contentAlignment = Alignment.Center
        ) {
            val infiniteTransition = rememberInfiniteTransition(label = "loading")
            val alpha by infiniteTransition.animateFloat(
                initialValue = 0.4f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(
                    animation = tween(800),
                    repeatMode = RepeatMode.Reverse
                ),
                label = "alpha"
            )
            Text(
                text = "Loading your library...",
                style = MaterialTheme.typography.bodyMedium,
                color = TVTextSecondary.copy(alpha = alpha * 0.7f)
            )
        }
    }
}

/**
 * Shimmer block helper for various shapes.
 */
@Composable
private fun ShimmerBlock(
    width: androidx.compose.ui.unit.Dp,
    height: androidx.compose.ui.unit.Dp,
    shape: androidx.compose.ui.graphics.Shape = RoundedCornerShape(8.dp)
) {
    val shimmerColors = listOf(TVCardBackground, TVCardFocused, TVCardBackground)
    // Reduced-motion safe: static offset when animations are disabled.
    val motionEnabled = rememberSystemMotionEnabled()
    val transition = if (motionEnabled) rememberInfiniteTransition(label = "shimmer") else null
    val translateAnim = transition?.animateFloat(
        initialValue = 0f, targetValue = 1000f,
        animationSpec = infiniteRepeatable(
            animation = tween(1200, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Restart
        ), label = "offset"
    )?.value ?: 500f
    Box(
        modifier = Modifier
            .width(width)
            .height(height)
            .clip(shape)
            .background(
                brush = Brush.horizontalGradient(
                    colors = shimmerColors,
                    startX = translateAnim - 200f,
                    endX = translateAnim + 200f
                )
            )
    )
}

/**
 * Modern error state.
 */
@Composable
private fun ModernErrorState(
    message: String,
    onRetry: () -> Unit,
    onSettings: () -> Unit
) {
    var isRetryFocused by remember { mutableStateOf(false) }
    var isSettingsFocused by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.padding(48.dp)
        ) {
            Surface(
                color = TVError.copy(alpha = 0.1f),
                shape = CircleShape,
                modifier = Modifier.size(72.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Default.CloudOff,
                        contentDescription = null,
                        tint = TVError,
                        modifier = Modifier.size(36.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            Text(
                text = "Connection Error",
                style = MaterialTheme.typography.titleLarge,
                color = TVTextPrimary,
                fontWeight = FontWeight.SemiBold,
                fontSize = 20.sp
            )

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = message,
                style = MaterialTheme.typography.bodyMedium,
                color = TVTextSecondary,
                fontSize = 13.sp
            )

            Spacer(modifier = Modifier.height(32.dp))

            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                // Retry Button
                Surface(
                    onClick = onRetry,
                    color = if (isRetryFocused) TVPrimary else TVPrimary.copy(alpha = 0.8f),
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier
                        .onFocusChanged { isRetryFocused = it.isFocused }
                        .border(
                            width = 2.dp,
                            color = if (isRetryFocused) Color.White.copy(alpha = 0.3f) else Color.Transparent,
                            shape = RoundedCornerShape(8.dp)
                        )
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.Refresh,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            text = "Try Again",
                            color = Color.White,
                            fontWeight = FontWeight.Medium,
                            fontSize = 14.sp
                        )
                    }
                }

                // Settings Button
                Surface(
                    onClick = onSettings,
                    color = if (isSettingsFocused) Color.White.copy(alpha = 0.1f) else Color.Transparent,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier
                        .onFocusChanged { isSettingsFocused = it.isFocused }
                        .border(
                            width = 1.dp,
                            color = if (isSettingsFocused) TVPrimary else Color.White.copy(alpha = 0.2f),
                            shape = RoundedCornerShape(8.dp)
                        )
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.Settings,
                            contentDescription = null,
                            tint = TVTextPrimary,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            text = "Settings",
                            color = TVTextPrimary,
                            fontWeight = FontWeight.Medium,
                            fontSize = 14.sp
                        )
                    }
                }
            }
        }
    }
}

/**
 * Modern empty state.
 */
@Composable
private fun ModernEmptyState() {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 80.dp),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Surface(
                color = TVPrimary.copy(alpha = 0.1f),
                shape = CircleShape,
                modifier = Modifier.size(80.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Outlined.VideoLibrary,
                        contentDescription = null,
                        tint = TVPrimary.copy(alpha = 0.7f),
                        modifier = Modifier.size(40.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            Text(
                text = "Your Library is Empty",
                style = MaterialTheme.typography.titleLarge,
                color = TVTextPrimary,
                fontWeight = FontWeight.SemiBold,
                fontSize = 20.sp
            )

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = "Send files via Telegram bot to get started",
                style = MaterialTheme.typography.bodyMedium,
                color = TVTextSecondary.copy(alpha = 0.6f),
                fontSize = 13.sp
            )
        }
    }
}
