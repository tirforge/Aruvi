package com.aruvi.tir.ui.mobile.downloads

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.text.format.Formatter
import android.widget.Toast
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
import androidx.core.content.FileProvider
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.aruvi.tir.download.DownloadStatus
import com.aruvi.tir.ui.theme.*

@Composable
fun MobileDownloadsScreen(
    viewModel: DownloadsViewModel = hiltViewModel(),
    onPlayLocal: (String) -> Unit
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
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
                    // Card tap on a completed download opens it in the
                    // in-app player (local file URI; see resolveLocalPlayUri).
                    val onOpen = remember(item.id, item.localPath) {
                        {
                            val uri = resolveLocalPlayUri(context, item.localPath)
                            if (uri != null) {
                                onPlayLocal(uri)
                            } else {
                                Toast.makeText(context, "File not found", Toast.LENGTH_SHORT).show()
                            }
                        }
                    }
                    DownloadItemCard(
                        item = item,
                        onDelete = onDelete,
                        onPause = onPause,
                        onResume = onResume,
                        onOpen = onOpen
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
    onResume: () -> Unit,
    onOpen: () -> Unit
) {
    val context = LocalContext.current

    GlassmorphismSurface(
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                // Whole-card tap plays a completed download in the in-app
                // player. Always present (enabled only when COMPLETED) so
                // the node tree stays stable across status changes.
                .clickable(enabled = item.status == DownloadStatus.COMPLETED) { onOpen() }
                .padding(16.dp),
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
                        // Folder button: reveal the file in the device file
                        // manager (play moves to the card tap, above).
                        DownloadStatus.COMPLETED -> showInFileManager(context, item)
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
                        Triple(Icons.Default.Folder, "Show in file manager", MaterialTheme.colorScheme.primary)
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

/**
 * Playable URI string for a completed download, for the in-app player
 * (PlayerViewModel's directUrl path; DefaultDataSource handles content://
 * and file:// locally). MediaStore content URIs pass through as-is; raw
 * paths must exist and become file:// URIs.
 */
private fun resolveLocalPlayUri(context: Context, localPath: String?): String? {
    if (localPath.isNullOrEmpty()) return null
    if (localPath.startsWith("content://")) {
        val ok = try {
            context.contentResolver.query(
                Uri.parse(localPath), arrayOf(MediaStore.MediaColumns._ID), null, null, null
            )?.use { it.moveToFirst() } ?: false
        } catch (_: Exception) {
            false
        }
        return if (ok) localPath else null
    }
    val file = java.io.File(localPath)
    return if (file.exists()) Uri.fromFile(file).toString() else null
}

/** Folder holding a downloaded file, derived from its MediaStore row or path. */
private fun downloadFolder(context: Context, item: DownloadItem): java.io.File {
    val fallback = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
    val path = item.localPath ?: return fallback
    if (!path.startsWith("content://")) {
        return java.io.File(path).parentFile ?: fallback
    }
    try {
        context.contentResolver.query(
            Uri.parse(path),
            arrayOf(MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME),
            null, null, null
        )?.use { c ->
            if (c.moveToFirst()) {
                val rel = c.getString(0)?.trim('/').orEmpty()
                if (rel.isNotEmpty()) {
                    return java.io.File(Environment.getExternalStorageDirectory(), rel)
                }
            }
        }
    } catch (_: Exception) {
    }
    return fallback
}

/**
 * Open the folder containing [item] in the device file manager.
 * OEMs disagree on the intent contract (verified on Samsung SM-E176B:
 * My Files opens the folder from a file:// directory VIEW intent scoped
 * to its package; Files by Google opens it via a generic directory VIEW),
 * and apps may not hand file:// URIs to other apps, so candidates are
 * tried in order and any failure falls through to the next.
 */
private fun showInFileManager(context: Context, item: DownloadItem) {
    val folder = downloadFolder(context, item)
    val dirMime = "vnd.android.document/directory"
    val fileUri = Uri.fromFile(folder)
    val providerUri = try {
        FileProvider.getUriForFile(context, "${context.packageName}.provider", folder)
    } catch (_: Exception) {
        null
    }
    // DocumentsContract tree URI for primary-storage folders (e.g. Download).
    val treeUri: Uri? = run {
        try {
            val root = Environment.getExternalStorageDirectory()
            val rel = folder.canonicalPath
                .removePrefix(root.canonicalPath)
                .trim('/')
                .replace(java.io.File.separator, "/")
            if (rel.isEmpty()) null
            else DocumentsContract.buildTreeDocumentUri(
                "com.android.externalstorage.documents", "primary:$rel"
            )
        } catch (_: Exception) {
            null
        }
    }
    fun viewIntent(uri: Uri): Intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, dirMime)
        // DEFAULT is what implicit filters require; without it
        // resolveActivity(matchDefaultOnly) returns null for every
        // scoped/generic candidate and only the toast fallback remained
        // (bug found on device: folder tap showed "Saved in ..." instead
        // of opening the file manager).
        addCategory(Intent.CATEGORY_DEFAULT)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val candidates = mutableListOf<Intent>()
    // AOSP/Google Files first: exported FilesActivity + DocumentsContract
    // tree URI opens the folder directly (verified on device) — no
    // chooser, no file:// exposure, works on Samsung and stock alike.
    if (treeUri != null) {
        candidates += viewIntent(treeUri).apply {
            component = ComponentName(
                "com.google.android.documentsui",
                "com.android.documentsui.files.FilesActivity"
            )
        }
        candidates += viewIntent(treeUri).apply {
            component = ComponentName(
                "com.android.documentsui",
                "com.android.documentsui.files.FilesActivity"
            )
        }
    }
    for (pkg in listOf("com.google.android.documentsui", "com.android.documentsui")) {
        if (treeUri != null) candidates += viewIntent(treeUri).setPackage(pkg)
    }
    // Samsung My Files (explicit component).
    candidates += viewIntent(fileUri).apply {
        component = ComponentName(
            "com.sec.android.app.myfiles",
            "com.sec.android.app.myfiles.ui.MainActivity"
        )
    }
    if (providerUri != null) {
        candidates += viewIntent(providerUri).apply {
            component = ComponentName(
                "com.sec.android.app.myfiles",
                "com.sec.android.app.myfiles.ui.MainActivity"
            )
        }
    }
    for (pkg in listOf("com.google.android.documentsui", "com.android.documentsui")) {
        candidates += viewIntent(fileUri).setPackage(pkg)
    }
    // Generic handlers (system chooser if several file managers exist).
    if (treeUri != null) candidates += viewIntent(treeUri)
    candidates += viewIntent(fileUri)

    // Try-start (no resolveActivity guard): on device, resolveActivity
    // returned null for implicit directory VIEW intents that `am start`
    // resolves fine, and the Samsung file:// candidate resolves but
    // throws FileUriExposedException. startActivity adds CATEGORY_DEFAULT
    // itself; failures (not found / not exported / exposed) fall through.
    for (intent in candidates) {
        try {
            android.util.Log.d(
                "Downloads", "showInFileManager start pkg=${intent.`package`} " +
                    "cmp=${intent.component} data=${intent.data}"
            )
            context.startActivity(intent)
            return
        } catch (t: Throwable) {
            android.util.Log.w("Downloads", "showInFileManager candidate failed", t)
        }
    }
    Toast.makeText(
        context,
        "Saved in ${folder.absolutePath}",
        Toast.LENGTH_LONG
    ).show()
}
