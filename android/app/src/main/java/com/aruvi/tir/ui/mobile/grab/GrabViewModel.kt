package com.aruvi.tir.ui.mobile.grab

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.aruvi.tir.data.api.TelePlayApi
import com.aruvi.tir.data.model.GrabSearchRequest
import com.aruvi.tir.data.model.GrabSearchResult
import com.aruvi.tir.data.model.GrabSelectRequest
import com.aruvi.tir.data.model.GrabSelectResponse
import com.aruvi.tir.data.repository.SettingsRepository
import com.aruvi.tir.download.FileDownloader
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

data class GrabUiState(
    val query: String = "",
    val isSearching: Boolean = false,
    val results: List<GrabSearchResult> = emptyList(),
    val hasSearched: Boolean = false,
    val error: String? = null,
    val grabbingIdx: Int = -1,
    val grabResult: GrabSelectResponse? = null,
    val serverUrl: String = "",
)

@HiltViewModel
class GrabViewModel @Inject constructor(
private val api: TelePlayApi,
private val settingsRepository: SettingsRepository,
private val downloader: FileDownloader,
) : ViewModel() {

    private val _state = MutableStateFlow(GrabUiState())
    val state: StateFlow<GrabUiState> = _state.asStateFlow()
    private var searchJob: Job? = null
    private var grabJob: Job? = null
    // The query the visible results belong to. Using the live text field value
    // when the user taps a result could send a DIFFERENT query than the one
    // those rows came from (user edited the box after searching), grabbing the
    // wrong movie or failing the name check server-side.
    private var resultsQuery: String = ""

    init { loadServerUrl() }

    private fun loadServerUrl() {
        viewModelScope.launch {
            _state.value = _state.value.copy(serverUrl = settingsRepository.getServerUrl())
        }
    }

fun onQueryChange(q: String) {
    _state.value = _state.value.copy(query = q, grabResult = null)
    if (q.length < 2) {
        searchJob?.cancel()
        _state.value = _state.value.copy(
            results = emptyList(),
            hasSearched = false,
            isSearching = false,
            error = null
        )
    }
}

fun search() {
    val q = _state.value.query
    if (q.length < 2) return
    searchJob?.cancel()
    searchJob = viewModelScope.launch {
        _state.value = _state.value.copy(isSearching = true, error = null)
        try {
            val resp = api.grabSearch(GrabSearchRequest(query = q))
            if (resp.isSuccessful) {
                val body = resp.body()
                if (body != null) {
                    resultsQuery = q
                    _state.value = _state.value.copy(
                        results = body.results, isSearching = false, hasSearched = true
                    )
                } else {
                    _state.value = _state.value.copy(
                        error = "Empty response from server", isSearching = false, hasSearched = true
                    )
                }
            } else {
                val detail = try {
                    val body = resp.errorBody()?.string().orEmpty()
                    org.json.JSONObject(body).optString("detail").ifBlank { null }
                } catch (e: Exception) {
                    null
                }
                _state.value = _state.value.copy(
                    error = detail ?: "Search failed (${resp.code()})", isSearching = false, hasSearched = true
                )
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.value = _state.value.copy(
                error = e.message ?: "Network error", isSearching = false, hasSearched = true
            )
        }
    }
}

    fun grabItem(item: GrabSearchResult) {
        // Never cancel-and-restart: cancelling the HTTP call does NOT stop the
        // server-side grab (it keeps occupying an Ivy slot, forwards to the
        // storage channel and inserts a DB row). Ignore taps while in flight.
        if (grabJob?.isActive == true) return
        val idx = item.row * 100 + item.col + (item.msgId % 1000) * 100000
        _state.value = _state.value.copy(grabbingIdx = idx, grabResult = null)
        grabJob = viewModelScope.launch {
            try {
                // One automatic retry on transient 502s: the grab bot's menu
                // navigation races (stale menu message, page re-render) are
                // common and a fresh attempt usually succeeds immediately.
                var resp = api.grabSelect(GrabSelectRequest(
                    query = resultsQuery.ifBlank { _state.value.query },
                    row = item.row,
                    col = item.col,
                    msgId = item.msgId,
                    fileName = item.fileName,
                    depth = item.depth,
                    groupUsername = item.groupUsername,
                ))
                if (resp.code() == 502 || resp.code() == 503) {
                    kotlinx.coroutines.delay(2500)
                    resp = api.grabSelect(GrabSelectRequest(
                        query = resultsQuery.ifBlank { _state.value.query },
                        row = item.row,
                        col = item.col,
                        msgId = item.msgId,
                        fileName = item.fileName,
                        depth = item.depth,
                        groupUsername = item.groupUsername,
                    ))
                }
                if (resp.isSuccessful) {
                    val body = resp.body()
                    if (body != null) {
                        _state.value = _state.value.copy(grabResult = body, grabbingIdx = -1)
                    } else {
                        _state.value = _state.value.copy(error = "Empty response from server", grabbingIdx = -1)
                    }
                } else {
                    // Surface the server's detail (e.g. pending channel
                    // approval) instead of a bare status code.
                    val detail = try {
                        val body = resp.errorBody()?.string().orEmpty()
                        org.json.JSONObject(body).optString("detail").ifBlank { null }
                    } catch (e: Exception) {
                        null
                    }
                    _state.value = _state.value.copy(
                        error = detail ?: "Grab failed (${resp.code()})",
                        grabbingIdx = -1
                    )
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.value = _state.value.copy(error = e.message ?: "Network error", grabbingIdx = -1)
            }
        }
    }

fun clearGrabResult() { _state.value = _state.value.copy(grabResult = null) }
fun clearError() { _state.value = _state.value.copy(error = null) }

fun download(result: GrabSelectResponse) {
    // The backend normally returns an absolute URL, but tolerate a relative
    // path so a config change can't make OkHttp fail with "no host".
    val url = if (result.streamUrl.startsWith("/")) {
        _state.value.serverUrl.trimEnd('/') + result.streamUrl
    } else {
        result.streamUrl
    }
    downloader.enqueue(result.id ?: 0, result.name, url, "video/*")
}

}
