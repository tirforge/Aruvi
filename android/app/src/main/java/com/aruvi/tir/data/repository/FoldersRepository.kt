package com.aruvi.tir.data.repository

import com.aruvi.tir.data.api.TelePlayApi
import com.aruvi.tir.data.model.Folder
import com.aruvi.tir.data.model.FolderDetail
import com.aruvi.tir.data.model.FolderWithChildren
import com.aruvi.tir.data.model.FolderCreate
import com.aruvi.tir.data.model.FolderUpdate
import com.google.gson.reflect.TypeToken
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Repository for folder operations.
 */
@Singleton
class FoldersRepository @Inject constructor(
    private val api: TelePlayApi,
    private val responseStore: ResponseStore,
    private val filesRepository: FilesRepository
) {

    private val folderType = object : TypeToken<FolderDetail>() {}.type

    /**
     * Cache of recently opened folder contents. Screens show this immediately
     * on (re)visit while a background refresh runs, so folder navigation never
     * sits on a full-screen spinner. Invalidated on create/update/delete.
     */
    private val folderCache = ConcurrentHashMap<Int, FolderDetail>()

    /** Returns the last loaded content for a folder, if still cached. */
    fun getCachedFolder(folderId: Int): FolderDetail? {
        folderCache[folderId]?.let { return it }
        val persisted = responseStore.read<FolderDetail>(folderKey(folderId), folderType) ?: return null
        folderCache[folderId] = persisted
        return persisted
    }

    private fun folderKey(folderId: Int) = "folder_$folderId"

    private fun forgetFolder(folderId: Int) {
        folderCache.remove(folderId)
        responseStore.remove(folderKey(folderId))
    }

    /**
     * Get folders, optionally by parent.
     */
    suspend fun getFolders(parentId: Int? = null): Result<List<Folder>> {
        return try {
            val response = api.getFolders(parentId)
            if (response.isSuccessful) {
                Result.success(response.body() ?: emptyList())
            } else {
                Result.failure(Exception("Failed to fetch folders: ${response.code()}"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get folder details with files and subfolders.
     */
    suspend fun getFolder(folderId: Int): Result<FolderDetail> {
        return try {
            val response = api.getFolder(folderId)
            if (response.isSuccessful) {
                val body = response.body()
                if (body != null) {
                    folderCache[folderId] = body
                    responseStore.write(folderKey(folderId), body)
                    // Warm the player's file cache so tapping a movie from this
                    // folder skips a /files/{id} round-trip before playback.
                    body.files?.let {
                        filesRepository.primeFileCache(it)
                        filesRepository.primeWatchProgress(it)
                    }
                    Result.success(body)
                } else {
                    Result.failure(Exception("Empty response from server"))
                }
            } else {
                Result.failure(Exception("Folder not found"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Create a new folder.
     */
    suspend fun createFolder(name: String, parentId: Int? = null): Result<Folder> {
        return try {
            val create = FolderCreate(name, parentId)
            val response = api.createFolder(create)
            if (response.isSuccessful) {
                parentId?.let { forgetFolder(it) }
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to create folder"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Rename or move a folder.
     */
    suspend fun updateFolder(folderId: Int, name: String? = null, parentId: Int? = null): Result<Folder> {
        return try {
            val update = FolderUpdate(name, parentId)
            val response = api.updateFolder(folderId, update)
            if (response.isSuccessful) {
                forgetFolder(folderId)
                parentId?.let { forgetFolder(it) }
                val body = response.body()
                if (body != null) Result.success(body) else Result.failure(Exception("Empty response from server"))
            } else {
                Result.failure(Exception("Failed to update folder"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Delete a folder.
     */
    suspend fun deleteFolder(folderId: Int, moveFilesTo: Int? = null): Result<Unit> {
        return try {
            val response = api.deleteFolder(folderId, moveFilesTo)
            if (response.isSuccessful) {
                forgetFolder(folderId)
                moveFilesTo?.let { forgetFolder(it) }
                Result.success(Unit)
            } else {
                Result.failure(Exception("Failed to delete folder"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Get the complete folder tree.
     */
    suspend fun getFolderTree(): Result<List<FolderWithChildren>> {
        return try {
            val response = api.getFolderTree()
            if (response.isSuccessful) {
                Result.success(response.body() ?: emptyList())
            } else {
                Result.failure(Exception("Failed to fetch folder tree"))
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
