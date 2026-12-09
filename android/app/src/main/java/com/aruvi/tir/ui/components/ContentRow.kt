package com.aruvi.tir.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.tv.foundation.PivotOffsets
import androidx.tv.foundation.lazy.list.TvLazyRow
import androidx.tv.foundation.lazy.list.items
import com.aruvi.tir.data.model.FileItem
import com.aruvi.tir.data.model.Folder
import com.aruvi.tir.ui.theme.TVTextPrimary

/**
 * Horizontal content row for the home screen.
 * Displays a title and horizontally scrolling items.
 */
@Composable
fun ContentRow(
    title: String,
    files: List<FileItem>,
    serverUrl: String,
    onFileClick: (Int) -> Unit,
    modifier: Modifier = Modifier,
    useLargeCards: Boolean = false,
    onItemFocused: ((FileItem) -> Unit)? = null
) {
    Column(modifier = modifier) {
        // Row title (skip empty titles so no blank/announced gap is laid out)
        if (title.isNotEmpty()) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = TVTextPrimary,
                modifier = Modifier.padding(start = 48.dp, bottom = 16.dp)
            )
        }

        // Horizontal scrollable items
        TvLazyRow(
            contentPadding = PaddingValues(horizontal = 48.dp),
            // No pivot pull: rows scroll only when the focused card would
            // leave the viewport (default 0.25/0.1 pivots scrolled the
            // whole row on every move — perceived as screen shake).
            pivotOffsets = PivotOffsets(0f, 0f),
            horizontalArrangement = Arrangement.spacedBy(20.dp)
        ) {
            items(files, key = { it.id }) { file ->
                val thumbnailUrl = "$serverUrl/api/stream/${file.id}/thumbnail"

                if (useLargeCards) {
                    LargeMediaCard(
                        file = file,
                        thumbnailUrl = thumbnailUrl,
                        onClick = { onFileClick(file.id) },
                        onFocused = onItemFocused
                    )
                } else {
                    MediaCard(
                        file = file,
                        thumbnailUrl = thumbnailUrl,
                        onClick = { onFileClick(file.id) },
                        onFocused = onItemFocused
                    )
                }
            }
        }
    }
}

/**
 * Horizontal folder row for the home screen.
 */
@Composable
fun FolderRow(
    title: String,
    folders: List<Folder>,
    onFolderClick: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier) {
        // Row title
        if (title.isNotEmpty()) {
            Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall,
                color = TVTextPrimary,
                modifier = Modifier.padding(start = 48.dp, bottom = 16.dp)
            )
        }

        // Horizontal scrollable folders
        TvLazyRow(
            contentPadding = PaddingValues(horizontal = 48.dp),
            // No pivot pull: rows scroll only when the focused card would
            // leave the viewport (default 0.25/0.1 pivots scrolled the
            // whole row on every move — perceived as screen shake).
            pivotOffsets = PivotOffsets(0f, 0f),
            horizontalArrangement = Arrangement.spacedBy(20.dp)
        ) {
            items(folders, key = { it.id }) { folder ->
                FolderCard(
                    folder = folder,
                    onClick = { onFolderClick(folder.id) }
                )
            }
        }
    }
}
