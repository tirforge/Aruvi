/**
 * FolderCard component - displays a folder in grid or list view with drag-drop support
 */
import React, { useState } from 'react';
import { Folder as FolderIcon, MoreVertical, ChevronRight } from 'lucide-react';
import { Folder } from '../lib/api';
import { useAppStore } from '../lib/store';

interface FolderCardProps {
    folder: Folder;
    viewMode: 'grid' | 'list';
    selected?: boolean;
    onSelect?: (multi: boolean) => void;
    onOpen: () => void;
    onFileDrop: (fileId: number, folderId: number) => void;
    onFolderDrop?: (folderId: number, targetFolderId: number) => void;
}

function FolderCardImpl({ folder, viewMode, selected, onSelect, onOpen, onFileDrop, onFolderDrop }: FolderCardProps) {
    const [isDragOver, setIsDragOver] = useState(false);
    const activeContextMenu = useAppStore((s) => s.activeContextMenu);
    const setActiveContextMenu = useAppStore((s) => s.setActiveContextMenu);

    // Check if this folder's context menu is active
    const showMenu = activeContextMenu?.type === 'folder' && activeContextMenu?.item.id === folder.id;

    const handleContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setActiveContextMenu({ type: 'folder', item: folder, x: e.clientX, y: e.clientY });
    };

    const handleClick = (e: React.MouseEvent) => {
        if (onSelect && (e.ctrlKey || e.metaKey || e.shiftKey)) {
            e.preventDefault();
            e.stopPropagation();
            onSelect(true);
        } else {
            onOpen();
        }
    };

    // Drop handlers
    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setIsDragOver(true);
    };

    const handleDragLeave = () => {
        setIsDragOver(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);

        // File cards publish both `application/json` ({type:'file', id}) and a
        // `text/plain` file id; folder cards publish only `application/json`
        // ({type:'folder', id}). Accept the JSON payload first, then fall back
        // to the raw numeric file id from text/plain.
        let handled = false;
        try {
            const data = JSON.parse(e.dataTransfer.getData('application/json'));
            if (data?.id && data.type === 'file') {
                onFileDrop(data.id, folder.id);
                handled = true;
            } else if (data?.id && data.type === 'folder' && data.id !== folder.id) {
                // Dropping a folder onto itself would be a no-op cycle.
                onFolderDrop?.(data.id, folder.id);
                handled = true;
            }
        } catch {
            // Not JSON — fall through to the plain-text fallback below.
        }
        if (!handled) {
            const plain = e.dataTransfer.getData('text/plain').trim();
            if (/^\d+$/.test(plain)) {
                onFileDrop(Number(plain), folder.id);
            } else {
                console.error('Invalid drop data');
            }
        }
    };

    const menuButton = (
        <button
            onClick={(e) => {
                e.stopPropagation();
                if (showMenu) {
                    setActiveContextMenu(null);
                } else {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setActiveContextMenu({ type: 'folder', item: folder, x: rect.right, y: rect.bottom });
                }
            }}
            className={`btn-icon shrink-0 ${showMenu ? 'bg-white/10 text-white opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'}`}
            aria-label="Folder actions"
        >
            <MoreVertical className="h-[18px] w-[18px]" />
        </button>
    );

    if (viewMode === 'list') {
        return (
            <div
                className={`group flex cursor-pointer items-center gap-3 border-b border-white/[0.07] px-3 py-2.5 transition-colors ${
                    isDragOver
                        ? 'drag-over'
                        : selected
                            ? 'bg-white/[0.045]'
                            : 'hover:bg-white/[0.025]'
                }`}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/json', JSON.stringify({ type: 'folder', id: folder.id }))}
                onClick={handleClick}
                onContextMenu={handleContextMenu}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                data-folder-id={folder.id}
            >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded border border-white/10 bg-dark-850">
                    <FolderIcon className={`h-5 w-5 ${selected ? 'text-primary-400' : 'text-dark-500'}`} />
                </span>
                <span className={`min-w-0 flex-1 truncate text-[16px] sm:text-[18px] ${selected ? 'text-white' : 'text-dark-200 group-hover:text-white'}`}>
                    {folder.name}
                </span>
                <span className="font-mono text-[11px] text-dark-500 tnum">
                    {folder.file_count} {folder.file_count === 1 ? 'file' : 'files'}
                </span>
                {menuButton}
                <ChevronRight className="h-4 w-4 shrink-0 text-dark-600 transition-colors group-hover:text-dark-300" />
            </div>
        );
    }

    // Grid view — a drawer, not a cover
    return (
        <div
            className={`group relative flex min-w-0 cursor-pointer items-center gap-3.5 rounded-md border px-4 py-4 transition-colors duration-150 ${
                isDragOver
                    ? 'drag-over'
                    : selected
                        ? 'border-primary-500/60 bg-primary-500/[0.06]'
                        : 'border-white/10 bg-dark-900 hover:border-white/25 hover:bg-dark-850'
            }`}
            draggable
            onDragStart={(e) => e.dataTransfer.setData('application/json', JSON.stringify({ type: 'folder', id: folder.id }))}
            onClick={handleClick}
            onContextMenu={handleContextMenu}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            data-folder-id={folder.id}
            title={folder.name}
        >
            <FolderIcon className={`h-5 w-5 shrink-0 transition-colors ${
                selected || isDragOver ? 'text-primary-400' : 'text-dark-500 group-hover:text-primary-400'
            }`} />

            <span className={`min-w-0 flex-1 truncate text-[17px] leading-tight transition-colors ${
                selected ? 'text-white' : 'text-dark-100 group-hover:text-white'
            }`}>
                {folder.name}
            </span>

            {selected && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary-500" />}

            <span className="shrink-0 font-mono text-[11px] text-dark-500 tnum">{folder.file_count}</span>

            {menuButton}
        </div>
    );
}

// Value-props comparison only (see FileCard): the callback props capture the
// same stable store actions on every parent render.
export default React.memo(
    FolderCardImpl,
    (prev, next) => prev.folder === next.folder && prev.viewMode === next.viewMode && prev.selected === next.selected
);
