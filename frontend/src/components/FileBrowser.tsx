/**
 * Main FileBrowser component - the core of the web interface
 */
import { useEffect, useCallback, useRef, useState, lazy, Suspense } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FolderPlus, Grid, List, Search, ChevronRight, Home, RefreshCw, Clipboard, Film, Menu, Trash2, FolderInput, X, ArrowUpRight } from 'lucide-react';
import { useFiles, useFolders, useUpdateFile, useUpdateFolder, useDeleteFolder, useDeleteFiles, useMoveFiles, TelegramFile, Folder, useRecentFiles, useContinueWatching, useDeleteFolders, useMoveFolders } from '../lib/api';
import { useAppStore } from '../lib/store';
import FileCard from './FileCard';
import FolderCard from './FolderCard';
import NewFolderModal from './NewFolderModal';
import MoveFileModal from './MoveFileModal';
import DeleteConfirmModal from './DeleteConfirmModal';
import RenameModal from './RenameModal';
import Sidebar from './Sidebar';
import Toasts from './Toasts';
import HomeView from './HomeView';

// Section-only views: parsed on first visit instead of on every app load.
const AdminPanel = lazy(() => import('./AdminPanel'));
const GrabSearch = lazy(() => import('./GrabSearch'));
const StatsView = lazy(() => import('./StatsView'));
import SearchOverlay from './SearchOverlay';

/** The catalogue's filter chips. `null` is everything. */
const TYPE_FILTERS: Array<{ value: string | null; label: string }> = [
    { value: null, label: 'All' },
    { value: 'video', label: 'Films' },
    { value: 'audio', label: 'Audio' },
    { value: 'image', label: 'Images' },
    { value: 'document', label: 'Documents' },
];

export default function FileBrowser() {
    const { showAdminPanel, setShowAdminPanel } = useAppStore();
    const {
        currentFolderId,
        setCurrentFolderId,
        breadcrumbs,
        setBreadcrumbs,
        selectedFileIds,
        selectFile,
        selectedFolderIds,
        selectFolder,
        clearSelection,
        selectAll,
        viewMode,
        setViewMode,
        previewFile,
        setPreviewFile,
        showNewFolder,
        setShowNewFolder,
        moveItems,
        setMoveItems,
        deleteConfirm,
        setDeleteConfirm,
        searchQuery,
        setSearchQuery,
        fileTypeFilter,
        setFileTypeFilter,
        renameFile,
        setRenameFile,
        renameFolder,
        setRenameFolder,
        clipboard,
        setClipboard,
        activeSection,
        setActiveSection,
        addToast,
        setSelectedFiles,
        setVisibleFiles,
        isSearchOpen,
        setSearchOpen
    } = useAppStore();

    // Rubber-band selection rectangle — deliberately LOCAL state: writing it
    // to the global store on every mousemove re-rendered the whole app.
    const [selectionBox, setSelectionBox] = useState<{ x1: number; y1: number; y2: number; x2: number; active: boolean } | null>(null);

    // Pagination state
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(true);
    const [allFiles, setAllFiles] = useState<TelegramFile[]>([]);

    // Debounced file search: the input stays snappy, but the store-backed
    // searchQuery (which resets pagination and refetches) only updates after
    // the user pauses typing for 350ms, so we don't fire a request per keystroke.
    const [searchInput, setSearchInput] = useState(searchQuery);
    // Resync the local input whenever the store value changes externally (e.g.
    // a programmatic clear), and never "echo back": when the debounce commits
    // searchQuery === searchInput the value is unchanged so there's no loop.
    useEffect(() => setSearchInput(searchQuery), [searchQuery, setSearchQuery]);
    useEffect(() => {
        const t = setTimeout(() => setSearchQuery(searchInput), 350);
        return () => clearTimeout(t);
    }, [searchInput, setSearchQuery]);

    // Data Fetching
    const filesSectionActive = activeSection === 'files';
    // The shelves reuse the same two endpoints, so fetch them on home too
    // instead of adding a second pair of requests inside HomeView.
    const homeSectionActive = activeSection === 'home';
    const { data: filesList, isLoading: filesLoading, isError: filesError, refetch: refetchFiles } = useFiles(currentFolderId, fileTypeFilter || undefined, searchQuery || undefined, page, filesSectionActive);
    // Only fetch these when their section is active — otherwise every browse
    // view pays for two extra authorized requests (and refetches on focus).
    const { data: recentFiles, isLoading: recentLoading, refetch: refetchRecent } = useRecentFiles(50, activeSection === 'recent' || homeSectionActive);
    const { data: cwFiles, isLoading: cwLoading, refetch: refetchCW } = useContinueWatching(50, activeSection === 'continue_watching' || homeSectionActive);
    


    // Determine which files to show
    let displayFiles: TelegramFile[] | undefined;
    let isLoading = false;

    if (activeSection === 'recent') {
        displayFiles = recentFiles?.files;
        isLoading = recentLoading;
    } else if (activeSection === 'continue_watching') {
        displayFiles = cwFiles?.files;
        isLoading = cwLoading;
    } else {
        displayFiles = allFiles;
        isLoading = filesLoading;
    }

    // Folders only show in 'files' mode
    const { data: folders, isLoading: foldersLoading, refetch: refetchFolders } = useFolders(currentFolderId, filesSectionActive || homeSectionActive);
    const showFolders = filesSectionActive && !searchQuery && !fileTypeFilter;

    // Combined loading state
    isLoading = isLoading || (activeSection === 'files' && foldersLoading);
    
    // Mutations
    const deleteFilesMutation = useDeleteFiles();
    const deleteFolderMutation = useDeleteFolder();
    const deleteFoldersMutation = useDeleteFolders();
    const updateFileMutation = useUpdateFile();
    const moveFilesMutation = useMoveFiles();
    const moveFoldersMutation = useMoveFolders();
    const updateFolderMutation = useUpdateFolder();

    const containerRef = useRef<HTMLDivElement>(null);
    const queryClient = useQueryClient();
    const closeSidebar = useCallback(() => setSidebarOpen(false), []);
    const [isSelecting, setIsSelecting] = useState(false);
    const [isSidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 768);
    const selectionStart = useRef({ x: 0, y: 0 });
    const pendingResetRef = useRef(false);
    const pageLoadingRef = useRef(false);

    // handle refresh
    const handleRefresh = useCallback(() => {
        if (activeSection === 'files') {
            refetchFiles();
            refetchFolders();
        } else if (activeSection === 'recent') {
            refetchRecent();
        } else if (activeSection === 'continue_watching') {
            refetchCW();
        } else if (activeSection === 'home') {
            // Home fans out across several queries (recent, continue-watching,
            // videos, folders) — invalidate the families instead of guessing.
            queryClient.invalidateQueries({ queryKey: ['files'] });
            queryClient.invalidateQueries({ queryKey: ['folders'] });
        } else if (activeSection === 'grab') {
            refetchFiles();
            refetchRecent();
        }
    }, [activeSection, refetchFiles, refetchFolders, refetchRecent, refetchCW, queryClient]);

    // Handle drag-drop file to folder (backend 400s on bad targets — toast it
    // instead of an unhandled rejection).
    const handleFileDrop = useCallback(async (fileId: number, folderId: number) => {
        try {
            await updateFileMutation.mutateAsync({ id: fileId, folder_id: folderId });
        } catch {
            addToast('Cannot move file there', 'error');
        }
    }, [updateFileMutation, addToast]);

    // Handle drag-drop folder into folder (previously swallowed silently —
    // FolderCard only routed `type:'file'` payloads anywhere). Backend guards
    // self/descendant moves with 400 — surface that instead of rejecting.
    const handleFolderDrop = useCallback(async (draggedId: number, targetId: number) => {
        try {
            await moveFoldersMutation.mutateAsync({ ids: [draggedId], folderId: targetId });
        } catch {
            addToast('Cannot move folder there', 'error');
        }
    }, [moveFoldersMutation, addToast]);

    // Handle file rename
    const handleRenameFile = useCallback(async (newName: string) => {
        if (!renameFile) return;
        await updateFileMutation.mutateAsync({ id: renameFile.id, file_name: newName });
        setRenameFile(null);
    }, [renameFile, updateFileMutation, setRenameFile]);

    // Handle folder rename
    const handleRenameFolder = useCallback(async (newName: string) => {
        if (!renameFolder) return;
        await updateFolderMutation.mutateAsync({ id: renameFolder.id, name: newName });
        setRenameFolder(null);
    }, [renameFolder, updateFolderMutation, setRenameFolder]);

    // Navigate to folder
    const navigateToFolder = useCallback((folder: Folder | null) => {
        if (folder === null) {
            setCurrentFolderId(null);
            setBreadcrumbs([{ id: null, name: 'My Files' }]);
        } else {
            setCurrentFolderId(folder.id);
            setBreadcrumbs([...breadcrumbs, { id: folder.id, name: folder.name }]);
        }
        clearSelection();
    }, [breadcrumbs, clearSelection, setBreadcrumbs, setCurrentFolderId]);

    // Navigate via breadcrumbs
    const navigateToBreadcrumb = useCallback((index: number) => {
        const target = breadcrumbs[index];
        setCurrentFolderId(target.id);
        setBreadcrumbs(breadcrumbs.slice(0, index + 1));
        clearSelection();
    }, [breadcrumbs, clearSelection, setBreadcrumbs, setCurrentFolderId]);

    // Handle delete confirmation
    const handleDeleteConfirm = async () => {
        if (!deleteConfirm) return;
        const { type, items } = deleteConfirm;
        
        try {
            if (type === 'file') {
                const ids = items.map(i => i.id);
                await deleteFilesMutation.mutateAsync(ids);
            } else if (type === 'folder') {
                const ids = items.map(i => i.id);
                if (ids.length > 1) {
                    await deleteFoldersMutation.mutateAsync(ids);
                } else {
                    await deleteFolderMutation.mutateAsync({ id: ids[0] });
                }
            } else if (type === 'multiple') {
                 // Split into files and folders
                 const fileIds = items.filter(i => 'file_name' in i).map(i => i.id);
                 const folderIds = items.filter(i => 'name' in i && !('file_name' in i)).map(i => i.id);
                 
                 const promises = [];
                 if (fileIds.length > 0) promises.push(deleteFilesMutation.mutateAsync(fileIds));
                 if (folderIds.length > 0) promises.push(deleteFoldersMutation.mutateAsync(folderIds));
                 
                 await Promise.all(promises);
            }
            setDeleteConfirm(null);
            clearSelection();
            // No manual refetch: the delete mutations' onSuccess already
            // invalidate ['files']/['folders'] — refetching here duplicated
            // every round-trip.
            addToast('Items deleted successfully', 'success');
        } catch (error) {
            console.error('Delete failed:', error);
            addToast('Failed to delete items', 'error');
        }
    };



    // Handle Paste
    const handlePaste = useCallback(async () => {
        if (!clipboard) return;

        try {
            if (clipboard.mode === 'cut') {
                if (clipboard.files.length > 0) {
                    await moveFilesMutation.mutateAsync({
                        ids: clipboard.files.map(f => f.id),
                        folderId: currentFolderId
                    });
                }
                if (clipboard.folders.length > 0) {
                    await moveFoldersMutation.mutateAsync({
                        ids: clipboard.folders.map(f => f.id),
                        folderId: currentFolderId
                    });
                }
                setClipboard(null);
            } else if (clipboard.mode === 'copy') {
                // Blocking alert() freezes the tab and traps focus — the app
                // surfaces every other notice via toasts, so do that here too.
                addToast('Copying files is not supported — use Cut to move instead', 'info');
            }
        } catch (error) {
            console.error('Paste failed:', error);
            addToast('Failed to move items', 'error');
        }
    }, [clipboard, currentFolderId, moveFilesMutation, moveFoldersMutation, setClipboard, addToast]);


    // Selection Box Logic
    // Perf: card rects are measured ONCE per drag (re-measured only if the
    // container scrolls mid-drag), pointer moves are coalesced to one update
    // per animation frame, and the store is only written when the selected
    // id set actually changes. Previously every mousemove did N
    // getBoundingClientRect calls (forced layout) plus a global store write
    // that re-rendered the entire tree.
    const dragRectsRef = useRef<{
        scrollX: number; scrollY: number;
        entries: { id: number; kind: 'file' | 'folder'; left: number; top: number; right: number; bottom: number }[];
    } | null>(null);
    const rafRef = useRef<number | null>(null);
    const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
    const lastSelectionSigRef = useRef<string>('');

    const captureDragRects = () => {
        const container = containerRef.current;
        if (!container) return;
        const cRect = container.getBoundingClientRect();
        const sx = container.scrollLeft, sy = container.scrollTop;
        const entries: { id: number; kind: 'file' | 'folder'; left: number; top: number; right: number; bottom: number }[] = [];
        container.querySelectorAll<HTMLElement>('[data-file-id]').forEach((el) => {
            const r = el.getBoundingClientRect();
            entries.push({
                id: Number(el.dataset.fileId), kind: 'file',
                left: r.left - cRect.left + sx, top: r.top - cRect.top + sy,
                right: r.right - cRect.left + sx, bottom: r.bottom - cRect.top + sy,
            });
        });
        container.querySelectorAll<HTMLElement>('[data-folder-id]').forEach((el) => {
            const r = el.getBoundingClientRect();
            entries.push({
                id: Number(el.dataset.folderId), kind: 'folder',
                left: r.left - cRect.left + sx, top: r.top - cRect.top + sy,
                right: r.right - cRect.left + sx, bottom: r.bottom - cRect.top + sy,
            });
        });
        dragRectsRef.current = { scrollX: sx, scrollY: sy, entries };
    };

    const cancelDragFrame = () => {
        if (rafRef.current != null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
    };

    const applyDragSelection = () => {
        const container = containerRef.current;
        const pointer = lastPointerRef.current;
        if (!container || !pointer || !selectionStart.current) return;

        // Rects went stale after a mid-drag scroll — re-measure once.
        let cache = dragRectsRef.current;
        if (!cache || cache.scrollX !== container.scrollLeft || cache.scrollY !== container.scrollTop) {
            captureDragRects();
            cache = dragRectsRef.current;
        }
        if (!cache) return;

        setSelectionBox({
            x1: selectionStart.current.x,
            y1: selectionStart.current.y,
            x2: pointer.x,
            y2: pointer.y,
            active: true
        });

        const left = Math.min(selectionStart.current.x, pointer.x);
        const top = Math.min(selectionStart.current.y, pointer.y);
        const right = Math.max(selectionStart.current.x, pointer.x);
        const bottom = Math.max(selectionStart.current.y, pointer.y);

        const fileIds: number[] = [];
        const folderIds: number[] = [];
        for (const e of cache.entries) {
            if (e.left < right && e.right > left && e.top < bottom && e.bottom > top) {
                (e.kind === 'file' ? fileIds : folderIds).push(e.id);
            }
        }

        const sig = `${fileIds.slice().sort((a, b) => a - b).join(',')}|${folderIds.slice().sort((a, b) => a - b).join(',')}`;
        if (sig === lastSelectionSigRef.current) return;
        lastSelectionSigRef.current = sig;
        if (fileIds.length > 0 || folderIds.length > 0) {
            selectAll(fileIds, folderIds);
        } else {
            clearSelection();
        }
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        if (e.button !== 0) return; // Only left click
        // Rubber-band selection is for the file grid. GrabSearch, the home
        // shelves and the stats room render their own interactive cards inside
        // this container, so dragging there must not draw a selection rect.
        if (activeSection === 'grab' || activeSection === 'home' || activeSection === 'stats') return;
        // If clicking on a card or button, ignore
        if ((e.target as HTMLElement).closest('[data-file-id], [data-folder-id]') || 
            (e.target as HTMLElement).closest('button') ||
            (e.target as HTMLElement).closest('.sidebar')) return;

        setIsSelecting(true);
        // Determine relative position in the container
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
            const startX = e.clientX - rect.left + containerRef.current!.scrollLeft;
            const startY = e.clientY - rect.top + containerRef.current!.scrollTop;
            selectionStart.current = { x: startX, y: startY };
            lastPointerRef.current = { x: startX, y: startY };
            lastSelectionSigRef.current = '';
            captureDragRects();
            setSelectionBox({ x1: startX, y1: startY, x2: startX, y2: startY, active: true });
        }
        
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
            clearSelection();
        }
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isSelecting || !containerRef.current) return;
        
        const rect = containerRef.current.getBoundingClientRect();
        lastPointerRef.current = {
            x: e.clientX - rect.left + containerRef.current.scrollLeft,
            y: e.clientY - rect.top + containerRef.current.scrollTop
        };
        // Coalesce pointer moves to one update per frame.
        if (rafRef.current == null) {
            rafRef.current = requestAnimationFrame(() => {
                rafRef.current = null;
                applyDragSelection();
            });
        }
    };

    const handleMouseUp = () => {
        if (isSelecting) {
            setIsSelecting(false);
            setSelectionBox(null);
            cancelDragFrame();
            dragRectsRef.current = null;
            lastPointerRef.current = null;
        }
    };

    // Handle File Open / Play
    const handleFileOpen = (file: TelegramFile) => {
        const isMedia = file.file_type === 'video' || file.file_type === 'audio' || file.file_type === 'image'
            || file.mime_type?.startsWith('video/') || file.mime_type?.startsWith('audio/') || file.mime_type?.startsWith('image/');
        if (isMedia) {
            setPreviewFile(file);
        }
        // Prevent opening empty player
    };

    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Ignore if input/textarea is focused, a player is open, or the
            // search overlay owns the keyboard.
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || previewFile || isSearchOpen) return;

            // The stats room is read-only: no select-all, delete, rename or
            // clipboard shortcuts while it is open.
            if (activeSection === 'stats') return;

            // Ctrl+Shift+N - New Folder
            if (e.ctrlKey && e.shiftKey && (e.key === 'N' || e.key === 'n')) {
                e.preventDefault();
                setShowNewFolder(true);
                return;
            }

            // Escape - exit fullscreen, or close modals / clear selection.
            // New/Move/Delete modals own their Escape (pending-guarded) and
            // stop propagation; only RenameModal-less states fall through
            // here. RenameModal owns its own Escape too — these branches are
            // last-resort fallbacks if its listener ever misses.
            if (e.key === 'Escape') {
                if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
                else if (renameFile) setRenameFile(null);
                else if (renameFolder) setRenameFolder(null);
                else clearSelection();
            }

            // Ctrl+A - select all
            if (e.ctrlKey && e.key === 'a' && displayFiles) {
                e.preventDefault();
                const allFileIds = displayFiles.map(f => f.id);
                const allFolderIds = showFolders ? folders?.map(f => f.id) || [] : [];
                selectAll(allFileIds, allFolderIds);
            }

            // Delete - delete selected
            if (e.key === 'Delete' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                if (selectedFiles.length > 0 || selectedFolders.length > 0) {
                    setDeleteConfirm({ type: 'multiple', items: [...selectedFiles, ...selectedFolders] });
                }
            }

            // F2 - rename selected
            if (e.key === 'F2') {
                e.preventDefault();
                if (selectedFileIds.size === 1) {
                    const file = displayFiles?.find(f => selectedFileIds.has(f.id));
                    if (file) setRenameFile(file);
                } else if (selectedFolderIds.size === 1) {
                    const folder = folders?.find(f => selectedFolderIds.has(f.id));
                    if (folder) setRenameFolder(folder);
                }
            }

            // Backspace - go to parent folder
            if (e.key === 'Backspace' && breadcrumbs.length > 1) {
                navigateToBreadcrumb(breadcrumbs.length - 2);
            }

            // Ctrl+C - Copy
            if (e.ctrlKey && e.key === 'c' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                setClipboard({ mode: 'copy', files: selectedFiles, folders: selectedFolders });
            }

            // Ctrl+X - Cut
            if (e.ctrlKey && e.key === 'x' && (selectedFileIds.size > 0 || selectedFolderIds.size > 0)) {
                e.preventDefault();
                const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
                const selectedFolders = folders?.filter(f => selectedFolderIds.has(f.id)) || [];
                setClipboard({ mode: 'cut', files: selectedFiles, folders: selectedFolders });
            }

            // Ctrl+V - Paste
            if (e.ctrlKey && e.key === 'v' && clipboard && (clipboard.files.length > 0 || clipboard.folders.length > 0)) {
                e.preventDefault();
                handlePaste();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        previewFile, showNewFolder, moveItems, deleteConfirm, 
        selectedFileIds, selectedFolderIds, displayFiles, breadcrumbs, clipboard, 
        currentFolderId, handlePaste, handleRefresh,
        setPreviewFile, setShowNewFolder, setMoveItems, setDeleteConfirm, 
        clearSelection, selectAll, setRenameFile, navigateToBreadcrumb, setClipboard, folders, showFolders, isSearchOpen, activeSection
    ]);

    // Keep visibleFiles in sync so store selection mutators can derive the
    // full selected file objects (not just the filtered subset).
    useEffect(() => {
        if (displayFiles) setVisibleFiles(displayFiles);
    }, [displayFiles, setVisibleFiles]);

    // Keep selectedFiles in sync with selectedFileIds
    useEffect(() => {
        const selectedFiles = displayFiles?.filter(f => selectedFileIds.has(f.id)) || [];
        setSelectedFiles(selectedFiles);
    }, [selectedFileIds, displayFiles, setSelectedFiles]);

    // Infinite scrolling
    useEffect(() => {
        const handleScroll = () => {
            // Block page bumps while a reset is pending or a page fetch is in flight
            if (containerRef.current && !isLoading && !pageLoadingRef.current && !pendingResetRef.current && hasMore && activeSection === 'files') {
                const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
                if (scrollTop + clientHeight >= scrollHeight - 100) {
                    pageLoadingRef.current = true;
                    if (filesError) {
                        // The CURRENT page failed: retry it instead of
                        // advancing. Advancing permanently skipped the failed
                        // page — its files never loaded (append dedupe only
                        // removes overlaps, it cannot fill the gap).
                        void refetchFiles();
                    } else {
                        setPage(prev => prev + 1);
                    }
                }
            }
        };

        const container = containerRef.current;
        if (container) {
            container.addEventListener('scroll', handleScroll, { passive: true });
            return () => container.removeEventListener('scroll', handleScroll);
        }
    }, [isLoading, hasMore, activeSection, filesError, refetchFiles]);

    // Reset pagination when filters change
    useEffect(() => {
        pendingResetRef.current = true;
        pageLoadingRef.current = false;
        setPage(1);
        setAllFiles([]);
        setHasMore(true);
    }, [currentFolderId, fileTypeFilter, searchQuery, activeSection]);

    // For files section, replace on page 1 (folder/filter/search change), append with dedupe for later pages.
    // Runs after the reset effect above so a cached page-1 for the new key replaces instead of being wiped.
    useEffect(() => {
        if (activeSection !== 'files') return;
        // A failed page fetch (server error, network drop) must not leave the
        // scroll guards stuck — otherwise infinite scroll deadlocks forever and
        // the UI silently falls into the empty state. Reset them on error too.
        if (filesError) {
            pendingResetRef.current = false;
            pageLoadingRef.current = false;
            return;
        }
        if (filesList) {
            if (filesList.page <= 1) pendingResetRef.current = false;
            pageLoadingRef.current = false;
            setAllFiles(prev => {
                if (filesList.page <= 1) return filesList.files;
                const existingIds = new Set(prev.map(f => f.id));
                const newFiles = filesList.files.filter(f => !existingIds.has(f.id));
                return [...prev, ...newFiles];
            });
            setHasMore(filesList.page * filesList.per_page < filesList.total);
        }
    }, [filesList, activeSection, filesError]);

    if (showAdminPanel) {
        return (
            <Suspense fallback={null}>
                <AdminPanel onBack={() => setShowAdminPanel(false)} />
            </Suspense>
        );
    }

    // Selection objects for the floating action bar.
    const selectedFilesList = displayFiles?.filter((f) => selectedFileIds.has(f.id)) ?? [];
    const selectedFoldersList = folders?.filter((f) => selectedFolderIds.has(f.id)) ?? [];
    const selectionCount = selectedFileIds.size + selectedFolderIds.size;

    const hasFiles = (displayFiles?.length ?? 0) > 0;
    const hasFolders = showFolders && (folders?.length ?? 0) > 0;
    const sectionTitle = activeSection === 'files' ? 'Catalogue' : activeSection === 'recent' ? 'Recently added' : 'Continue watching';
    const sectionKicker = activeSection === 'files' ? 'The archive' : activeSection === 'recent' ? 'New arrivals' : 'In progress';
    const sectionSub = activeSection === 'files'
        ? `${filesList?.total ?? allFiles.length} ${(filesList?.total ?? allFiles.length) === 1 ? 'file' : 'files'} · ${folders?.length ?? 0} ${(folders?.length ?? 0) === 1 ? 'folder' : 'folders'}`
        : `${displayFiles?.length ?? 0} ${(displayFiles?.length ?? 0) === 1 ? 'film' : 'films'}`;

    return (
        <div className="flex h-dvh overflow-hidden text-white selection:bg-primary-500/30 lg:h-screen">
            <Sidebar isOpen={isSidebarOpen} onClose={closeSidebar} />

            <main className="relative flex min-w-0 flex-1 flex-col">
                {/* Utility bar: breadcrumb, global search, refresh, paste, new folder */}
                <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-2 border-b border-white/[0.08] bg-dark-950/95 px-3 sm:gap-3 sm:px-6">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                        <button
                            onClick={() => setSidebarOpen(!isSidebarOpen)}
                            className="btn-icon md:hidden"
                            aria-label="Open navigation"
                        >
                            <Menu className="h-5 w-5" />
                        </button>

                        {activeSection === 'stats' ? (
                            // The System room is not a folder: show where you are
                            // instead of the stale folder breadcrumb, and keep a
                            // one-click way back to the catalogue.
                            <nav className="hidden min-w-0 items-center gap-0.5 overflow-hidden sm:flex" aria-label="Breadcrumb">
                                <button
                                    onClick={() => { navigateToFolder(null); setActiveSection('files'); }}
                                    className="flex items-center gap-1.5 truncate rounded px-1.5 py-1 font-mono text-[12.5px] text-dark-500 transition-colors hover:text-white"
                                >
                                    <Home className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">My Files</span>
                                </button>
                                <ChevronRight className="mx-1 h-3.5 w-3.5 shrink-0 text-dark-600" />
                                <span className="truncate rounded px-1.5 py-1 font-mono text-[12.5px] text-dark-200">
                                    System
                                </span>
                            </nav>
                        ) : (
                            <nav className="hidden min-w-0 items-center gap-0.5 overflow-hidden sm:flex" aria-label="Breadcrumb">
                                {breadcrumbs.map((crumb, index) => (
                                    <div key={crumb.id || 'root'} className="flex min-w-0 items-center">
                                        {index > 0 && <ChevronRight className="mx-1 h-3.5 w-3.5 shrink-0 text-dark-600" />}
                                        <button
                                            onClick={() => navigateToBreadcrumb(index)}
                                            className={`flex items-center gap-1.5 truncate rounded px-1.5 py-1 font-mono text-[12.5px] transition-colors ${
                                                index === breadcrumbs.length - 1
                                                    ? 'text-dark-200'
                                                    : 'text-dark-500 hover:text-white'
                                            }`}
                                        >
                                            {index === 0 && <Home className="h-3.5 w-3.5 shrink-0" />}
                                            <span className="truncate">{crumb.name}</span>
                                        </button>
                                    </div>
                                ))}
                            </nav>
                        )}

                        <span className="font-mono text-[12.5px] text-dark-500 sm:hidden">
                            {activeSection === 'stats' ? 'System' : breadcrumbs[breadcrumbs.length - 1]?.name}
                        </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                        <button
                            onClick={() => setSearchOpen(true)}
                            className="group hidden h-10 w-[250px] items-center gap-2.5 rounded-lg border border-white/10 bg-dark-900/70 px-3.5 text-left text-[14.5px] text-dark-500 transition-colors hover:border-white/20 hover:bg-dark-900 hover:text-dark-200 lg:flex"
                            aria-label="Search the library"
                        >
                            <Search className="h-4 w-4 shrink-0" />
                            <span className="flex-1 truncate">Search the library</span>
                            <kbd className="shrink-0 rounded border border-white/10 px-1.5 py-0.5 font-mono text-[11px] text-dark-500">⌘K</kbd>
                        </button>

                        <button
                            onClick={() => setSearchOpen(true)}
                            className="btn-icon lg:hidden"
                            aria-label="Search the library"
                        >
                            <Search className="h-[18px] w-[18px]" />
                        </button>

                        <span className="hidden h-6 w-px bg-white/10 lg:block" aria-hidden="true" />

                        {activeSection !== 'stats' && (
                            <button
                                onClick={handleRefresh}
                                disabled={isLoading}
                                className="btn-icon"
                                title="Refresh"
                                aria-label="Refresh"
                            >
                                <RefreshCw className={`h-[18px] w-[18px] ${isLoading ? 'animate-spin' : ''}`} />
                            </button>
                        )}

                        {activeSection !== 'stats' && clipboard && (clipboard.files.length > 0 || clipboard.folders.length > 0) && (
                            <button onClick={handlePaste} className="btn-secondary h-9 px-3 text-[14px]">
                                <Clipboard className="h-4 w-4" />
                                <span className="hidden sm:inline">Paste</span>
                                <span className="font-mono text-[11.5px] text-dark-500 tnum">
                                    {clipboard.files.length + clipboard.folders.length}
                                </span>
                            </button>
                        )}

                        {filesSectionActive && (
                            <button onClick={() => setShowNewFolder(true)} className="btn-primary h-9 px-3.5 text-[14px]">
                                <FolderPlus className="h-4 w-4" />
                                <span className="hidden sm:inline">New folder</span>
                            </button>
                        )}
                    </div>
                </header>

                {/* Content */}
                <div
                    ref={containerRef}
                    className={`relative flex-1 overflow-auto outline-none ${
                        activeSection === 'home' ? '' : 'px-4 pb-[max(6rem,calc(6rem+env(safe-area-inset-bottom)))] pt-6 sm:px-8 lg:px-10'
                    }`}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={handleMouseUp}
                    tabIndex={0}
                    onDragOver={(e) => e.preventDefault()}
                >
                    {activeSection === 'home' ? (
                        <HomeView
                            continueWatching={cwFiles?.files ?? []}
                            recentFiles={recentFiles?.files ?? []}
                            folders={folders ?? []}
                            isLoading={recentLoading || cwLoading}
                            onPlay={handleFileOpen}
                            onOpenFolder={navigateToFolder}
                            onOpenSection={(section) => setActiveSection(section)}
                            onOpenVideos={() => { setFileTypeFilter('video'); setActiveSection('files'); }}
                        />
                    ) : activeSection === 'grab' ? (
                        <Suspense fallback={null}>
                            <GrabSearch />
                        </Suspense>
                    ) : activeSection === 'stats' ? (
                        <Suspense fallback={null}>
                            <StatsView />
                        </Suspense>
                    ) : (
                        <div className="mx-auto w-full max-w-[1400px]">
                            {/* Page head */}
                            <div className="anim-rise-sm flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                                <div className="min-w-0">
                                    <p className="eyebrow">{sectionKicker}</p>
                                    <h1 className="display mt-1 text-[clamp(1.85rem,3.6vw,3rem)] leading-none text-white">
                                        {sectionTitle}
                                    </h1>
                                    <p className="mt-2 font-mono text-[12.5px] text-dark-500 tnum">{sectionSub}</p>
                                </div>

                                <div className="flex items-center gap-2">
                                    {filesSectionActive && (
                                        <div className="relative w-full sm:w-[260px]">
                                            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-500" />
                                            <input
                                                type="text"
                                                placeholder="Search the library"
                                                value={searchInput}
                                                onChange={(e) => setSearchInput(e.target.value)}
                                                className="input-search h-10"
                                                aria-label="Search the library"
                                            />
                                            {searchInput && (
                                                <button
                                                    onClick={() => setSearchInput('')}
                                                    className="absolute right-0 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded text-dark-500 transition-colors hover:text-white sm:h-auto sm:w-auto sm:p-1"
                                                    aria-label="Clear search"
                                                >
                                                    <X className="h-3.5 w-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-white/10 bg-dark-900 p-1">
                                        <button
                                            onClick={() => setViewMode('list')}
                                            className={`grid h-11 w-11 place-items-center rounded transition-colors sm:h-8 sm:w-8 ${
                                                viewMode === 'list' ? 'bg-dark-800 text-white' : 'text-dark-500 hover:text-white'
                                            }`}
                                            title="List view"
                                            aria-label="List view"
                                            aria-pressed={viewMode === 'list'}
                                        >
                                            <List className="h-4 w-4" />
                                        </button>
                                        <button
                                            onClick={() => setViewMode('grid')}
                                            className={`grid h-11 w-11 place-items-center rounded transition-colors sm:h-8 sm:w-8 ${
                                                viewMode === 'grid' ? 'bg-dark-800 text-white' : 'text-dark-500 hover:text-white'
                                            }`}
                                            title="Grid view"
                                            aria-label="Grid view"
                                            aria-pressed={viewMode === 'grid'}
                                        >
                                            <Grid className="h-4 w-4" />
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Filters */}
                            {filesSectionActive && (
                                <div className="mt-6 flex items-center gap-1 overflow-x-auto border-b border-white/10 pb-2 no-scrollbar">
                                    {TYPE_FILTERS.map((filter) => (
                                        <button
                                            key={filter.label}
                                            onClick={() => setFileTypeFilter(filter.value)}
                                            className={`inline-flex min-h-11 shrink-0 items-center rounded-[6px] px-3 py-2 text-[14.5px] transition-colors sm:min-h-0 ${
                                                fileTypeFilter === filter.value
                                                    ? 'bg-dark-800 text-white'
                                                    : 'text-dark-500 hover:text-white'
                                            }`}
                                            aria-pressed={fileTypeFilter === filter.value}
                                        >
                                            {filter.label}
                                        </button>
                                    ))}
                                    <span className="flex-1" />
                                    <span className="hidden shrink-0 font-mono text-[11.5px] text-dark-600 sm:block">
                                        Recently added
                                    </span>
                                </div>
                            )}

                            {/* Folder drawers */}
                            {hasFolders && (
                                <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                                    {folders?.map((folder) => (
                                        <FolderCard
                                            key={folder.id}
                                            folder={folder}
                                            viewMode="grid"
                                            selected={selectedFolderIds.has(folder.id)}
                                            onSelect={(multi) => selectFolder(folder.id, multi)}
                                            onOpen={() => navigateToFolder(folder)}
                                            onFileDrop={handleFileDrop}
                                            onFolderDrop={handleFolderDrop}
                                        />
                                    ))}
                                </div>
                            )}

                            {/* Files */}
                            {isLoading && !hasFiles ? (
                                <div className="mt-6 animate-fade-in">
                                    {viewMode === 'list' ? (
                                        <div className="border-t border-white/[0.06]">
                                            {[...Array(8)].map((_, i) => (
                                                <div key={i} className="row-grid border-b border-white/[0.06] px-3 py-2.5">
                                                    <div className="skeleton h-[38px] w-full min-[641px]:h-[51px] min-[1025px]:h-[60px]" />
                                                    <div className="space-y-2">
                                                        <div className="skeleton h-3.5 w-2/5" />
                                                        <div className="skeleton h-2.5 w-1/5" />
                                                    </div>
                                                    <div className="skeleton h-2.5 w-14" />
                                                    <div className="skeleton h-2.5 w-10 justify-self-end" />
                                                    <div className="skeleton col-size h-2.5 w-12 justify-self-end" />
                                                    <div className="skeleton col-added h-2.5 w-10 justify-self-end" />
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                                            {[...Array(12)].map((_, i) => (
                                                <div key={i}>
                                                    <div className="skeleton aspect-video w-full" />
                                                    <div className="skeleton mt-2 h-3.5 w-3/4" />
                                                    <div className="skeleton mt-1.5 h-2.5 w-1/3" />
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ) : filesError && filesSectionActive && !hasFiles ? (
                                // A failed first-page fetch used to fall through
                                // to the "Nothing on this shelf" empty state —
                                // indistinguishable from an empty library, with
                                // no retry offered.
                                <div className="grid min-h-[48vh] place-items-center animate-fade-in">
                                    <div className="max-w-sm text-center">
                                        <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-md border border-red-500/25 bg-red-500/10">
                                            <Film className="h-6 w-6 text-red-400" />
                                        </span>
                                        <h2 className="display text-[30px] text-white">Couldn’t read the shelf</h2>
                                        <p className="mt-2 text-[15.5px] leading-relaxed text-dark-400">
                                            The library didn’t answer. Your films are still there — try again.
                                        </p>
                                        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                                            <button onClick={() => void refetchFiles()} className="btn-primary">
                                                <RefreshCw className="h-4 w-4" />
                                                Retry
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ) : hasFiles ? (
                                viewMode === 'list' ? (
                                    <div className="mt-5">
                                        <div className="row-grid border-b border-white/10 px-3 pb-2.5 font-mono text-[12px] text-dark-600">
                                            <span aria-hidden="true" />
                                            <span>Title</span>
                                            <span className="col-type">Type</span>
                                            <span className="text-right">Length</span>
                                            <span className="col-size text-right">Size</span>
                                            <span className="col-added text-right">Added</span>
                                            <span aria-hidden="true" />
                                        </div>
                                        <div className="animate-fade-in">
                                            {displayFiles?.map((file) => (
                                                <FileCard
                                                    key={file.id}
                                                    file={file}
                                                    viewMode={viewMode}
                                                    selected={selectedFileIds.has(file.id)}
                                                    onSelect={(multi) => selectFile(file.id, multi)}
                                                    onPlay={() => handleFileOpen(file)}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                ) : (
                                    <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-6 animate-fade-in sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                                        {displayFiles?.map((file) => (
                                            <FileCard
                                                key={file.id}
                                                file={file}
                                                viewMode={viewMode}
                                                selected={selectedFileIds.has(file.id)}
                                                onSelect={(multi) => selectFile(file.id, multi)}
                                                onPlay={() => handleFileOpen(file)}
                                            />
                                        ))}
                                    </div>
                                )
                            ) : (
                                !hasFolders && (
                                    <div className="grid min-h-[48vh] place-items-center animate-fade-in">
                                        <div className="max-w-sm text-center">
                                            <span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-md border border-white/10 bg-dark-900">
                                                <Film className="h-6 w-6 text-dark-500" />
                                            </span>
                                            <h2 className="display text-[30px] text-white">Nothing on this shelf</h2>
                                            <p className="mt-2 text-[15.5px] leading-relaxed text-dark-400">
                                                {searchQuery
                                                    ? `No films match “${searchQuery}”. Try a shorter title.`
                                                    : 'Send a film to the Telegram bot, or grab one from a connected group.'}
                                            </p>
                                            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                                                <button onClick={() => setActiveSection('grab')} className="btn-primary">
                                                    <Search className="h-4 w-4" />
                                                    Grab a film
                                                </button>
                                                {searchQuery && (
                                                    <button onClick={() => setSearchInput('')} className="btn-secondary">
                                                        Clear search
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )
                            )}

                            {hasFolders && !hasFiles && !isLoading && (
                                <p className="mt-6 font-mono text-[12px] text-dark-600">No files in this folder yet.</p>
                            )}

                            {/* Catalogue footer / infinite scroll */}
                            {filesSectionActive && (
                                <div className="mt-6 flex items-center justify-between gap-4 border-t border-white/10 pt-4 font-mono text-[12px] text-dark-600 tnum">
                                    <span>
                                        {isLoading
                                            ? 'Reading the shelf…'
                                            : `Showing ${allFiles.length}${filesList ? ` of ${filesList.total}` : ''}`}
                                    </span>
                                    {filesError && hasFiles ? (
                                        <button onClick={() => void refetchFiles()} className="inline-flex items-center gap-1.5 text-red-400 transition-colors hover:text-red-300">
                                            <RefreshCw className="h-3.5 w-3.5" />
                                            Failed to load more — retry
                                        </button>
                                    ) : isLoading && hasMore ? (
                                        <span className="h-3 w-3 animate-spin rounded-full border border-primary-500/30 border-t-primary-500" />
                                    ) : !hasMore && allFiles.length > 0 ? (
                                        <span>End of catalogue</span>
                                    ) : null}
                                </div>
                            )}

                            {activeSection !== 'files' && !hasFiles && !isLoading && (
                                <div className="mt-6">
                                    <button onClick={() => setActiveSection('files')} className="group inline-flex items-center gap-1 text-[14px] text-dark-500 transition-colors hover:text-white">
                                        Open the catalogue
                                        <ArrowUpRight className="lean h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}

                            {/* Rubber-band selection rectangle */}
                            {selectionBox?.active && (
                                <div
                                    className="pointer-events-none absolute z-50 rounded-sm border border-primary-500/40 bg-primary-500/10"
                                    style={{
                                        left: Math.min(selectionBox.x1, selectionBox.x2),
                                        top: Math.min(selectionBox.y1, selectionBox.y2),
                                        width: Math.abs(selectionBox.x1 - selectionBox.x2),
                                        height: Math.abs(selectionBox.y1 - selectionBox.y2),
                                    }}
                                />
                            )}
                        </div>
                    )}
                </div>
            </main>

            <SearchOverlay />
            <Toasts />

            {/* Floating selection bar */}
            {selectionCount > 0 && activeSection !== 'home' && activeSection !== 'grab' && (
                <div className="selection-bar anim-rise-sm">
                    <span className="font-mono text-[13.5px] text-dark-200 tnum">
                        {selectionCount} selected
                    </span>
                    <span className="h-5 w-px bg-white/15" />
                    <button
                        onClick={() => setMoveItems({ files: selectedFilesList, folders: selectedFoldersList })}
                        className="btn-secondary h-11 flex-1 px-3.5 text-[14px] sm:h-9 sm:flex-none"
                    >
                        <FolderInput className="h-4 w-4" />
                        Move
                    </button>
                    <button
                        onClick={() => setDeleteConfirm({ type: 'multiple', items: [...selectedFilesList, ...selectedFoldersList] })}
                        className="btn-secondary h-11 flex-1 px-3.5 text-[14px] text-red-400 hover:text-red-300 sm:h-9 sm:flex-none"
                    >
                        <Trash2 className="h-4 w-4" />
                        Delete
                    </button>
                    <button onClick={clearSelection} className="btn-icon" aria-label="Clear selection">
                        <X className="h-4 w-4" />
                    </button>
                </div>
            )}

            {/* Modals */}
            {showNewFolder && (
                <NewFolderModal
                    parentId={currentFolderId}
                    onClose={() => setShowNewFolder(false)}
                />
            )}

            {moveItems && (
                <MoveFileModal
                    items={moveItems}
                    onClose={() => setMoveItems(null)}
                />
            )}

            {deleteConfirm && (
                <DeleteConfirmModal
                    type={deleteConfirm.type}
                    count={deleteConfirm.items.length}
                    name={deleteConfirm.items.length === 1
                        ? (deleteConfirm.type === 'file' ? (deleteConfirm.items[0] as TelegramFile).file_name : (deleteConfirm.items[0] as Folder).name)
                        : undefined
                    }
                    onConfirm={handleDeleteConfirm}
                    onClose={() => setDeleteConfirm(null)}
                />
            )}

            {/* Rename modals */}
            <RenameModal
                isOpen={!!renameFile}
                onClose={() => setRenameFile(null)}
                onRename={handleRenameFile}
                currentName={renameFile?.file_name || ''}
                itemType="file"
            />

            <RenameModal
                isOpen={!!renameFolder}
                onClose={() => setRenameFolder(null)}
                onRename={handleRenameFolder}
                currentName={renameFolder?.name || ''}
                itemType="folder"
            />
        </div>
    );
}
