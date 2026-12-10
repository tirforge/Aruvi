package com.aruvi.tir.ui.mobile.downloads

import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.DownloadDone
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aruvi.tir.download.DownloadStatus
import com.aruvi.tir.ui.theme.*

@Composable
fun MobileDownloadsScreen(
    viewModel: DownloadsViewModel = hiltViewModel()
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    var deleteId by remember { mutableStateOf<Long?>(null) }

    if (deleteId != null) {
        AlertDialog(
            onDismissRequest = { deleteId = null },
            title = { Text("Delete Download") },
            text = { Text("Are you sure you want to delete this downloaded file?") },
            confirmButton = {
                TextButton(onClick = {
                    deleteId?.let { viewModel.deleteDownload(it) }
                    deleteId = null
                }) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { deleteId = null }) {
                    Text("Cancel")
                }
            }
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        // Header
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.colorScheme.background)
                    )
                )
                .padding(16.dp)
                .statusBarsPadding()
        ) {
            Text(
                text = "Downloads",
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.onBackground
            )
        }

        if (uiState.downloads.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(
                        Icons.Default.Download,
                        contentDescription = null,
                        modifier = Modifier.size(64.dp),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f)
                    )
                    Spacer(modifier = Modifier.height(16.dp))
                    Text("No downloads yet", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                items(uiState.downloads, key = { it.id }) { item ->
                    // Stable per-item lambdas: progress ticks re-emit the whole
                    // list; fresh lambdas would defeat skipping for every card,
                    // not just the downloading one.
                    val onDelete = remember(item.id) { { deleteId = item.id } }
                    val onPause = remember(item.id, viewModel) { { viewModel.pauseDownload(item.id) } }
                    val onResume = remember(item.id, viewModel) { { viewModel.resumeDownload(item.id) } }
                    DownloadItemCard(
                        item = item,
                        onDelete = onDelete,
                        onPause = onPause,
                        onResume = onResume
                    )
                }
            }
        }
    }
}

@Composable
fun DownloadItemCard(
    item: DownloadItem,
    onDelete: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit
) {
    val context = LocalContext.current
    
    GlassmorphismSurface(
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .padding(16.dp)
                .fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // Icon based on status
            val icon = when (item.status) {
                DownloadStatus.COMPLETED -> Icons.Default.DownloadDone
                DownloadStatus.FAILED -> Icons.Default.Error
                DownloadStatus.PAUSED -> Icons.Default.Pause
                DownloadStatus.RUNNING -> Icons.Default.Download
                DownloadStatus.PENDING -> Icons.Default.Download
                DownloadStatus.CANCELLED -> Icons.Default.Error
            }
            
            val iconColor = when (item.status) {
                DownloadStatus.COMPLETED -> MaterialTheme.colorScheme.primary
                DownloadStatus.FAILED, DownloadStatus.CANCELLED -> MaterialTheme.colorScheme.error
                DownloadStatus.PAUSED -> MobilePrimary
                else -> MaterialTheme.colorScheme.onSurfaceVariant
            }

            Icon(icon, contentDescription = null, tint = iconColor, modifier = Modifier.size(32.dp))
            
            Spacer(modifier = Modifier.width(16.dp))
            
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = item.title,
                    color = MaterialTheme.colorScheme.onBackground,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(4.dp))
                
                // Progress — STABLE structure for every status (crash fix):
                // the RUNNING branch used to be swapped for a single Text at
                // completion, removing/adding LayoutNodes mid-apply and
                // tripping a Compose LayoutNode.layoutDelegate NPE
                // (onChildRemoved) on download completion. Same nodes always:
                // one progress bar + one status row; only values/colors vary.
                val progressFrac = when (item.status) {
                    DownloadStatus.COMPLETED -> 1f
                    DownloadStatus.PENDING -> 0f
                    else -> if (item.totalSize > 0) {
                        (item.downloadedSize.toFloat() / item.totalSize).coerceIn(0f, 1f)
                    } else 0f
                }
                val progressColor = when (item.status) {
                    DownloadStatus.RUNNING -> MobilePrimary
                    DownloadStatus.PAUSED -> MaterialTheme.colorScheme.onSurfaceVariant
                    DownloadStatus.FAILED, DownloadStatus.CANCELLED ->
                        MaterialTheme.colorScheme.error
                    else -> MaterialTheme.colorScheme.primary
                }
                LinearProgressIndicator(
                    progress = { progressFrac },
                    modifier = Modifier.fillMaxWidth().height(4.dp),
                    color = progressColor,
                    trackColor = MaterialTheme.colorScheme.surfaceVariant
                )
                Spacer(modifier = Modifier.height(4.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = when (item.status) {
                            DownloadStatus.RUNNING ->
                                "${(progressFrac * 100).toInt()}% \u2022 ${Formatter.formatFileSize(context, item.speed)}/s"
                            DownloadStatus.PAUSED ->
                                "Paused \u2022 ${(progressFrac * 100).toInt()}%"
                            DownloadStatus.COMPLETED ->
                                "Completed \u2022 ${Formatter.formatFileSize(context, item.totalSize)}"
                            DownloadStatus.PENDING -> "Pending"
                            DownloadStatus.FAILED -> "Failed"
                            DownloadStatus.CANCELLED -> "Cancelled"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = if (item.status == DownloadStatus.RUNNING) MobilePrimary
                                else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = if (item.status == DownloadStatus.RUNNING ||
                            item.status == DownloadStatus.PAUSED ||
                            item.status == DownloadStatus.FAILED
                        ) {
                            "${Formatter.formatFileSize(context, item.downloadedSize)} / ${Formatter.formatFileSize(context, item.totalSize)}"
                        } else {
                            ""
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            // Single always-present action button (crash fix, see above):
            // swapping Pause/Resume/Folder IconButtons in/out at completion
            // changed the node tree mid-apply. One button, icon+action by
            // status; disabled for CANCELLED.
            IconButton(
                onClick = {
                    when (item.status) {
                        DownloadStatus.RUNNING, DownloadStatus.PENDING -> onPause()
                        DownloadStatus.PAUSED, DownloadStatus.FAILED -> onResume()
                        DownloadStatus.COMPLETED -> {
                            try {
                                val path = item.localPath
                                val contentUri = if (path != null && path.startsWith("content://")) {
                                    android.net.Uri.parse(path)
                                } else if (path != null) {
                                    val file = java.io.File(path)
                                    if (file.exists()) {
                                        androidx.core.content.FileProvider.getUriForFile(
                                            context,
                                            "${context.packageName}.provider",
                                            file
                                        )
                                    } else {
                                        null
                                    }
                                } else {
                                    null
                                }
                                if (contentUri != null) {
                                    val intent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
                                        setDataAndType(contentUri, item.mimeType ?: "video/*")
                                        addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    }
                                    context.startActivity(android.content.Intent.createChooser(intent, "Open with"))
                                } else {
                                    android.widget.Toast.makeText(context, "File not found", android.widget.Toast.LENGTH_SHORT).show()
                                }
                            } catch (e: Exception) {
                                android.widget.Toast.makeText(context, "Cannot open file: ${e.message}", android.widget.Toast.LENGTH_SHORT).show()
                            }
                        }
                        DownloadStatus.CANCELLED -> Unit
                    }
                },
                enabled = item.status != DownloadStatus.CANCELLED
            ) {
                val (actionIcon, actionDesc, actionTint) = when (item.status) {
                    DownloadStatus.RUNNING, DownloadStatus.PENDING ->
                        Triple(Icons.Default.Pause, "Pause", MaterialTheme.colorScheme.primary)
                    DownloadStatus.PAUSED, DownloadStatus.FAILED ->
                        Triple(Icons.Default.PlayArrow, "Resume", MaterialTheme.colorScheme.primary)
                    DownloadStatus.COMPLETED ->
                        Triple(Icons.Default.Folder, "Open File", MaterialTheme.colorScheme.primary)
                    DownloadStatus.CANCELLED ->
                        Triple(Icons.Default.Error, "Cancelled", MaterialTheme.colorScheme.error)
                }
                Icon(
                    imageVector = actionIcon,
                    contentDescription = actionDesc,
                    tint = actionTint
                )
            }


            IconButton(onClick = onDelete) {
                Icon(Icons.Default.Delete, "Delete", tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
