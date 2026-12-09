package com.aruvi.tir.data.repository

import com.aruvi.tir.data.api.TelePlayApi
import com.aruvi.tir.data.model.*
import com.google.gson.reflect.TypeToken
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/**
 * A watch-progress save that has not been accepted by the server yet.
 * Persisted (via ResponseStore) BEFORE the network call and removed only
 * on success, so a power cut / dropped connection mid-save keeps the last
 * position queued for the next launch instead of losing it. [clientTs] is
 * the epoch-ms the save was generated at; it is resent verbatim on flush
 * so the server can reject it if a newer save already landed.
 */
data class PendingWatchProgress(
    val fileId: Int,
    val position: Int,
    val duration: Int?,
    val completed: Boolean,
    val clientTs: Long
)

/** Last successfully loaded mobile home root, cached for instant cold start. */
data class MobileRootSnapshot(
    val folders: List<Folder> = emptyList(),
    val files: List<FileItem> = emptyList(),
    val continueWatching: List<FileItem> = emptyList(),
    val recentFiles: List<FileItem> = emptyList()
)

/**
 * Repository for file operations.
 */
@Singleton
class FilesRepository @Inject constructor(
    private val api: TelePlayApi,
    private val responseStore: ResponseStore
) {

    private val browseType = object : TypeToken<TVBrowseResponse>() {}.type
    private val rootType = object : TypeToken<MobileRootSnapshot>() {}.type

    /**
     * Small in-memory cache of individual files. The TV flow fetches the same
     * file on the Details screen and again on the Player screen; serving the
     * second lookup from memory removes a full network round-trip before
     * playback starts. Entries are invalidated on update/delete.
     */
    private val fileCache = ConcurrentHashMap<Int, FileItem>()

    /** Returns a previously loaded file, if still cached. */
    fun getCachedFile(fileId: Int): FileItem? = fileCache[fileId]

    /**
     * Seed the per-file cache from any listing payload (folder contents, home
     * root). Mobile plays straight from a grid with no Details screen, so
     * without this the player would re-fetch a file it was just shown.
     */
    fun primeFileCache(files: Collection<FileItem>) {
        for (file in files) fileCache[file.id] = file
    }

    /**
     * Watch progress learned from a listing (/continue, /recent, TV browse).
     * The player would otherwise make a /watch-progress round-trip before it
     * can seek to the resume point — on mobile that is one of the few calls
     * left on the critical path to first frame.
     */
    private val progressCache = ConcurrentHashMap<Int, WatchProgress>()

    fun primeWatchProgress(files: Collection<FileItem>) {
        for (file in files) {
            val position = file.watchProgress ?: continue
            if (position <= 0) continue
            progressCache[file.id] = WatchProgress(
                id = 0,
                userId = 0,
                fileId = file.id,
                position = position,
                duration = file.duration?.toInt(),
                completed = false
            )
        }
    }

    /**
     * Get paginated list of files.
     */
    suspend fun getFiles(
        folderId: Int? = null,
        page: Int = 1,
        perPage: Int = 20,
        fileType: String? = null
    ): Result<PaginatedResponse<FileItem>> {
        return try {
            val response = api.getFiles(folderId, page, perPage, fileType, includeAll = true)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    Result.success(body)
                } else {
                    Result.failure(Exception("Empty response from server"))
                }
            } else {
                Result.failure(Exception("Failed to fetch files: ${response.code()}"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get a single file by ID.
     */
    suspend fun getFile(fileId: Int): Result<FileItem> {
        fileCache[fileId]?.let { return Result.success(it) }
        return try {
            val response = api.getFile(fileId)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    fileCache[fileId] = body
                    Result.success(body)
                } else {
                    Result.failure(Exception("Empty response from server"))
                }
            } else {
                Result.failure(Exception("File not found"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Search files by name.
     */
    suspend fun searchFiles(query: String, limit: Int = 50): Result<List<FileItem>> {
        return try {
            val response = api.searchFiles(query, limit)
            if (response.isSuccessful) {
                Result.success(response.body()?.items ?: emptyList())
            } else {
                Result.failure(Exception("Search failed: ${response.code()}"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Rename or move a file.
     */
    suspend fun updateFile(fileId: Int, name: String? = null, folderId: Int? = null): Result<FileItem> {
        return try {
            val update = FileUpdate(fileName = name, folderId = folderId)
            val response = api.updateFile(fileId, update)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    fileCache[fileId] = body
                    Result.success(body)
                } else {
                    Result.failure(Exception("Empty response from server"))
                }
            } else {
                Result.failure(Exception("Failed to update file"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Delete a file.
     */
    suspend fun deleteFile(fileId: Int): Result<Unit> {
        return try {
            val response = api.deleteFile(fileId)
            if (response.isSuccessful) {
                fileCache.remove(fileId)
                Result.success(Unit)
            } else {
                Result.failure(Exception("Failed to delete file"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    // ---- Pending (unsent) watch-progress saves ----------------------------

    private val pendingType = object : TypeToken<List<PendingWatchProgress>>() {}.type
    private val pendingLock = Any()

    private fun readPending(): MutableMap<Int, PendingWatchProgress> =
        responseStore.read<List<PendingWatchProgress>>(PENDING_PROGRESS_KEY, pendingType)
            ?.associateBy { it.fileId }?.toMutableMap() ?: mutableMapOf()

    private fun writePendingLocked(map: Map<Int, PendingWatchProgress>) {
        if (map.isEmpty()) responseStore.remove(PENDING_PROGRESS_KEY)
        else responseStore.write(PENDING_PROGRESS_KEY, map.values.toList())
    }

    private fun queuePending(pending: PendingWatchProgress) {
        synchronized(pendingLock) {
            val map = readPending()
            map[pending.fileId] = pending
            writePendingLocked(map)
        }
    }

    private fun clearPending(fileId: Int, clientTs: Long) {
        synchronized(pendingLock) {
            val map = readPending()
            // A newer save replaced this entry while this one was in flight.
            if (map[fileId]?.clientTs != clientTs) return
            map.remove(fileId)
            writePendingLocked(map)
        }
    }

    private fun pendingFor(fileId: Int): PendingWatchProgress? =
        synchronized(pendingLock) { readPending()[fileId] }

    /**
     * Deliver a queued save with its ORIGINAL clientTs, clearing the queue
     * entry only on success (and only if it is still the queued entry).
     */
    private suspend fun postPending(pending: PendingWatchProgress): Result<WatchProgress> {
        return try {
            val update = WatchProgressUpdate(
                pending.position, pending.duration, pending.completed, pending.clientTs
            )
            val response = api.updateWatchProgress(pending.fileId, update)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    if (pending.completed) progressCache.remove(pending.fileId)
                    else progressCache[pending.fileId] = body
                    clearPending(pending.fileId, pending.clientTs)
                    Result.success(body)
                } else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to update progress: ${response.code()}"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Retry every queued save, oldest first. Stops at the first failure
     * (still offline) except a 404, whose entry can never land (file gone).
     */
    suspend fun flushPendingWatchProgress() {
        val snapshot = synchronized(pendingLock) { readPending().values.toList() }
            .sortedBy { it.clientTs }
        for (pending in snapshot) {
            val result = postPending(pending)
            if (result.isFailure) {
                if (result.exceptionOrNull()?.message?.contains("404") == true) {
                    clearPending(pending.fileId, pending.clientTs)
                    continue
                }
                break
            }
        }
    }

    /**
     * Get watch progress for a file.
     */
    suspend fun getWatchProgress(fileId: Int): Result<WatchProgress?> {
        // An unsent queued save is newer than any cache/server value we
        // could fetch. Try to flush it now; if the network is still down,
        // resume from the queued position rather than the stale one.
        pendingFor(fileId)?.let { pending ->
            val flushed = postPending(pending)
            flushed.onSuccess { return Result.success(it) }
            return Result.success(
                WatchProgress(
                    id = 0,
                    userId = 0,
                    fileId = fileId,
                    position = pending.position,
                    duration = pending.duration,
                    completed = pending.completed
                )
            )
        }
        progressCache[fileId]?.let { return Result.success(it) }
        return try {
            val response = api.getWatchProgress(fileId)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) progressCache[fileId] = body else progressCache.remove(fileId)
                Result.success(body)
            } else if (response.code() == 404) {
                progressCache.remove(fileId)
                Result.success(null)
            } else {
                Result.failure(Exception("Failed to get progress"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Update watch progress for a file.
     */
    suspend fun updateWatchProgress(
        fileId: Int,
        position: Int,
        duration: Int?,
        completed: Boolean = false,
        clientTs: Long = System.currentTimeMillis()
    ): Result<WatchProgress> {
        // Write-ahead: persist before the network call so a power cut or
        // disconnect mid-save (or a failed save the caller discards) keeps
        // the position queued for flush on the next launch.
        val pending = PendingWatchProgress(fileId, position, duration, completed, clientTs)
        queuePending(pending)
        return postPending(pending)
    }

    /**
     * Last successful TV browse payload, served instantly on cold start while
     * a fresh copy is fetched in the background.
     */
    fun getCachedTVBrowse(): TVBrowseResponse? = responseStore.read(TV_BROWSE_KEY, browseType)

    /** Last successful mobile root payload, for instant cold start. */
    fun getCachedRoot(): MobileRootSnapshot? = responseStore.read(MOBILE_ROOT_KEY, rootType)

    fun cacheRoot(snapshot: MobileRootSnapshot) {
        responseStore.write(MOBILE_ROOT_KEY, snapshot)
    }

    /**
     * Get TV browse data (continue watching, recent, folders).
     */
    suspend fun getTVBrowse(): Result<TVBrowseResponse> {
        return try {
            val response = api.getTVBrowse()
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    responseStore.write(TV_BROWSE_KEY, body)
                    Result.success(body)
                } else {
                    Result.failure(Exception("Empty response from server"))
                }
            } else {
                Result.failure(Exception("Failed to load home data"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Lightweight revision snapshot — poll this instead of the full browse
     * payload; refetch browse only when it changes.
     */
    suspend fun getTVRevision(): Result<TVRevisionResponse> {
        return try {
            val response = api.getTVRevision()
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to load revision"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get continue watching list.
     */
    suspend fun getContinueWatching(): Result<List<FileItem>> {
        return try {
            val response = api.getContinueWatching()
            if (response.isSuccessful) {
                Result.success(response.body() ?: emptyList())
            } else {
                Result.failure(Exception("Failed to load continue watching"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get recently added files.
     */
    suspend fun getRecentFiles(limit: Int = 20): Result<List<FileItem>> {
        return try {
            val response = api.getRecentFiles(limit)
            if (response.isSuccessful) {
                Result.success(response.body() ?: emptyList())
            } else {
                Result.failure(Exception("Failed to load recent files"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Search for TV.
     */
    suspend fun searchTV(query: String): Result<SearchResponse> {
        return try {
            val response = api.searchTV(query)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Search failed"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Build streaming URL for a file.
     */
    fun getStreamUrl(fileId: Int, serverUrl: String): String {
        return "${serverUrl.trimEnd('/')}/api/stream/$fileId"
    }

    /**
     * Get a public streaming URL for a file.
     * This triggers the backend to generate a public hash if it doesn't exist.
     */
    suspend fun getPublicLink(fileId: Int, serverUrl: String): Result<String> {
        return try {
            val response = api.shareFile(fileId)
            if (response.isSuccessful) {
                val file = response.body()
                if (file?.publicHash != null) {
                    Result.success("${serverUrl.trimEnd('/')}/api/stream/s/${file.publicHash}")
                } else {
                    Result.failure(Exception("Failed to generate public hash"))
                }
            } else {
                Result.failure(Exception("Failed to share file: ${response.code()}"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Revoke a public link for a file.
     */
    suspend fun revokeShare(fileId: Int): Result<FileItem> {
        return try {
            val response = api.revokeShare(fileId)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to revoke share"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Build thumbnail URL for a file.
     */
    fun getThumbnailUrl(fileId: Int, serverUrl: String): String {
        return "${serverUrl.trimEnd('/')}/api/stream/$fileId/thumbnail"
    }

    private companion object {
        const val TV_BROWSE_KEY = "tv_browse"
        const val MOBILE_ROOT_KEY = "mobile_root"
        const val PENDING_PROGRESS_KEY = "pending_watch_progress"
    }
}
