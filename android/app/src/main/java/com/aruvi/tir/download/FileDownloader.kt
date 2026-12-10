package com.aruvi.tir.download

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.aruvi.tir.service.DownloadService
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import org.json.JSONArray
import org.json.JSONObject
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.coroutineContext

/** Transient transport failure - safe to retry with a Range resume from the partial file. */
private class DownloadRetryableException(message: String) : Exception(message)

/**
 * Status for each download task.
 */
enum class DownloadStatus {
    PENDING,
    RUNNING,
    PAUSED,
    COMPLETED,
    FAILED,
    CANCELLED
}

/**
 * Represents one download task with its current state.
 */
data class DownloadTask(
    val id: Long,
    val fileId: Int,
    val fileName: String,
    val url: String,
    val mimeType: String? = null,
    val status: DownloadStatus = DownloadStatus.PENDING,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = -1L,
    val speed: Long = 0L, // bytes per second
    val error: String? = null,
    val localPath: String? = null
)

private const val PREFS_NAME = "aruvi_downloads"
private const val PREFS_KEY = "tasks_json_v1"

/**
 * Custom file downloader that supports true pause/resume using HTTP Range headers.
 *
 * Uses OkHttp for HTTP requests and RandomAccessFile for writing at specific offsets.
 * Downloads are saved to the device's public Downloads directory via MediaStore on
 * API 29+ (scoped storage) and via the raw public Downloads path on API 28 and below.
 */
class FileDownloader(
    private val context: Context,
    private val okHttpClient: OkHttpClient,
    private val scope: CoroutineScope
) {
    private val _tasks = MutableStateFlow<Map<Long, DownloadTask>>(emptyMap())
    val tasks: StateFlow<Map<Long, DownloadTask>> = _tasks.asStateFlow()

    private val activeJobs = ConcurrentHashMap<Long, Job>()
    private val nextId = AtomicLong(1L)

    // Speed tracking
    private val lastBytesMap = ConcurrentHashMap<Long, Long>()
    private val lastTimeMap = ConcurrentHashMap<Long, Long>()

    // Retry policy for transient network failures (flaky mobile data).
    // Each attempt resumes from the partial file via a Range header.
    private val maxAttempts = 10
    private val retryDelayMs = 5_000L

    // Persisted task list: completed downloads used to vanish from the
    // Downloads tab after any process death (the map was memory-only).
    // Restored RUNNING/PENDING tasks come back PAUSED (byte counts are
    // re-derived from the partial file on resume); COMPLETED/FAILED persist
    // as-is. Saves trigger on status/localPath/total changes only (the
    // signature below excludes progress/speed churn).
    init {
        try {
            val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(PREFS_KEY, null)
            if (!raw.isNullOrEmpty()) {
                val arr = JSONArray(raw)
                val restored = mutableMapOf<Long, DownloadTask>()
                var maxId = 0L
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    val statusName = o.optString("status", "PAUSED")
                    if (statusName == DownloadStatus.CANCELLED.name) continue
                    val parsed = try {
                        DownloadStatus.valueOf(statusName)
                    } catch (_: Exception) {
                        DownloadStatus.PAUSED
                    }
                    val status = when (parsed) {
                        DownloadStatus.RUNNING, DownloadStatus.PENDING -> DownloadStatus.PAUSED
                        else -> parsed
                    }
                    val task = DownloadTask(
                        id = o.optLong("id"),
                        fileId = o.optInt("fileId"),
                        fileName = o.optString("fileName"),
                        url = o.optString("url"),
                        mimeType = if (o.has("mimeType")) o.optString("mimeType") else null,
                        status = status,
                        downloadedBytes = o.optLong("downloadedBytes"),
                        totalBytes = o.optLong("totalBytes", -1L),
                        speed = 0L,
                        error = if (o.has("error")) o.optString("error") else null,
                        localPath = if (o.has("localPath")) o.optString("localPath") else null
                    )
                    if (task.id > 0 && task.url.isNotEmpty()) {
                        restored[task.id] = task
                        if (task.id > maxId) maxId = task.id
                    }
                }
                if (restored.isNotEmpty()) {
                    _tasks.value = restored
                    nextId.set(maxId + 1)
                }
            }
        } catch (_: Exception) {
        }
        scope.launch(Dispatchers.IO) {
            _tasks.map { tasks ->
                tasks.values.sortedBy { it.id }.joinToString("|") {
                    "${it.id}:${it.status}:${it.localPath}:${it.totalBytes}"
                }
            }.distinctUntilChanged().collect { saveTasks() }
        }
    }

    private fun saveTasks() {
        try {
            val arr = JSONArray()
            for (t in _tasks.value.values) {
                val o = JSONObject()
                o.put("id", t.id)
                o.put("fileId", t.fileId)
                o.put("fileName", t.fileName)
                o.put("url", t.url)
                if (t.mimeType != null) o.put("mimeType", t.mimeType)
                o.put("status", t.status.name)
                o.put("downloadedBytes", t.downloadedBytes)
                o.put("totalBytes", t.totalBytes)
                if (t.localPath != null) o.put("localPath", t.localPath)
                if (t.error != null) o.put("error", t.error)
                arr.put(o)
            }
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().putString(PREFS_KEY, arr.toString()).commit()
        } catch (_: Exception) {
        }
    }

    /**
     * Enqueue a new download. Returns the download task ID.
     */
    fun enqueue(fileId: Int, fileName: String, url: String, mimeType: String? = null): Long {
        // Double-taps (and the same file offered from several screens) must
        // not create two writers for one destination name: the second
        // MediaStore row shadows the first and both stream the whole file.
        if (fileId > 0) {
            _tasks.value.values.firstOrNull {
                it.fileId == fileId && it.url == url &&
                    (it.status == DownloadStatus.PENDING || it.status == DownloadStatus.RUNNING)
            }?.let { return it.id }
        }
        val id = nextId.getAndIncrement()

        // Register the task immediately so the UI sees it; the MediaStore
        // insert (a provider round-trip) happens off the caller thread —
        // enqueue() is invoked from Main via ViewModelScope.launch.
        val task = DownloadTask(
            id = id,
            fileId = fileId,
            fileName = fileName,
            url = url,
            mimeType = mimeType,
            status = DownloadStatus.PENDING,
            localPath = null
        )
        addTask(task)

        scope.launch(Dispatchers.IO) {
            // Create the destination AFTER the task is registered, but do not
            // resurrect a task the user already paused/cancelled in the gap.
            val destination = createDestination(fileName, mimeType)
            val live = _tasks.value[task.id]
            if (live == null) {
                // Cancelled before the destination existed — clean it up so no
                // orphaned MediaStore row/partial file is left behind.
                try { deleteDestination(task.copy(localPath = destination)) } catch (_: Exception) {}
                return@launch
            }
            updateTask(live.copy(localPath = destination))
            // Paused: keep the reserved destination so resume() can write to it,
            // but do NOT start the download.
            val current = _tasks.value[task.id]
            if (current == null) {
                // Cancelled in the window above — clean up the just-created row.
                try { deleteDestination(live.copy(localPath = destination)) } catch (_: Exception) {}
                return@launch
            }
            if (current.status != DownloadStatus.PENDING) return@launch
            // Start foreground service to keep downloads alive in background
            try { DownloadService.start(context) } catch (_: Exception) {}
            startDownload(current)
        }

        return id
    }

    /**
     * Reserve a destination for the download. On API 29+ a MediaStore.Downloads row is
     * created (scoped storage forbids raw writes to public Downloads); below that the
     * legacy raw file path is used.
     */
    /**
     * Strip path separators / traversal from server-provided names so a
     * malicious `file_name` (`../`, absolute paths) cannot escape Downloads.
     */
    private fun sanitizeFileName(raw: String, fallback: String = "download"): String {
        var name = File(raw).name.trim().replace("/", "_").replace("\\", "_")
        while (name.contains("..")) name = name.replace("..", "_")
        if (name.isBlank()) name = fallback
        return name.take(180)
    }

    private fun createDestination(fileName: String, mimeType: String?): String {
        val safeName = sanitizeFileName(fileName)
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = context.contentResolver.insert(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI, values
            )
            if (uri != null) return uri.toString()
        }
        return legacyPath(safeName)
    }

    private fun legacyPath(fileName: String): String =
        File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), sanitizeFileName(fileName)).absolutePath

    private fun isContentUri(task: DownloadTask): Boolean =
        task.localPath?.startsWith("content://") == true

    /** Bytes already on disk for resume support, for either destination kind. */
    private fun existingBytes(task: DownloadTask): Long {
        return try {
            when {
                isContentUri(task) -> {
                    context.contentResolver
                        .openFileDescriptor(Uri.parse(task.localPath), "r")
                        ?.use { it.statSize } ?: 0L
                }
                else -> {
                    val path = task.localPath ?: return 0L
                    val file = File(path)
                    if (file.exists()) file.length() else 0L
                }
            }
        } catch (_: Exception) {
            0L // Stale/phantom MediaStore row or unreadable file - treat as fresh start
        }
    }

    /** Truncate the destination to [size] bytes (0 = restart from scratch). */
    private fun truncateDestination(task: DownloadTask, size: Long) {
        try {
            if (isContentUri(task)) {
                val uri = Uri.parse(task.localPath!!)
                if (size == 0L) {
                    context.contentResolver.openFileDescriptor(uri, "w")?.use { }
                } else {
                    context.contentResolver.openFileDescriptor(uri, "rw")?.use { pfd ->
                        java.io.FileOutputStream(pfd.fileDescriptor).channel.use { it.truncate(size) }
                    }
                }
            } else {
                val path = task.localPath ?: return
                val file = File(path)
                file.parentFile?.mkdirs()
                RandomAccessFile(file, "rw").use { it.setLength(size) }
            }
        } catch (_: Exception) {
        }
    }

    /** Delete the destination row/file, if any. */
    private fun deleteDestination(task: DownloadTask) {
        val path = task.localPath ?: return
        if (isContentUri(task)) {
            context.contentResolver.delete(Uri.parse(path), null, null)
        } else {
            val file = File(path)
            if (file.exists() && !file.delete()) {
                android.util.Log.w("FileDownloader", "Could not delete $path")
            }
        }
    }

    /**
     * Pause a running download.
     */
    fun pause(id: Long) {
        val task = _tasks.value[id] ?: return
        if (task.status != DownloadStatus.RUNNING && task.status != DownloadStatus.PENDING) return

        // Cancel the coroutine job - this stops the download loop
        activeJobs[id]?.cancel()
        activeJobs.remove(id)
        lastBytesMap.remove(id)
        lastTimeMap.remove(id)

        // Update status - the partial file remains on disk
        _tasks.update { tasks ->
            tasks[id]?.let { tasks + (id to it.copy(status = DownloadStatus.PAUSED, speed = 0L)) }
                ?: tasks
        }
    }

    /**
     * Resume a paused download from where it left off.
     */
    fun resume(id: Long) {
        val task = _tasks.value[id] ?: return
        if (task.status != DownloadStatus.PAUSED && task.status != DownloadStatus.FAILED) return

        // existingBytes() stats the partial file (disk / content provider) —
        // keep that off the main thread.
        scope.launch(Dispatchers.IO) {
            // Re-read the task inside the coroutine: the caller's snapshot may
            // be stale if progress/cancel changed it while we were dispatched.
            val current = _tasks.value[id] ?: return@launch
            if (current.status != DownloadStatus.PAUSED && current.status != DownloadStatus.FAILED) return@launch
            val existing = existingBytes(current)

            val updatedTask = current.copy(
                status = DownloadStatus.PENDING,
                downloadedBytes = existing,
                error = null
            )
            updateTask(updatedTask)
            startDownload(updatedTask)

            // Start foreground service to keep downloads alive in background
            try { DownloadService.start(context) } catch (_: Exception) {}
        }
    }

    /**
     * Cancel and remove a download, deleting any partial file.
     */
    fun cancel(id: Long) {
        activeJobs[id]?.cancel()
        activeJobs.remove(id)
        lastBytesMap.remove(id)
        lastTimeMap.remove(id)

        val task = _tasks.value[id]
        _tasks.update { it - id }

        // Delete the (possibly partial) file off the main thread
        if (task != null && task.status != DownloadStatus.COMPLETED) {
            scope.launch(Dispatchers.IO) { deleteDestination(task) }
        }
    }

    /**
     * Delete a completed download's file.
     */
    fun deleteFile(id: Long) {
        val task = _tasks.value[id] ?: return
        // Stop the transfer first: deleting the destination out from under a
        // live write leaves an orphaned/partial row and lets the loop thrash.
        activeJobs[id]?.cancel()
        activeJobs.remove(id)
        lastBytesMap.remove(id)
        lastTimeMap.remove(id)
        _tasks.update { it - id }
        scope.launch(Dispatchers.IO) { deleteDestination(task) }
    }

    /**
     * Start the actual download coroutine for a task. Transient network failures are
     * retried automatically - each attempt resumes from the partial file - so a flaky
     * connection keeps making progress instead of dying after a few MB.
     */
    private fun startDownload(task: DownloadTask) {
        val job = scope.launch(Dispatchers.IO) {
            try {
                var attempt = 0
                while (isActive) {
                    try {
                        attempt++
                        if (downloadAttempt(task)) break
                        // Permanent failure (already reported to the task) or the
                        // task/job is gone - stop trying.
                        return@launch
                    } catch (e: CancellationException) {
                        // Paused/cancelled by user - don't retry or mark FAILED
                        throw e
                    } catch (e: DownloadRetryableException) {
                        if (!isActive || attempt >= maxAttempts) {
                            if (isActive) {
                                updateTask(_tasks.value[task.id]?.copy(
                                    status = DownloadStatus.FAILED,
                                    error = e.message ?: "Download failed",
                                    speed = 0L
                                ) ?: return@launch)
                            }
                            return@launch
                        }
                        // Backoff, then resume from the partial file
                        delay(minOf(retryDelayMs * attempt, 30_000L))
                    } catch (e: Exception) {
                        updateTask(_tasks.value[task.id]?.copy(
                            status = DownloadStatus.FAILED,
                            error = e.message ?: "Download failed",
                            speed = 0L
                        ) ?: return@launch)
                        return@launch
                    }
                }
            } finally {
                // Remove only OUR job: after a quick pause()->resume() the map
                // already holds the successor job, and removing it here left
                // the new download un-cancellable by pause().
                activeJobs.remove(task.id, coroutineContext[Job])
                lastBytesMap.remove(task.id)
                lastTimeMap.remove(task.id)
            }
        }
        activeJobs[task.id] = job
    }

    /**
     * One download attempt. Returns true when the file is fully downloaded, false on
     * permanent failure (already reported to the task), and throws
     * [DownloadRetryableException] on transient transport errors.
     */
    private suspend fun downloadAttempt(task: DownloadTask): Boolean {
        // The task may have been paused/cancelled between startDownload()
        // launching and this attempt beginning. Never (re)start a task the
        // user already stopped.
        val live = _tasks.value[task.id]
        if (live == null || live.status == DownloadStatus.PAUSED ||
            live.status == DownloadStatus.CANCELLED || live.status == DownloadStatus.COMPLETED
        ) return false
        val contentUri = task.localPath?.takeIf { it.startsWith("content://") }

        // Determine how many bytes we already have (for resume)
        val existing = existingBytes(task)

        // Build request with Range header if resuming
        val requestBuilder = Request.Builder().url(task.url)
        if (existing > 0) {
            requestBuilder.addHeader("Range", "bytes=$existing-")
        }

        // Hoisted so the catch blocks below can release them even when the
        // failure happens mid-copy (they are assigned inside the try).
        var pfd: android.os.ParcelFileDescriptor? = null
        var raf: RandomAccessFile? = null
        try {
            val response = okHttpClient.newCall(requestBuilder.build()).execute()

            // 416: we already hold every byte (e.g. paused/killed after the
            // last write but before COMPLETED was recorded). Marking this
            // FAILED left resume() retrying the same unsatisfiable Range
            // forever. Complete when the server total matches what we hold;
            // otherwise the partial is stale — restart it from zero.
            if (response.code == 416 && existing > 0) {
                val total = response.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
                response.close()
                if (total != null && total <= existing) {
                    if (total < existing) truncateDestination(task, total)
                    if (contentUri != null) {
                        try {
                            context.contentResolver.update(
                                Uri.parse(contentUri),
                                ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) },
                                null, null
                            )
                        } catch (_: Exception) {}
                    }
                    updateTask(_tasks.value[task.id]?.copy(
                        status = DownloadStatus.COMPLETED,
                        downloadedBytes = total,
                        totalBytes = total,
                        speed = 0L
                    ) ?: return false)
                    return true
                }
                truncateDestination(task, 0L)
                throw DownloadRetryableException("HTTP 416: restarting download")
            }

            // A 206 whose range does not start at our partial size would
            // append the wrong bytes and corrupt the file silently.
            if (response.code == 206 && existing > 0) {
                val rangeStart = response.header("Content-Range")
                    ?.removePrefix("bytes ")
                    ?.substringBefore('-')
                    ?.toLongOrNull()
                if (rangeStart != null && rangeStart != existing) {
                    response.close()
                    truncateDestination(task, 0L)
                    throw DownloadRetryableException("Range start mismatch: restarting download")
                }
            }

            if (!response.isSuccessful && response.code != 206) {
                val retryable = response.code == 429 || response.code >= 500
                val code = response.code
                val message = response.message
                response.close()
                if (retryable) {
                    throw DownloadRetryableException("HTTP $code: $message")
                }
                updateTask(_tasks.value[task.id]?.copy(
                    status = DownloadStatus.FAILED,
                    error = "HTTP $code: $message"
                ) ?: return false)
                return false
            }

            val body = response.body ?: run {
                response.close()
                updateTask(_tasks.value[task.id]?.copy(
                    status = DownloadStatus.FAILED,
                    error = "Empty response body"
                ) ?: return false)
                return false
            }

            // Calculate total size
            val contentLength = body.contentLength()
            val totalBytes = if (response.code == 206) {
                // Partial content - total = existing + remaining
                existing + contentLength
            } else {
                // Full response (server didn't support Range, or fresh download)
                contentLength
            }

            val startOffset = if (response.code == 206) existing else 0L

            // Publish RUNNING without resurrecting a task that was cancelled
            // while the request was in flight (cancel() removes it from the map).
            val running = _tasks.value[task.id] ?: run {
                response.close()
                return false
            }
            updateTask(running.copy(
                status = DownloadStatus.RUNNING,
                downloadedBytes = startOffset,
                totalBytes = totalBytes
            ))

            // Open destination: MediaStore row via content resolver (API 29+),
            // otherwise the raw file.
            val localPath = task.localPath ?: run {
                response.close()
                return false
            }
            pfd = null
            raf = null
            val output: java.nio.channels.FileChannel = try {
                if (contentUri != null) {
                    val descriptor = context.contentResolver.openFileDescriptor(
                        Uri.parse(contentUri), if (startOffset > 0) "rw" else "w"
                    ) ?: run {
                        response.close()
                        return false
                    }
                    pfd = descriptor
                    java.io.FileOutputStream(descriptor.fileDescriptor).channel
                } else {
                    val file = File(localPath)
                    file.parentFile?.mkdirs()
                    val randomAccess = RandomAccessFile(file, "rw")
                    raf = randomAccess
                    val channel = randomAccess.channel
                    // A full 200 response overwrites from the start - truncate any stale
                    // trailing bytes left from a larger partial file.
                    if (startOffset == 0L) channel.truncate(0)
                    channel
                }
            } catch (e: Exception) {
                try { pfd?.close() } catch (_: Exception) {}
                try { raf?.close() } catch (_: Exception) {}
                response.close()
                throw e
            }

            // Write using RandomAccessFile for seek support
            val buffer = ByteArray(65536) // 64KB buffer for good throughput
            var bytesWritten = startOffset
            val inputStream = body.byteStream()

            lastBytesMap[task.id] = bytesWritten
            lastTimeMap[task.id] = System.currentTimeMillis()
            var lastUpdateTime = System.currentTimeMillis()

            inputStream.use { stream ->
                output.use { channel ->
                    channel.position(startOffset)

                    while (coroutineContext.isActive) {
                        val bytesRead = stream.read(buffer)
                        if (bytesRead == -1) break

                        channel.write(java.nio.ByteBuffer.wrap(buffer, 0, bytesRead))
                        bytesWritten += bytesRead

                        // Throttle UI updates to every 500ms to avoid excessive StateFlow emissions
                        val now = System.currentTimeMillis()
                        if (now - lastUpdateTime >= 500) {
                            val lastBytes = lastBytesMap[task.id] ?: bytesWritten
                            val lastTime = lastTimeMap[task.id] ?: now
                            val timeDelta = (now - lastTime).coerceAtLeast(1)
                            val speed = ((bytesWritten - lastBytes) * 1000) / timeDelta

                            lastBytesMap[task.id] = bytesWritten
                            lastTimeMap[task.id] = now
                            lastUpdateTime = now

                            updateTask(_tasks.value[task.id]?.copy(
                                status = DownloadStatus.RUNNING,
                                downloadedBytes = bytesWritten,
                                totalBytes = totalBytes,
                                speed = speed
                            ) ?: run {
                                try { response.close() } catch (_: Exception) {}
                                try { pfd?.close() } catch (_: Exception) {}
                                try { raf?.close() } catch (_: Exception) {}
                                return false
                            })
                        }
                    }
                    // Drop any stale trailing bytes if the server shrank the
                    // file since the partial download (resume case).
                    try { channel.truncate(bytesWritten) } catch (_: Exception) {}
                }
            }
            try { pfd?.close() } catch (_: Exception) {}
            try { raf?.close() } catch (_: Exception) {}
            pfd = null
            raf = null

            response.close()

            // Check if completed or cancelled
            if (!coroutineContext.isActive) return false

            // Publish the MediaStore entry so it shows up in the Downloads app
            if (contentUri != null) {
                context.contentResolver.update(
                    Uri.parse(contentUri),
                    ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) },
                    null, null
                )
            }
            updateTask(_tasks.value[task.id]?.copy(
                status = DownloadStatus.COMPLETED,
                downloadedBytes = bytesWritten,
                totalBytes = if (totalBytes > 0) totalBytes else bytesWritten,
                speed = 0L
            ) ?: return false)
            return true
        } catch (e: CancellationException) {
            try { pfd?.close() } catch (_: Exception) {}
            try { raf?.close() } catch (_: Exception) {}
            throw e
        } catch (e: IOException) {
            // Transport errors (socket reset, timeout, DNS) - the partial file stays
            // on disk so the next attempt resumes with a Range header.
            try { pfd?.close() } catch (_: Exception) {}
            try { raf?.close() } catch (_: Exception) {}
            throw DownloadRetryableException(e.message ?: "Network error")
        }
    }

    private fun updateTask(task: DownloadTask) {
        // Atomic read-modify-write: several downloads update this map
        // concurrently from different IO coroutines, and `_tasks.value =
        // _tasks.value + ...` could drop another task's latest progress.
        // Only UPDATE existing tasks — never resurrect one that cancel()
        // removed while its IO coroutine was still finishing.
        _tasks.update { tasks ->
            if (tasks.containsKey(task.id)) tasks + (task.id to task) else tasks
        }
    }

    /** Insert a brand-new task (enqueue only). */
    private fun addTask(task: DownloadTask) {
        _tasks.update { it + (task.id to task) }
    }
}
