package com.aruvi.tir.ui.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.aruvi.tir.data.model.FileItem
import com.aruvi.tir.data.model.Folder
import com.aruvi.tir.data.model.TVBrowseResponse
import com.aruvi.tir.data.repository.FilesRepository
import com.aruvi.tir.data.repository.FoldersRepository
import com.aruvi.tir.data.repository.SettingsRepository
import com.aruvi.tir.ui.components.toUserFriendlyMessage
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Home screen UI state.
 */
data class HomeUiState(
    val isLoading: Boolean = true,
    val continueWatching: List<FileItem> = emptyList(),
    val recentFiles: List<FileItem> = emptyList(),
    val folders: List<Folder> = emptyList(),
    val serverUrl: String = "",
    val error: String? = null
)

/**
 * ViewModel for the home screen.
 */
@HiltViewModel
class HomeViewModel @Inject constructor(
    private val filesRepository: FilesRepository,
    private val foldersRepository: FoldersRepository,
    private val settingsRepository: SettingsRepository
) : ViewModel() {

    private val _uiState = MutableStateFlow(HomeUiState())
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    private var autoRefreshJob: Job? = null
    private var lastBrowse: TVBrowseResponse? = null
    private var lastRevision: String? = null

    init {
        loadHomeData()
    }

    companion object {
        private const val AUTO_REFRESH_INTERVAL_MS = 10_000L
    }

    /**
     * Load all data for the home screen.
     */
    fun loadHomeData() {
        viewModelScope.launch {
            // Paint the last successful payload immediately (memory/disk); the
            // network refresh below then updates it silently. Cold starts used
            // to sit on a full-screen spinner for a full round-trip.
            val cached = filesRepository.getCachedTVBrowse()
            if (cached != null) {
                lastBrowse = cached
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    continueWatching = cached.continueWatching,
                    recentFiles = cached.recentFiles,
                    folders = cached.folders,
                    error = null
                )
            } else {
                _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            }

            val serverUrl = settingsRepository.getServerUrl()
            _uiState.value = _uiState.value.copy(serverUrl = serverUrl)

            // Try to load TV browse data (combined endpoint)
            val browseResult = filesRepository.getTVBrowse()
            
            browseResult.fold(
                onSuccess = { browse ->
                    lastBrowse = browse
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        continueWatching = browse.continueWatching,
                        recentFiles = browse.recentFiles,
                        folders = browse.folders,
                        error = null
                    )
                },
                onFailure = { e ->
                    if (cached == null) {
                        lastBrowse = null
                        _uiState.value = _uiState.value.copy(
                            error = e.toUserFriendlyMessage()
                        )
                        // Fallback to individual calls if TV browse fails
                        loadDataFallback()
                    }
                    // With cached content on screen, a failed background
                    // refresh must not replace it with an error screen.
                }
            )
        }
    }

    /**
     * Fallback when TV browse endpoint is not available.
     */
    private suspend fun loadDataFallback() {
        // Load continue watching
        val continueResult = filesRepository.getContinueWatching()
        val continueWatching = continueResult.getOrDefault(emptyList())

        // Load recent files
        val recentResult = filesRepository.getRecentFiles(20)
        val recentFiles = recentResult.getOrDefault(emptyList())

        // Load folders
        val foldersResult = foldersRepository.getFolders()
        val folders = foldersResult.getOrDefault(emptyList())

        _uiState.value = _uiState.value.copy(
            isLoading = false,
            continueWatching = continueWatching,
            recentFiles = recentFiles,
            folders = folders,
            error = if (recentFiles.isEmpty() && folders.isEmpty()) {
                "Failed to load content"
            } else null
        )
    }

    /**
     * Refresh home data.
     */
    fun refresh() {
        loadHomeData()
    }

    /**
     * Start polling for background content updates while the screen is visible.
     */
    fun startAutoRefresh() {
        stopAutoRefresh()
        autoRefreshJob = viewModelScope.launch {
            // Only poll immediately if a browse already completed (lastBrowse != null).
            // While the initial load is in flight, lastBrowse is still null, so the
            // immediate poll is skipped to avoid a duplicate /tv/browse request
            // racing loadHomeData(); the periodic loop picks up after the delay.
            if (lastBrowse != null) {
                checkForUpdates()
            }
            while (isActive) {
                delay(AUTO_REFRESH_INTERVAL_MS)
                checkForUpdates()
            }
        }
    }

    /**
     * Stop the auto-refresh polling loop.
     */
    fun stopAutoRefresh() {
        autoRefreshJob?.cancel()
        autoRefreshJob = null
    }

    /**
     * Poll the backend and refresh the home data if it changed.
     *
     * Polls the lightweight /api/tv/revision endpoint (three timestamps) and
     * only refetches the full browse payload when the revision actually
     * changed — a 10s full-payload poll cost battery/bandwidth on TVs for
     * nothing in the common no-change case. If the revision endpoint is
     * unavailable (older server), falls back to the old full-payload poll.
     * Background polls silently recover the UI from error/empty states: a
     * successful poll clears the error and shows the latest content without
     * touching the loading indicator mid-flight.
     */
    private suspend fun checkForUpdates() {
        val revision = filesRepository.getTVRevision().getOrNull()
        var pendingFingerprint: String? = null
        if (revision != null) {
            val fingerprint = "${revision.filesCreatedAt}|${revision.filesUpdatedAt}|${revision.foldersUpdatedAt}"
            if (fingerprint == lastRevision) return
            // Committed only AFTER a successful browse below — if this fetch
            // fails, the next poll must still see the change and retry.
            pendingFingerprint = fingerprint
        }
        filesRepository.getTVBrowse().fold(
            onSuccess = { browse ->
                pendingFingerprint?.let { lastRevision = it }
                if (browse != lastBrowse) {
                    _uiState.value = _uiState.value.copy(
                        isLoading = false,
                        continueWatching = browse.continueWatching,
                        recentFiles = browse.recentFiles,
                        folders = browse.folders,
                        error = null
                    )
                    lastBrowse = browse
                }
            },
            onFailure = {
                // Silent: background polls must not disrupt the current UI.
            }
        )
    }

    override fun onCleared() {
        stopAutoRefresh()
        super.onCleared()
    }
}
