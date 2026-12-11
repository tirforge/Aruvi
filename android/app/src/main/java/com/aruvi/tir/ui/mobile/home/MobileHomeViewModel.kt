package com.aruvi.tir.ui.mobile.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.aruvi.tir.data.model.FileItem
import com.aruvi.tir.data.model.Folder
import com.aruvi.tir.data.model.FolderWithChildren
import com.aruvi.tir.data.repository.FilesRepository
import com.aruvi.tir.data.repository.FoldersRepository
import com.aruvi.tir.data.repository.MobileRootSnapshot
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.content.ClipboardManager
import android.content.ClipData
import android.widget.Toast

data class MobileHomeUiState(
    val currentFolderId: Int? = null,
    val currentFolderName: String = "Home",
    val folders: List<Folder> = emptyList(),
    val files: List<FileItem> = emptyList(),
    val continueWatching: List<FileItem> = emptyList(),
    val recentFiles: List<FileItem> = emptyList(),
    val serverUrl: String = "",
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val error: String? = null,
    val parentFolderId: Int? = null,
    val selectedFileIds: Set<Int> = emptySet(),
    val selectedFolderIds: Set<Int> = emptySet(),
    val userName: String? = null
) {
    val isMultiSelectMode: Boolean get() = selectedFileIds.isNotEmpty() || selectedFolderIds.isNotEmpty()
}

@HiltViewModel
class MobileHomeViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val filesRepository: FilesRepository,
    private val foldersRepository: FoldersRepository,
    private val settingsRepository: com.aruvi.tir.data.repository.SettingsRepository,
    private val authRepository: com.aruvi.tir.data.repository.AuthRepository,
    private val fileDownloader: com.aruvi.tir.download.FileDownloader,
    savedStateHandle: androidx.lifecycle.SavedStateHandle
) : ViewModel() {

    private val _uiState = MutableStateFlow(MobileHomeUiState())
    val uiState: StateFlow<MobileHomeUiState> = _uiState.asStateFlow()

    // Navigation stack for folders
    private val folderStack = ArrayDeque<Pair<Int?, String>>()

    // In-flight content load. Rapid folder navigation / refresh previously
    // launched overlapping loads whose results landed in completion order,
    // so a slower earlier response could overwrite the folder the user had
    // already navigated away from (currentFolderId pointing at the new
    // folder, content showing the old one). Latest load wins.
    private var loadJob: Job? = null

    init {
        // Observe folderId and folderName from SavedStateHandle to handle deep links
        // and navigation arguments (e.g. "Go to Folder" from Search).
        viewModelScope.launch {
            savedStateHandle.getStateFlow<Int?>("folderId", null).collect { folderId ->
                val id = if (folderId == -1) null else folderId
                val name = savedStateHandle.get<String>("folderName") ?: "Home"

                // If the folderId changed and it's not the current one, load it
                if (id != _uiState.value.currentFolderId) {
                    if (id == null) {
                        // Back at root - clear the back stack
                        folderStack.clear()
                    } else {
                        // Descending into a folder via nav arguments (external navigation).
                        // Remember the current context so system back navigation works.
                        folderStack.addLast(_uiState.value.currentFolderId to _uiState.value.currentFolderName)
                    }
                    loadContent(id, name)
                }
            }
        }

        // Initial load for the root (and things that don't depend on folderId like serverUrl)
        refresh()

        // Load user name
        viewModelScope.launch {
            authRepository.userName.collect { name ->
                _uiState.value = _uiState.value.copy(userName = name)
            }
        }
    }

    fun loadContent(folderId: Int? = null, folderName: String = "Home", refreshing: Boolean = false) {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            // Root payload from the last successful load, shown immediately on
            // cold start (in-memory or persisted) while the network refreshes.
            val cachedRoot = if (folderId == null) filesRepository.getCachedRoot() else null

            _uiState.value = _uiState.value.copy(
                isLoading = folderId == null && cachedRoot == null,
                isRefreshing = refreshing,
                currentFolderId = folderId,
                currentFolderName = folderName,
                error = null
            )

            if (cachedRoot != null) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    folders = cachedRoot.folders,
                    files = cachedRoot.files,
                    continueWatching = cachedRoot.continueWatching,
                    recentFiles = cachedRoot.recentFiles
                )
            }

            // Fetch server URL first if empty
            if (_uiState.value.serverUrl.isEmpty()) {
                val url = settingsRepository.getServerUrl()
                _uiState.value = _uiState.value.copy(serverUrl = url)
            }
            
            if (folderId == null) {
                // Root: all four sections are independent — fetch in parallel
                // instead of four sequential round-trips.
                kotlinx.coroutines.coroutineScope {
                    val foldersDeferred = async {
                        foldersRepository.getFolders(parentId = null)
                    }
                    val filesDeferred = async {
                        filesRepository.getFiles(folderId = null, perPage = 100)
                    }
                    val continueDeferred = async {
                        filesRepository.getContinueWatching()
                    }
                    val recentDeferred = async {
                        filesRepository.getRecentFiles()
                    }

                    val foldersResult = foldersDeferred.await()
                    val filesResult = filesDeferred.await()
                    val continueResult = continueDeferred.await()
                    val recentResult = recentDeferred.await()
                    ensureActive()

                    if (foldersResult.isSuccess && filesResult.isSuccess) {
                        val allFiles = filesResult.getOrNull()?.items ?: emptyList()
                        // Filter: Only show files that have NO folderId (truly in root)
                        val rootFiles = allFiles.filter { it.folderId == null }
                        val folders = foldersResult.getOrNull() ?: emptyList()
                        val continueWatching = continueResult.getOrNull() ?: emptyList()
                        val recentFiles = recentResult.getOrNull() ?: emptyList()

                        // Warm the player's file cache from this listing.
                        filesRepository.primeFileCache(rootFiles)
                        filesRepository.primeFileCache(continueWatching)
                        filesRepository.primeFileCache(recentFiles)
                        filesRepository.primeWatchProgress(continueWatching)
                        filesRepository.primeWatchProgress(recentFiles)

                        _uiState.value = _uiState.value.copy(
                            isLoading = false,
                            folders = folders,
                            files = rootFiles,
                            continueWatching = continueWatching,
                            recentFiles = recentFiles
                        )

                        filesRepository.cacheRoot(
                            MobileRootSnapshot(
                                folders = folders,
                                files = rootFiles,
                                continueWatching = continueWatching,
                                recentFiles = recentFiles
                            )
                        )
                    } else if (cachedRoot == null) {
                        _uiState.value = _uiState.value.copy(
                            isLoading = false,
                            error = "Failed to load content"
                        )
                    } else {
                        _uiState.value = _uiState.value.copy(isLoading = false)
                    }
                }
            } else {
                // Subfolder: show cached content immediately, then refresh in
                // the background so revisits don't flash a loading spinner.
                val cached = foldersRepository.getCachedFolder(folderId)
                if (cached != null) {
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        folders = cached.subfolders ?: emptyList(),
                        files = cached.files ?: emptyList()
                    )
                } else {
                    _uiState.value = _uiState.value.copy(isLoading = true)
                }

                val folderResult = foldersRepository.getFolder(folderId)
                ensureActive()
                if (folderResult.isSuccess) {
                    val detail = folderResult.getOrThrow()
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        folders = detail.subfolders ?: emptyList(),
                        files = detail.files ?: emptyList()
                    )
                } else {
                    // Keep cached content visible when the refresh fails.
                    if (cached == null) {
                        _uiState.value = _uiState.value.copy(
                            isLoading = false,
                            error = "Failed to load folder"
                        )
                    } else {
                        _uiState.value = _uiState.value.copy(isLoading = false)
                    }
                }
            }
        }
    }

    fun navigateToFolder(folder: Folder) {
        folderStack.addLast(_uiState.value.currentFolderId to _uiState.value.currentFolderName)
        loadContent(folder.id, folder.name)
    }

    fun navigateBack(): Boolean {
        if (folderStack.isEmpty()) return false
        val (prevId, prevName) = folderStack.removeLast()
        loadContent(prevId, prevName)
        return true
    }

    fun refresh() {
        loadContent(_uiState.value.currentFolderId, _uiState.value.currentFolderName, refreshing = true)
        // Guarantee the spinner clears: previously isRefreshing was bound to
        // isLoading, which is false during a cached-root refresh (indicator
        // froze at the top) and stayed true forever if any fetch threw
        // instead of returning a Result failure. Completion handler fires
        // on success, failure AND cancellation; the identity check stops a
        // superseded job from clearing the newer load's flags.
        val job = loadJob ?: return
        job.invokeOnCompletion { cause ->
            if (loadJob === job) {
                val cleared = _uiState.value.copy(isLoading = false, isRefreshing = false)
                _uiState.value =
                    if (cause != null && cause !is kotlinx.coroutines.CancellationException &&
                        cleared.folders.isEmpty() && cleared.files.isEmpty()
                    ) {
                        cleared.copy(error = cleared.error ?: "Failed to load content")
                    } else {
                        cleared
                    }
            }
        }
    }

    suspend fun loadFolderTree(): List<FolderWithChildren> =
        foldersRepository.getFolderTree().getOrNull() ?: emptyList()

    // Selection management
    fun toggleSelection(id: Int, isFolder: Boolean) {
        val currentState = _uiState.value
        if (isFolder) {
            val newSelected = if (currentState.selectedFolderIds.contains(id)) {
                currentState.selectedFolderIds - id
            } else {
                currentState.selectedFolderIds + id
            }
            _uiState.value = currentState.copy(selectedFolderIds = newSelected)
        } else {
            val newSelected = if (currentState.selectedFileIds.contains(id)) {
                currentState.selectedFileIds - id
            } else {
                currentState.selectedFileIds + id
            }
            _uiState.value = currentState.copy(selectedFileIds = newSelected)
        }
    }

    fun clearSelection() {
        _uiState.value = _uiState.value.copy(
            selectedFileIds = emptySet(),
            selectedFolderIds = emptySet()
        )
    }

    fun deleteSelected() {
        val currentState = _uiState.value
        viewModelScope.launch {
            // Delete folders first
            currentState.selectedFolderIds.forEach { id ->
                foldersRepository.deleteFolder(id)
            }
            // Delete files
            currentState.selectedFileIds.forEach { id ->
                filesRepository.deleteFile(id)
            }
            clearSelection()
            refresh()
        }
    }

    fun moveSelected(targetFolderId: Int?) {
        val currentState = _uiState.value
        viewModelScope.launch {
            // Move folders
            currentState.selectedFolderIds.forEach { id ->
                foldersRepository.updateFolder(id, parentId = targetFolderId)
            }
            // Move files
            currentState.selectedFileIds.forEach { id ->
                filesRepository.updateFile(id, folderId = targetFolderId)
            }
            clearSelection()
            refresh()
        }
    }
    
    // File Operations
    fun deleteFile(file: FileItem) {
        viewModelScope.launch {
            filesRepository.deleteFile(file.id)
            refresh()
        }
    }
    
     fun deleteFolder(folder: Folder) {
        viewModelScope.launch {
            foldersRepository.deleteFolder(folder.id)
            refresh()
        }
    }
    
    fun createFolder(name: String) {
         viewModelScope.launch {
            foldersRepository.createFolder(name, _uiState.value.currentFolderId)
            refresh()
        }
    }
    
    fun renameFile(file: FileItem, newName: String) {
         viewModelScope.launch {
            filesRepository.updateFile(file.id, name = newName)
            refresh()
        }
    }
    
    fun moveFile(file: FileItem, targetFolderId: Int?) {
        viewModelScope.launch {
            filesRepository.updateFile(file.id, folderId = targetFolderId)
            refresh()
        }
    }

    fun moveFolder(folder: Folder, targetFolderId: Int?) {
        viewModelScope.launch {
            foldersRepository.updateFolder(folder.id, parentId = targetFolderId)
            refresh()
        }
    }

    fun downloadFile(file: FileItem) {
        viewModelScope.launch {
            val serverUrl = settingsRepository.getServerUrl()
            val url = "$serverUrl/api/stream/${file.id}"
            fileDownloader.enqueue(file.id, file.fileName, url, file.mimeType)
        }
    }
    
    fun logout(onComplete: () -> Unit) {
        viewModelScope.launch {
            // Use logout() (not clearAuth()) so the server-side token is
            // revoked too. clearAuth() only wipes local state, leaving the
            // refresh token valid on the server after the user logs out.
            // Navigate only AFTER it completes: the ViewModel is cleared when
            // we leave this screen, which would cancel the in-flight request.
            authRepository.logout()
            onComplete()
        }
    }

    fun openInExternalPlayer(file: FileItem) {
        viewModelScope.launch {
            val serverUrl = settingsRepository.getServerUrl()
            val publicLinkResult = filesRepository.getPublicLink(file.id, serverUrl)
            val streamUrl = publicLinkResult.getOrElse {
                val token = authRepository.getAccessToken()
                if (token != null) {
                    "$serverUrl/api/stream/${file.id}?token=$token"
                } else {
                    "$serverUrl/api/stream/${file.id}"
                }
            }
            
            try {
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(Uri.parse(streamUrl), "video/*")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
            } catch (e: Exception) {
                Toast.makeText(context, "No external player found", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun copyPublicLink(file: FileItem) {
        viewModelScope.launch {
            val serverUrl = settingsRepository.getServerUrl()
            val publicLinkResult = filesRepository.getPublicLink(file.id, serverUrl)
            
            publicLinkResult.onSuccess { url ->
                copyToClipboard("Public Link", url)
                Toast.makeText(context, "Public link copied to clipboard", Toast.LENGTH_SHORT).show()
            }.onFailure {
                Toast.makeText(context, "Failed to generate public link", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun revokePublicLink(file: FileItem) {
        viewModelScope.launch {
            filesRepository.revokeShare(file.id).onSuccess {
                Toast.makeText(context, "Public link revoked", Toast.LENGTH_SHORT).show()
                refresh()
            }.onFailure {
                Toast.makeText(context, "Failed to revoke public link", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun copyDownloadLink(file: FileItem) {
        viewModelScope.launch {
            val serverUrl = settingsRepository.getServerUrl()
            val token = authRepository.getAccessToken()
            val downloadUrl = if (token != null) {
                "$serverUrl/api/stream/${file.id}?token=$token"
            } else {
                "$serverUrl/api/stream/${file.id}"
            }
            copyToClipboard("Download Link", downloadUrl)
            Toast.makeText(context, "Download link copied to clipboard", Toast.LENGTH_SHORT).show()
        }
    }

    private fun copyToClipboard(label: String, text: String) {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = ClipData.newPlainText(label, text)
        clipboard.setPrimaryClip(clip)
    }
}
