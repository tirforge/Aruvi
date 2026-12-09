package com.aruvi.tir.ui.components

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.tv.material3.Border
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.ExperimentalTvMaterial3Api
import com.aruvi.tir.data.model.Folder
import com.aruvi.tir.ui.animation.animateFocusFloatAsState
import com.aruvi.tir.ui.theme.*

/**
 * TV-optimized folder card with gradient background and animated icon.
 *
 * Matches the TelePlay TV UI layout, with the same stability fixes as
 * MediaCard: no-bounce spring via graphicsLayer, an always-present 2dp
 * border (transparent when unfocused), and zIndex so the focused card
 * draws above neighbours.
 */
@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
fun FolderCard(
    folder: Folder,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFocusFloatAsState(
        targetValue = if (isFocused) 1.05f else 1f,
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioNoBouncy,
            stiffness = Spring.StiffnessMedium
        ),
        label = "folderCardScale"
    )

    Card(
        onClick = {
            TvSound.click(context)
            onClick()
        },
        modifier = modifier
            .width(180.dp)
            .height(120.dp)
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
                // Single white focus ring; library border/scale disabled
                // (see MediaCard — double rectangle + shake otherwise).
                color = if (isFocused) Color.White else Color.Transparent,
                shape = RoundedCornerShape(12.dp)
            ),
        colors = CardDefaults.colors(
            containerColor = if (isFocused) TVCardFocused else TVCardBackground
        ),
        border = CardDefaults.border(Border.None, Border.None, Border.None),
        scale = CardDefaults.scale(1f, 1f, 1f),
        shape = CardDefaults.shape(shape = RoundedCornerShape(12.dp))
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    if (isFocused) Brush.linearGradient(
                        listOf(
                            TVPrimary.copy(alpha = 0.08f),
                            TVSecondary.copy(alpha = 0.04f)
                        )
                    ) else Brush.linearGradient(
                        listOf(
                            TVCardBackground,
                            TVCardBackground
                        )
                    )
                )
                .padding(12.dp)
        ) {
            Column(
                modifier = Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                // Icon+spacers sized so name+count fit the 120dp card:
                // 48dp icon + 12dp spacer + 2 text lines + 32dp padding
                // overflowed and clipped the count line at the bottom.
                Icon(
                    imageVector = if (isFocused) Icons.Default.FolderOpen else Icons.Default.Folder,
                    contentDescription = folder.name,
                    modifier = Modifier.size(38.dp),
                    tint = if (isFocused) TVSecondary else TVTextSecondary
                )

                Spacer(modifier = Modifier.height(8.dp))

                Text(
                    text = folder.name,
                    style = MaterialTheme.typography.bodyMedium,
                    fontFamily = AruviDisplayFontFamily,
                    color = TVTextPrimary,
                    fontWeight = if (isFocused) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1
                )

                folder.fileCount?.let { count ->
                    Text(
                        text = "$count files",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (isFocused) TVSecondary else TVTextSecondary
                    )
                }
            }
        }
    }
}
