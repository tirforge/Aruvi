/**
 * MoveFileModal - modal for selecting a destination folder
 */
import { useState, useEffect, useRef } from 'react';
import { X, Folder as FolderIcon, ChevronRight, Home } from 'lucide-react';
import { useFolderTree, TelegramFile, Folder, useMoveFiles, useMoveFolders } from '../lib/api';
import { useAppStore } from '../lib/store';
import { useFocusReturn } from '../lib/useFocusReturn';

interface MoveFileModalProps {
    items: { files: TelegramFile[]; folders: Folder[] };
    onClose: () => void;
}

export default function MoveFileModal({ items, onClose }: MoveFileModalProps) {
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const { data: folderTree, isLoading } = useFolderTree();
    const { mutateAsync: moveFiles, isPending: isFilesPending } = useMoveFiles();
    const { mutateAsync: moveFolders, isPending: isFoldersPending } = useMoveFolders();
    const addToast = useAppStore((s) => s.addToast);
const clearSelection = useAppStore((s) => s.clearSelection);
    // Return focus to the opener (Move menu item) on close.
    useFocusReturn();

    const isPending = isFilesPending || isFoldersPending;
    const totalItems = items.files.length + items.folders.length;

    // Guarded close while a move POST is in flight + own Escape listener so
    // FileBrowser's unguarded global handler can't bypass the guard.
    const pendingRef = useRef(isPending);
    pendingRef.current = isPending;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const safeClose = () => { if (!pendingRef.current) onCloseRef.current(); };
    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                safeClose();
            }
        };
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, []);

    const handleMove = async () => {
        try {
            if (items.folders.length > 0) {
                // Prevent moving a folder into itself or any of its descendants.
                // Validate before any mutation is dispatched.
                const folderIds = new Set(items.folders.map(f => f.id));
                const descendants = new Set<number>();
                const collectSubtree = (nodes: Folder[] | undefined) => {
                    nodes?.forEach(n => {
                        descendants.add(n.id);
                        collectSubtree(n.children);
                    });
                };
                // Descend the tree; anything under a moved folder (not itself
                // another moved folder) is an invalid destination.
                const findMoved = (nodes: Folder[] | undefined) => {
                    nodes?.forEach(n => {
                        if (folderIds.has(n.id)) {
                            collectSubtree(n.children);
                        } else {
                            findMoved(n.children);
                        }
                    });
                };
                findMoved(folderTree);
                if (selectedId != null && (folderIds.has(selectedId) || descendants.has(selectedId))) {
                    addToast('Cannot move a folder into itself or its subfolder', 'error');
                    return;
                }
            }

            const promises = [];
            if (items.files.length > 0) {
                promises.push(moveFiles({ ids: items.files.map(f => f.id), folderId: selectedId }));
            }
            if (items.folders.length > 0) {
                promises.push(moveFolders({ ids: items.folders.map(f => f.id), folderId: selectedId }));
            }

            await Promise.all(promises);
            addToast(`Moved ${totalItems} item(s) successfully`);
            clearSelection();
            onClose();
        } catch (error) {
            addToast('Failed to move items', 'error');
        }
    };

    return (
        <div
            onClick={(e) => { if (e.target === e.currentTarget) safeClose(); }}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); safeClose(); } }}
            tabIndex={-1}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 animate-fade-in">
            <div className="glass-panel w-full max-w-md overflow-hidden animate-scale-in">
                <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
                    <div>
                        <p className="eyebrow">Relocate</p>
                        <h2 className="display mt-1 text-[24px] text-white">
                            Move {totalItems} item{totalItems !== 1 ? 's' : ''}
                        </h2>
                    </div>
                    <button onClick={safeClose} className="btn-icon" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="px-6 pb-4">
                    <p className="mb-2 font-mono text-[11px] text-dark-500">
                        Select a destination
                    </p>

                    <div className="max-h-64 overflow-y-auto rounded-md border border-white/10 bg-dark-900">
                        {/* Root option */}
                        <button
                            onClick={() => setSelectedId(null)}
                            className={`flex w-full items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-left text-[14px] transition-colors hover:bg-white/[0.04] ${
                                selectedId === null ? 'bg-primary-500/[0.08] text-primary-400' : 'text-dark-300'
                            }`}
                        >
                            <Home className="h-3.5 w-3.5" />
                            <span>Root — no folder</span>
                        </button>

                        {isLoading ? (
                            <div className="p-4 text-center font-mono text-[11.5px] text-dark-500">Loading…</div>
                        ) : (
                            folderTree?.map((folder) => (
                                <FolderTreeItem
                                    key={folder.id}
                                    folder={folder}
                                    selectedId={selectedId}
                                    onSelect={setSelectedId}
                                    depth={0}
                                />
                            ))
                        )}
                    </div>
                </div>

                <div className="flex justify-end gap-2 border-t border-white/10 px-6 py-4">
                    <button
                        onClick={safeClose}
                        className="btn-secondary h-9 px-4 text-[13.5px]"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleMove}
                        disabled={isPending}
                        className="btn-primary h-9 px-4 text-[13.5px]"
                    >
                        {isPending ? (
                            <>
                                <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current/30 border-t-current" />
                                Moving…
                            </>
                        ) : 'Move here'}
                    </button>
                </div>
            </div>
        </div>
    );
}

function FolderTreeItem({ folder, selectedId, onSelect, depth }: {
    folder: Folder;
    selectedId: number | null;
    onSelect: (id: number) => void;
    depth: number;
}) {
    const [expanded, setExpanded] = useState(true);
    const hasChildren = folder.children && folder.children.length > 0;

    return (
        <div>
            {/* Row is a plain div with two sibling buttons: an interactive
                toggle nested inside the select <button> is invalid HTML and
                unreachable by keyboard, so expand and select are peers. */}
            <div
                className={`flex w-full items-center gap-2 border-b border-white/[0.05] px-4 py-2 transition-colors hover:bg-white/[0.04] ${
                    selectedId === folder.id ? 'bg-primary-500/[0.08] text-primary-400' : 'text-dark-300'
                }`}
                style={{ paddingLeft: `${16 + depth * 16}px` }}
            >
                {hasChildren ? (
                    <button
                        type="button"
                        onClick={() => setExpanded(!expanded)}
                        aria-expanded={expanded}
                        aria-label={expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
                        className="shrink-0 rounded p-0.5 transition-colors hover:bg-white/10"
                    >
                        <ChevronRight className={`h-3 w-3 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    </button>
                ) : (
                    <div className="w-4 shrink-0" aria-hidden="true" />
                )}
                <button
                    type="button"
                    onClick={() => onSelect(folder.id)}
                    aria-pressed={selectedId === folder.id}
                    aria-label={`Select ${folder.name}`}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-[14px]"
                >
                    <FolderIcon className="h-3.5 w-3.5 shrink-0 text-primary-400" />
                    <span className="truncate">{folder.name}</span>
                    <span className="ml-auto shrink-0 font-mono text-[11px] text-dark-500 tnum">{folder.file_count}</span>
                </button>
            </div>

            {expanded && hasChildren && folder.children?.map((child) => (
                <FolderTreeItem
                    key={child.id}
                    folder={child}
                    selectedId={selectedId}
                    onSelect={onSelect}
                    depth={depth + 1}
                />
            ))}
        </div>
    );
}
