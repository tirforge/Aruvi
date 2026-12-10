/**
 * FileCard component - displays a single file in grid or list view
 */
import React from 'react';
import { Play, MoreVertical, Film, Music, FileText, Image } from 'lucide-react';
import { TelegramFile, formatFileSize, formatDuration, warmFile } from '../lib/api';
import { titleOf } from '../lib/title';
import { useAppStore } from '../lib/store';
import AuthImage from './AuthImage';

interface FileCardProps {
    file: TelegramFile;
    viewMode: 'grid' | 'list';
    selected: boolean;
    onSelect: (multi: boolean) => void;
    onPlay: () => void;
}

/** Title cleaning is shared with the shelves and search (../lib/title). */

function addedOf(iso: string): string {
    const normalized = /(Z|[+-]\d{2}:\d{2})$/i.test(iso) ? iso : iso + 'Z';
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
}

function FileCardImpl({
    file,
    viewMode,
    selected,
    onSelect,
    onPlay
}: FileCardProps) {
    // Narrow selectors: a whole-store subscription re-rendered EVERY card on
    // any store change (selection box drag, toasts, selection changes).
    const activeContextMenu = useAppStore((s) => s.activeContextMenu);
    const setActiveContextMenu = useAppStore((s) => s.setActiveContextMenu);

    // Check if this file's context menu is active
    const showMenu = activeContextMenu?.type === 'file' && activeContextMenu?.item.id === file.id;

    const handleContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!selected) {
            onSelect(false);
        }
        setActiveContextMenu({ type: 'file', item: file, x: e.clientX, y: e.clientY });
    };

    const handleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onSelect(e.ctrlKey || e.metaKey || e.shiftKey);
    };

    const handleDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onPlay();
    };

    // Opportunistic pre-roll: fire once the pointer rests on a film card so the
    // head/tail fetch overlaps with the time it takes to click Play.
    const handleWarm = () => {
        if (file.file_type === 'video') warmFile(file.id);
    };

    const art = file.file_type === 'image' ? file.stream_url : file.thumbnail_url;

    const progress = file.last_pos && file.duration && (file.last_pos / file.duration > 0.05)
        ? Math.min(100, (file.last_pos / file.duration) * 100)
        : 0;

    const getIcon = (size: 'sm' | 'lg' = 'lg') => {
        const cls = size === 'lg' ? 'h-8 w-8' : 'h-4 w-4';
        switch (file.file_type) {
            case 'video': return <Film className={`${cls} text-primary-400`} />;
            case 'audio': return <Music className={`${cls} text-pink-400`} />;
            case 'image': return <Image className={`${cls} text-emerald-400`} />;
            default: return <FileText className={`${cls} text-blue-400`} />;
        }
    };

    const openMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (showMenu) {
            setActiveContextMenu(null);
        } else {
            const rect = e.currentTarget.getBoundingClientRect();
            setActiveContextMenu({ type: 'file', item: file, x: rect.right, y: rect.bottom });
        }
    };

    const menuButton = (
        <button
            onClick={openMenu}
            className={`btn-icon shrink-0 ${showMenu ? 'bg-white/10 text-white opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100'}`}
            aria-label="File actions"
        >
            <MoreVertical className="h-[18px] w-[18px]" />
        </button>
    );

    if (viewMode === 'list') {
        return (
            <div
                className={`row-grid group relative cursor-pointer border-b border-white/[0.07] px-3 py-2.5 transition-colors ${
                    selected ? 'bg-white/[0.045]' : 'hover:bg-white/[0.025]'
                }`}
                draggable
                onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', String(file.id));
                    e.dataTransfer.setData('application/json', JSON.stringify({ type: 'file', id: file.id }));
                }}
                onClick={handleClick}
                onContextMenu={handleContextMenu}
                onDoubleClick={handleDoubleClick}
                onMouseEnter={handleWarm} onTouchStart={handleWarm} onFocus={handleWarm}
                data-file-id={file.id}
            >
                {selected && <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] bg-primary-500" />}

                {/* Thumb must fit the .row-grid first column at every width:
                    68px (<=640) / 92px (<=1024) / 112px desktop — the old fixed
                    112px overflowed the narrower columns. */}
                <span className="relative block h-[38px] w-[68px] overflow-hidden rounded-[4px] border border-white/[0.06] bg-dark-850 min-[641px]:h-[51px] min-[641px]:w-[92px] min-[1025px]:h-[60px] min-[1025px]:w-[112px]">
                    {art ? (
                        <AuthImage src={art} alt="" className="h-full w-full object-cover" />
                    ) : (
                        <span className="grid h-full w-full place-items-center">{getIcon()}</span>
                    )}
                    {file.file_type !== 'image' && art ? (
                        <span className="absolute inset-0 grid place-items-center bg-black/0 opacity-0 transition-all group-hover:bg-black/25 group-hover:opacity-100">
                            <Play className="h-4 w-4 text-white" fill="currentColor" />
                        </span>
                    ) : null}
                </span>

                <span className="min-w-0">
                    <span className={`block truncate font-display text-[16px] leading-tight transition-colors sm:text-[18px] ${
                        selected ? 'text-white' : 'text-dark-200 group-hover:text-white'
                    }`} title={file.file_name}>
                        {titleOf(file.file_name)}
                    </span>
                    {progress > 0 ? (
                        <span className="mt-1.5 flex items-center gap-2">
                            <span className="h-[2px] w-20 overflow-hidden bg-white/15">
                                <span className="block h-full bg-primary-500" style={{ width: `${progress}%` }} />
                            </span>
                            <span className="font-mono text-[12.5px] text-primary-400 tnum">{Math.round(progress)}%</span>
                        </span>
                    ) : (
                        <span className="mt-1.5 block font-mono text-[12.5px] text-dark-600 tnum">
                            {formatFileSize(file.file_size)}
                        </span>
                    )}
                </span>

                <span className="col-type flex items-center gap-1.5 font-mono text-[12.5px] text-dark-500">
                    {getIcon('sm')}
                    <span className="capitalize">{file.file_type}</span>
                </span>

                <span className="text-right font-mono text-[12px] text-dark-400 tnum">
                    {file.duration ? formatDuration(file.duration) : '—'}
                </span>

                <span className="col-size text-right font-mono text-[12px] text-dark-300 tnum">
                    {formatFileSize(file.file_size)}
                </span>

                <span className="col-added text-right font-mono text-[12.5px] text-dark-500 tnum">
                    {addedOf(file.created_at)}
                </span>

                <span className="flex justify-end">{menuButton}</span>
            </div>
        );
    }

    // Grid view — a frame, not a padded card
    return (
        <div
            className="group relative min-w-0 cursor-pointer select-none"
            draggable
            onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', String(file.id));
                e.dataTransfer.setData('application/json', JSON.stringify({ type: 'file', id: file.id }));
            }}
            onClick={handleClick}
            onContextMenu={handleContextMenu}
            onDoubleClick={handleDoubleClick}
            onMouseEnter={handleWarm} onTouchStart={handleWarm} onFocus={handleWarm}
            data-file-id={file.id}
        >
            <div className={`relative aspect-video overflow-hidden rounded-[5px] border bg-dark-850 transition-colors duration-200 ${
                selected
                    ? 'border-primary-500/80'
                    : 'border-white/10 group-hover:border-white/25'
            }`}>
                {art ? (
                    <AuthImage
                        src={art}
                        alt=""
                        className="h-full w-full object-cover"
                    />
                ) : (
                    <div className="grid h-full w-full place-items-center">{getIcon()}</div>
                )}

                {art ? (
                    <div className="absolute inset-0 bg-black/0 transition-colors duration-200 group-hover:bg-black/25" />
                ) : null}

                {(file.file_type === 'video' || file.file_type === 'audio' || file.file_type === 'image') && (
                    <div className="absolute inset-0 grid place-items-center opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
                        <span className="grid h-10 w-10 place-items-center rounded-full bg-white text-[#08090a]">
                            <Play className="ml-0.5 h-4 w-4" fill="currentColor" />
                        </span>
                    </div>
                )}

                {file.duration && (
                    <span className="absolute bottom-1.5 right-1.5 rounded-[3px] bg-black/75 px-1.5 py-0.5 font-mono text-[12.5px] text-[#f2efe9] tnum">
                        {formatDuration(file.duration)}
                    </span>
                )}

                {selected && (
                    <span className="absolute left-2 top-2 grid h-5 w-5 place-items-center rounded-[4px] bg-primary-500">
                        <span className="h-2 w-2 rounded-[1px] bg-white" />
                    </span>
                )}

                {progress > 0 && (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] bg-black/50">
                        <span className="block h-full bg-primary-500" style={{ width: `${progress}%` }} />
                    </span>
                )}
            </div>

            <div className="mt-2 flex items-start gap-1.5">
                <div className="min-w-0 flex-1">
                    <p
                        className={`truncate font-display text-[15px] leading-tight transition-colors sm:text-[18px] ${
                            selected ? 'text-white' : 'text-dark-200 group-hover:text-white'
                        }`}
                        title={file.file_name}
                    >
                        {titleOf(file.file_name)}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-dark-500 tnum sm:text-[12.5px]">
                        <span className="capitalize">{file.file_type}</span>
                        <span className="mx-1 text-dark-700">·</span>
                        {formatFileSize(file.file_size)}
                        {progress > 0 ? (
                            <>
                                <span className="mx-1 text-dark-700">·</span>
                                <span className="text-primary-400">{Math.round(progress)}%</span>
                            </>
                        ) : null}
                    </p>
                </div>
                {menuButton}
            </div>
        </div>
    );
}

// Function props are re-created by the parent on every render; they only
// capture the same stable store actions each time, so compare by value props.
export default React.memo(
    FileCardImpl,
    (prev, next) => prev.file === next.file && prev.viewMode === next.viewMode && prev.selected === next.selected
);
