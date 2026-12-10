/**
 * SearchOverlay — one search across the whole library.
 *
 * Opens from the rail, the menu (⌘K / Ctrl+K) or the catalogue. It reads
 * /files?search= (already served by the backend), never a new endpoint.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, CornerDownLeft, ArrowUpRight, Film } from 'lucide-react';
import { useFiles, formatDuration, formatFileSize, type TelegramFile } from '../lib/api';
import { titleOf } from '../lib/title';
import { useAppStore } from '../lib/store';
import { useFocusReturn } from '../lib/useFocusReturn';
import AuthImage from './AuthImage';

function progressOf(file: TelegramFile): number {
    if (!file.last_pos || !file.duration) return 0;
    return Math.min(100, Math.max(0, (file.last_pos / file.duration) * 100));
}

function isPlayable(file: TelegramFile): boolean {
    return file.file_type === 'video' || file.file_type === 'audio' || file.file_type === 'image';
}

export default function SearchOverlay() {
    const isSearchOpen = useAppStore((s) => s.isSearchOpen);
    const setSearchOpen = useAppStore((s) => s.setSearchOpen);

    // ⌘K / Ctrl+K from anywhere.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setSearchOpen(!useAppStore.getState().isSearchOpen);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [setSearchOpen]);

    if (!isSearchOpen) return null;
    return <SearchDialog onClose={() => setSearchOpen(false)} />;
}

function SearchDialog({ onClose }: { onClose: () => void }) {
    const [query, setQuery] = useState('');
    const [debounced, setDebounced] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const setPreviewFile = useAppStore((s) => s.setPreviewFile);
    const setActiveSection = useAppStore((s) => s.setActiveSection);
    const setSearchQuery = useAppStore((s) => s.setSearchQuery);
    const addToast = useAppStore((s) => s.addToast);
    useFocusReturn();

    // Debounce the request; the field stays instant.
    useEffect(() => {
        const t = setTimeout(() => setDebounced(query.trim()), 220);
        return () => clearTimeout(t);
    }, [query]);

    const enabled = debounced.length >= 2;
    const { data, isFetching } = useFiles(null, undefined, enabled ? debounced : undefined, 1, enabled);
    const results = useMemo(() => (enabled ? data?.files ?? [] : []), [data, enabled]);

    useEffect(() => {
        setActiveIndex(0);
    }, [debounced]);

    // Keep the active row in view while arrowing through results.
    useEffect(() => {
        const row = listRef.current?.querySelector<HTMLElement>(`[data-result-index="${activeIndex}"]`);
        row?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex]);

    // Lock the page behind the overlay.
    useEffect(() => {
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = previous; };
    }, []);

    const openFile = useCallback((file: TelegramFile) => {
        if (!isPlayable(file)) {
            addToast('Only films, audio and images can be opened here', 'info');
            return;
        }
        setPreviewFile(file);
        onClose();
    }, [setPreviewFile, addToast, onClose]);

    const openFullSearch = useCallback(() => {
        if (!query.trim()) return;
        setActiveSection('files');
        setSearchQuery(query.trim());
        onClose();
    }, [query, setActiveSection, setSearchQuery, onClose]);

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => (results.length ? Math.min(results.length - 1, i + 1) : 0));
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => Math.max(0, i - 1));
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            if (results[activeIndex]) openFile(results[activeIndex]);
            else openFullSearch();
        }
    };

    return (
        <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label="Search the library">
            <div className="absolute inset-0 bg-black/60 animate-fade-in" onClick={onClose} />

            <div className="anim-overlay relative mx-auto mt-3 w-[calc(100%-1rem)] max-w-[780px] sm:mt-[7vh] sm:w-[calc(100%-2rem)]">
                <div className="glass-panel overflow-hidden">
                    <div className="flex h-16 items-center gap-2 border-b border-white/10 px-4 sm:gap-3 sm:px-6">
                        <Search className="h-5 w-5 shrink-0 text-dark-400" />
                        <input
                            ref={inputRef}
                            autoFocus
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder="Search films, series, music…"
                            className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-white outline-none placeholder:text-dark-500"
                            aria-label="Search query"
                            spellCheck={false}
                        />
                        {isFetching && (
                            <span className="h-4 w-4 animate-spin rounded-full border border-primary-500/30 border-t-primary-400" />
                        )}
                        {query && (
                            <button onClick={() => setQuery('')} className="btn-icon" aria-label="Clear search">
                                <X className="h-4 w-4" />
                            </button>
                        )}
                        <button onClick={onClose} className="btn-icon grid" aria-label="Close search">
                            <X className="h-[18px] w-[18px]" />
                        </button>
                        <kbd className="hidden rounded border border-white/10 px-2 py-1 font-mono text-[11.5px] text-dark-500 sm:block">
                            ESC
                        </kbd>
                    </div>

                    <div ref={listRef} className="max-h-[58dvh] overflow-y-auto sm:max-h-[58vh]">
                        {!enabled && (
                            <div className="px-4 py-12 text-center sm:px-6">
                                <p className="display text-[22px] text-white sm:text-[24px]">Search the library</p>
                                <p className="mt-2 font-mono text-[11.5px] leading-relaxed text-dark-500">
                                    Type at least two characters · titles, series, music
                                </p>
                            </div>
                        )}

                        {enabled && isFetching && results.length === 0 && (
                            <div className="stagger">
                                {[0, 1, 2, 3, 4].map((i) => (
                                    <div key={i} className="flex items-center gap-3 border-b border-white/5 px-4 py-3.5 sm:gap-4 sm:px-6">
                                        <div className="skeleton h-3 w-5" />
                                        <div className="skeleton h-11 w-[76px]" />
                                        <div className="flex-1 space-y-2">
                                            <div className="skeleton h-4 w-2/3" />
                                            <div className="skeleton h-3 w-1/4" />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {enabled && !isFetching && results.length === 0 && (
                            <div className="px-4 py-12 text-center sm:px-6">
                                <Film className="mx-auto mb-3 h-7 w-7 text-dark-600" />
                                <p className="display text-[21px] text-white sm:text-[23px]">No films match “{debounced}”</p>
                                <p className="mt-2 text-[14px] text-dark-500">Try a shorter title, or search the grabber.</p>
                            </div>
                        )}

                        {results.length > 0 && (
                            <div className="stagger">
                                {results.map((file, index) => {
                                    const art = file.thumbnail_url || (file.file_type === 'image' ? file.stream_url : null);
                                    const progress = progressOf(file);
                                    return (
                                        <button
                                            key={file.id}
                                            data-result-index={index}
                                            onMouseEnter={() => setActiveIndex(index)}
                                            onClick={() => openFile(file)}
                                            className={`row-grid w-full px-4 py-3 text-left transition-colors [grid-template-columns:56px_minmax(0,1fr)_auto] sm:px-6 sm:[grid-template-columns:24px_76px_minmax(0,1fr)_auto] ${
                                                index === activeIndex ? 'bg-white/[0.05]' : ''
                                            }`}
                                        >
                                            <span className={`hidden font-mono text-[11px] tnum sm:block ${index === activeIndex ? 'text-primary-400' : 'text-dark-600'}`}>
                                                {String(index + 1).padStart(2, '0')}
                                            </span>
                                            <span className="relative block h-11 w-14 overflow-hidden rounded-[4px] border border-white/10 bg-dark-850 sm:w-[76px]">
                                                {art ? (
                                                    <AuthImage src={art} alt="" className="h-full w-full object-cover" />
                                                ) : (
                                                    <span className="grid h-full w-full place-items-center">
                                                        <Film className="h-4 w-4 text-dark-600" />
                                                    </span>
                                                )}
                                            </span>
                                            <span className="min-w-0">
                                                <span className="block truncate font-display text-[15px] leading-tight text-white sm:text-[17px]">
                                                    {titleOf(file.file_name)}
                                                </span>
                                                <span className="mt-1 flex items-center gap-2 font-mono text-[11.5px] text-dark-500 tnum">
                                                    <span className="capitalize">{file.file_type}</span>
                                                    <span className="text-dark-700">·</span>
                                                    <span>{formatFileSize(file.file_size)}</span>
                                                    {file.duration ? (
                                                        <>
                                                            <span className="text-dark-700">·</span>
                                                            <span>{formatDuration(file.duration)}</span>
                                                        </>
                                                    ) : null}
                                                    {progress > 5 ? (
                                                        <>
                                                            <span className="text-dark-700">·</span>
                                                            <span className="text-primary-400">{Math.round(progress)}%</span>
                                                        </>
                                                    ) : null}
                                                </span>
                                            </span>
                                            <span className={`flex items-center gap-1.5 font-mono text-[11.5px] ${index === activeIndex ? 'text-dark-200' : 'text-dark-600'}`}>
                                                {index === activeIndex ? <CornerDownLeft className="h-3.5 w-3.5" /> : null}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-3 border-t border-white/10 px-4 py-2 sm:px-6 sm:py-3">
                        <span className="font-mono text-[11px] text-dark-500 tnum">
                            {enabled
                                ? `${results.length}${data && data.total > results.length ? ` of ${data.total}` : ''} result${results.length === 1 ? '' : 's'}`
                                : 'Aruvi · private library'}
                        </span>
                        <div className="flex items-center gap-3">
                            <span className="hidden font-mono text-[11.5px] text-dark-600 sm:block">↑↓ move · ↵ open</span>
                            <button
                                onClick={openFullSearch}
                                disabled={!query.trim()}
                                className="inline-flex min-h-11 items-center gap-1 px-2 font-mono text-[11px] text-dark-400 transition-colors hover:text-white disabled:opacity-40 sm:min-h-0 sm:px-0"
                            >
                                Full search
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
