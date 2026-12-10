/**
 * HomeView — the programme.
 *
 * A full-bleed "now showing" still, an asymmetric wall of recent frames,
 * and the library as a numbered programme list. Everything reads from
 * endpoints that already exist (/files/recent, /files/continue-watching,
 * /files?file_type=video, /folders, /storage) — no new API.
 */
import { useMemo } from 'react';
import { ArrowUpRight, Film, Folder as FolderIcon, Play, Search, Upload } from 'lucide-react';
import { TelegramFile, Folder, useFiles, useStorageStats, formatDuration, formatFileSize, warmFile } from '../lib/api';
import { titleOf } from '../lib/title';
import AuthImage from './AuthImage';

type SectionId = 'home' | 'files' | 'recent' | 'continue_watching' | 'grab';

interface HomeViewProps {
    continueWatching: TelegramFile[];
    recentFiles: TelegramFile[];
    folders: Folder[];
    isLoading: boolean;
    onPlay: (file: TelegramFile) => void;
    onOpenFolder: (folder: Folder) => void;
    onOpenSection: (section: SectionId) => void;
    onOpenVideos: () => void;
}

/** 0–100, or 0 when there is nothing worth showing. */
function progressOf(file: TelegramFile): number {
    if (!file.last_pos || !file.duration) return 0;
    return Math.min(100, Math.max(0, (file.last_pos / file.duration) * 100));
}

// Release noise that adds nothing to a title on a shelf.
// (Title cleaning lives in ../lib/title so every card agrees.)

/** 90% of the runtime counts as watched; two hours is the no-runtime fallback. */
const WATCH_COMPLETE_RATIO = 0.9;
const WATCH_COMPLETE_SECONDS = 2 * 60 * 60;

/** True when the backend would treat this film as finished. */
function isFinished(file: TelegramFile): boolean {
    const position = file.last_pos ?? 0;
    if (file.duration && file.duration > 0) {
        return position >= file.duration * WATCH_COMPLETE_RATIO;
    }
    return position >= WATCH_COMPLETE_SECONDS;
}

function isPlayable(file: TelegramFile): boolean {
    return file.file_type === 'video' || file.file_type === 'audio' || file.file_type === 'image';
}

function artOf(file: TelegramFile): string | null {
    if (file.file_type === 'image') return file.stream_url;
    return file.thumbnail_url || null;
}

export default function HomeView({
    continueWatching,
    recentFiles,
    folders,
    isLoading,
    onPlay,
    onOpenFolder,
    onOpenSection,
    onOpenVideos,
}: HomeViewProps) {
    // Movies shelf: the video filter of the existing list endpoint.
    const { data: videoList, isLoading: videosLoading } = useFiles(null, 'video', undefined, 1, true);
    const { data: storage } = useStorageStats();
    const movies = videoList?.files ?? [];

    // A film watched past 90% of its runtime is treated as finished: the
    // backend drops it from continue-watching, and this guard keeps the shelf
    // honest while a cached response is still on screen.
    const watching = useMemo(
        () => continueWatching.filter((f) => progressOf(f) > 5 && !isFinished(f)),
        [continueWatching]
    );

    // The hero leads with a new arrival; continue-watching is the fallback.
    const hero = useMemo(() => {
        const withArt = (list: TelegramFile[]) =>
            list.find((f) => f.file_type === 'video' && f.thumbnail_url);
        return (
            withArt(recentFiles) ||
            withArt(watching) ||
            recentFiles.find((f) => isPlayable(f)) ||
            watching[0] ||
            movies[0]
        );
    }, [watching, recentFiles, movies]);

    const heroProgress = hero ? progressOf(hero) : 0;

    // The wall: nine distinct frames, the first one large.
    const wall = useMemo(() => {
        const pool = [...recentFiles, ...movies, ...watching];
        const seen = new Set<number>();
        const out: TelegramFile[] = [];
        for (const file of pool) {
            if (file.id === hero?.id || seen.has(file.id)) continue;
            seen.add(file.id);
            out.push(file);
            if (out.length === 9) break;
        }
        return out;
    }, [recentFiles, movies, watching, hero]);

    // Up next: what you were already watching, then the newest films.
    const upNext = useMemo(() => {
        const pool = [...watching, ...recentFiles, ...movies];
        const seen = new Set<number>([hero?.id ?? -1]);
        const out: TelegramFile[] = [];
        for (const file of pool) {
            if (seen.has(file.id) || !isPlayable(file)) continue;
            seen.add(file.id);
            out.push(file);
            if (out.length === 3) break;
        }
        return out;
    }, [watching, recentFiles, movies, hero]);

    // The programme: the newest arrivals, numbered.
    const programme = useMemo(() => {
        const pool = [...recentFiles, ...movies];
        const seen = new Set<number>();
        const out: TelegramFile[] = [];
        for (const file of pool) {
            if (seen.has(file.id)) continue;
            seen.add(file.id);
            out.push(file);
            if (out.length === 8) break;
        }
        return out;
    }, [recentFiles, movies]);

    const loading = isLoading || videosLoading;
    const empty = !loading && recentFiles.length === 0 && movies.length === 0 && folders.length === 0;

    if (empty) {
        return (
            <div className="grid min-h-[78dvh] place-items-center px-4 py-16 sm:px-6 sm:py-20">
                <div className="anim-rise max-w-md text-center">
                    <span className="mx-auto mb-5 grid h-12 w-12 place-items-center rounded-md border border-white/10 bg-dark-900">
                        <Film className="h-5 w-5 text-dark-400" />
                    </span>
                    <h1 className="display text-[30px] text-white sm:text-[38px]">The library is empty</h1>
                    <p className="mt-2.5 text-[15px] leading-relaxed text-dark-400">
                        Send a film to the Telegram bot and it lands here, ready to stream.
                    </p>
                    <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                        <button onClick={() => onOpenSection('files')} className="btn-primary w-full sm:w-auto">
                            <Upload className="h-4 w-4" />
                            Browse files
                        </button>
                        <button onClick={() => onOpenSection('grab')} className="btn-secondary w-full sm:w-auto">
                            <Search className="h-4 w-4" />
                            Search movies
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (loading && !hero) {
        return (
            <div className="anim-fade-in">
                <div className="skeleton h-[clamp(400px,60dvh,560px)] w-full rounded-none sm:h-[clamp(460px,64vh,700px)]" />
                <div className="px-4 pt-9 sm:px-10 sm:pt-12 lg:px-14">
                    <div className="skeleton mb-4 h-5 w-40" />
                    <div className="wall">
                        {[...Array(9)].map((_, i) => (
                            <div key={i} className={`skeleton aspect-[4/3] min-[721px]:aspect-auto ${i === 0 ? 'col-span-2 row-span-2 max-[1023px]:col-span-1 max-[1023px]:row-span-1' : ''}`} />

                        ))}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="pb-0">
            {/* ----------------------------------------------------------
                Now showing
                ---------------------------------------------------------- */}
            <section className="hero-stage">
                {hero && artOf(hero) ? (
                    <AuthImage
                        src={artOf(hero)!}
                        alt={titleOf(hero.file_name)}
                        className="absolute inset-0 h-full w-full object-cover"
                    />
                ) : (
                    <div className="absolute inset-0 grid place-items-center">
                        <Film className="h-24 w-24 text-white/[0.06]" />
                    </div>
                )}
                <div className="hero-scrim absolute inset-0" />

                <div className="relative z-10 flex h-full items-end">
                    <div className="flex w-full items-end justify-between gap-10 px-4 pb-8 sm:px-10 sm:pb-10 lg:px-14 lg:pb-12">
                        <div className="anim-rise min-w-0 max-w-[720px]">
                            <p className="eyebrow mb-2.5">Now showing</p>

                            <h1 className="film-title text-[clamp(1.5rem,7vw,1.8rem)] leading-[1.12] text-white sm:text-[clamp(2.5rem,5.2vw,4.2rem)] sm:leading-[1.05]">
                                {hero ? titleOf(hero.file_name) : 'Your library'}
                            </h1>

                            {hero && (
                                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] leading-relaxed text-dark-200 tnum sm:mt-4 sm:gap-x-3 sm:text-[12.5px]">
                                    {hero.duration ? <span>{formatDuration(hero.duration)}</span> : null}
                                    {hero.duration ? <i className="h-[3px] w-[3px] rounded-full bg-dark-500" /> : null}
                                    <span>{formatFileSize(hero.file_size)}</span>
                                    <i className="h-[3px] w-[3px] rounded-full bg-dark-500" />
                                    <span className="capitalize">{hero.file_type}</span>
                                    <i className="hidden h-[3px] w-[3px] rounded-full bg-dark-500 min-[400px]:block sm:block" />
                                    <span className="hidden min-[400px]:inline sm:inline">
                                        Added {new Date(hero.created_at).toLocaleDateString(undefined, { day: '2-digit', month: 'short' })}
                                    </span>
                                </div>
                            )}

                            {hero && heroProgress > 5 && (
                                <div className="mt-5 max-w-[300px]">
                                    <div className="h-[2px] overflow-hidden bg-white/20">
                                        <div
                                            className="h-full bg-primary-500 transition-[width] duration-500"
                                            style={{ width: `${heroProgress}%` }}
                                        />
                                    </div>
                                    <p className="mt-2 font-mono text-[11.5px] text-dark-400 tnum">
                                        {Math.round(heroProgress)}% watched
                                        {hero.last_pos ? ` · ${formatDuration(hero.last_pos)} of ${formatDuration(hero.duration)}` : ''}
                                    </p>
                                </div>
                            )}

                            <div className="mt-7 flex flex-wrap items-center gap-4 sm:gap-6">
                                <button
                                    onClick={() => hero && onPlay(hero)}
                                    className="btn-primary h-12 w-full px-6 sm:h-11 sm:w-auto"
                                >
                                    <Play className="h-4 w-4" fill="currentColor" />
                                    {heroProgress > 5 ? 'Resume' : 'Play'}
                                </button>
                                <button
                                    onClick={onOpenVideos}
                                    className="group inline-flex min-h-11 items-center gap-1 border-b border-white/20 pb-0.5 text-[14.5px] text-dark-300 transition-colors hover:border-white/50 hover:text-white sm:min-h-0"
                                >
                                    All films
                                    <ArrowUpRight className="lean h-4 w-4" />
                                </button>
                            </div>
                        </div>

                        {/* Up next — the one rich side object */}
                        {upNext.length > 0 && (
                            <aside
                                className="anim-rise hidden w-[330px] shrink-0 xl:block"
                                style={{ animationDelay: '0.14s' }}
                            >
                                <div className="overflow-hidden rounded-[10px] border border-white/10 bg-dark-900/90">
                                    <div className="border-b border-white/10 px-4 py-3 font-mono text-[11.5px] text-dark-500">
                                        Up next
                                    </div>
                                    {upNext.map((file) => {
                                        const art = artOf(file);
                                        const progress = progressOf(file);
                                        return (
                                            <button
                                                key={file.id}
                                                onClick={() => onPlay(file)}
                                                className="flex w-full items-center gap-3 border-b border-white/[0.06] px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-white/[0.04]"
                                            >
                                                <span className="relative h-[44px] w-[76px] shrink-0 overflow-hidden rounded-[4px] bg-dark-850">
                                                    {art ? (
                                                        <AuthImage src={art} alt="" className="h-full w-full object-cover" />
                                                    ) : (
                                                        <span className="grid h-full w-full place-items-center">
                                                            <Film className="h-3.5 w-3.5 text-dark-600" />
                                                        </span>
                                                    )}
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate font-display text-[14px] text-white">
                                                        {titleOf(file.file_name)}
                                                    </span>
                                                    <span className="mt-1 block font-mono text-[11.5px] text-dark-500 tnum">
                                                        {file.duration ? formatDuration(file.duration) : formatFileSize(file.file_size)}
                                                        {progress > 5 ? ` · ${Math.round(progress)}%` : ''}
                                                    </span>
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </aside>
                        )}
                    </div>
                </div>
            </section>

            {/* ----------------------------------------------------------
                Newly added — the latest arrivals lead the programme
                ---------------------------------------------------------- */}
            <Shelf
                title="Newly added"
                count={recentFiles.length ? `${recentFiles.length}` : undefined}
                action="See all"
                onAction={() => onOpenSection('recent')}
                files={recentFiles}
                onPlay={onPlay}
                mode="new"
            />

            {/* ----------------------------------------------------------
                Recently watched — pick up where you left off (< 2 hours)
                ---------------------------------------------------------- */}
            <Shelf
                title="Recently watched"
                count={watching.length ? `${watching.length}` : undefined}
                action="Continue"
                onAction={() => onOpenSection('continue_watching')}
                files={watching}
                onPlay={onPlay}
                mode="watched"
            />

            {/* ----------------------------------------------------------
                The wall
                ---------------------------------------------------------- */}
            {wall.length > 0 && (
                <section className="px-4 pt-9 sm:px-10 sm:pt-12 lg:px-14">
                    <SectionHead
                        title="The wall"
                        count={`${recentFiles.length} recent`}
                        action="Browse library"
                        onAction={() => onOpenSection('files')}
                    />
                    <div className="wall stagger">
                        {wall.map((file) => {
                            const art = artOf(file);
                            const progress = progressOf(file);
                            return (
                                <button
                                    key={file.id}
                                    onClick={() => onPlay(file)}
                                    className="frame group"
                                    title={titleOf(file.file_name)}
                                >
                                    {art ? (
                                        <AuthImage src={art} alt={titleOf(file.file_name)} className="h-full w-full object-cover" />
                                    ) : (
                                        <span className="absolute inset-0 grid place-items-center">
                                            <Film className="h-7 w-7 text-white/[0.10]" />
                                        </span>
                                    )}
                                    <span className="frame-cap">
                                        <span className="t block truncate">{titleOf(file.file_name)}</span>
                                        <span className="s block">
                                            {file.duration ? formatDuration(file.duration) : formatFileSize(file.file_size)}
                                            {progress > 5 ? ` · ${Math.round(progress)}% watched` : ''}
                                        </span>
                                    </span>
                                    {progress > 5 && (
                                        <span className="frame-progress">
                                            <b style={{ width: `${progress}%` }} />
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* ----------------------------------------------------------
                Folders — a short row of drawers
                ---------------------------------------------------------- */}
            {folders.length > 0 && (
                <section className="px-4 pt-9 sm:px-10 sm:pt-12 lg:px-14">
                    <SectionHead
                        title="Folders"
                        count={`${folders.length}`}
                        action="Open catalogue"
                        onAction={() => onOpenSection('files')}
                    />
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        {folders.slice(0, 8).map((folder) => (
                            <button
                                key={folder.id}
                                onClick={() => onOpenFolder(folder)}
                                className="group flex min-w-0 items-center gap-3.5 rounded-md border border-white/10 bg-dark-900 px-4 py-3.5 text-left transition-colors hover:border-white/20"
                            >
                                <FolderIcon className="h-5 w-5 shrink-0 text-dark-500 transition-colors group-hover:text-primary-400" />
                                <span className="min-w-0 flex-1 truncate text-[16px] text-dark-100">
                                    {folder.name}
                                </span>
                                <span className="font-mono text-[11px] text-dark-500 tnum">{folder.file_count}</span>
                            </button>
                        ))}
                    </div>
                </section>
            )}

            {/* ----------------------------------------------------------
                New to the library — the programme
                ---------------------------------------------------------- */}
            {programme.length > 0 && (
                <section className="px-4 pt-10 sm:px-10 sm:pt-14 lg:px-14">
                    <SectionHead
                        title="The programme"
                        count={`${programme.length} ${programme.length === 1 ? 'film' : 'films'}`}
                        action="See all"
                        onAction={() => onOpenSection('recent')}
                    />
                    <div className="stagger grid gap-x-12 md:grid-cols-2">
                        {programme.map((file, index) => {
                            const art = artOf(file);
                            const progress = progressOf(file);
                            return (
                                <button
                                    key={file.id}
                                    onClick={() => onPlay(file)}
                                    onMouseEnter={() => file.file_type === 'video' && warmFile(file.id)} onTouchStart={() => file.file_type === 'video' && warmFile(file.id)} onFocus={() => file.file_type === 'video' && warmFile(file.id)}
                                    className="group flex min-w-0 items-center gap-3 border-b border-white/10 py-3 text-left sm:gap-4"
                                >
                                    <span className="hidden w-7 shrink-0 font-mono text-[11.5px] text-dark-600 tnum sm:block">
                                        {String(index + 1).padStart(2, '0')}
                                    </span>
                                    <span className="relative h-[44px] w-[76px] shrink-0 overflow-hidden rounded-[4px] border border-white/[0.06] bg-dark-850 sm:h-[64px] sm:w-[110px]">
                                        {art ? (
                                            <AuthImage src={art} alt="" className="h-full w-full object-cover" />
                                        ) : (
                                            <span className="grid h-full w-full place-items-center">
                                                <Film className="h-4.5 w-4.5 text-dark-600" />
                                            </span>
                                        )}
                                        {progress > 5 && (
                                            <span className="absolute inset-x-0 bottom-0 h-[2px] bg-black/50">
                                                <span className="block h-full bg-primary-500" style={{ width: `${progress}%` }} />
                                            </span>
                                        )}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate font-display text-[16px] leading-tight text-dark-200 transition-colors group-hover:text-white sm:text-[18px]">
                                            {titleOf(file.file_name)}
                                        </span>
                                        <span className="mt-1 block truncate font-mono text-[11.5px] text-dark-500">
                                            <span className="capitalize">{file.file_type}</span>
                                            {progress > 5 ? ` · ${Math.round(progress)}% watched` : ''}
                                        </span>
                                    </span>
                                    <span className="shrink-0 text-right font-mono text-[11.5px] leading-relaxed text-dark-500 tnum">
                                        <b className="block font-normal text-dark-300">
                                            {file.duration ? formatDuration(file.duration) : '—'}
                                        </b>
                                        {formatFileSize(file.file_size)}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </section>
            )}

            <footer className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-8 font-mono text-[11px] text-dark-500 sm:px-10 lg:px-14">
                <span>Aruvi · private library</span>
                <span className="tnum">
                    {videoList?.total ?? movies.length} films · {folders.length} folders
                    {storage ? ` · ${formatFileSize(storage.total_size)}` : ''}
                </span>
            </footer>
        </div>
    );
}

function Shelf({ title, count, action, onAction, files, onPlay, mode }: {
    title: string;
    count?: string;
    action?: string;
    onAction?: () => void;
    files: TelegramFile[];
    onPlay: (file: TelegramFile) => void;
    mode: 'watched' | 'new';
}) {
    if (files.length === 0) return null;

    return (
        <section className="px-4 pt-9 sm:px-10 sm:pt-12 lg:px-14">
            <SectionHead title={title} count={count} action={action} onAction={onAction} />
            <div className="no-scrollbar stagger -mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-1">
                {files.map((file) => {
                    const art = artOf(file);
                    const progress = progressOf(file);
                    return (
                        <button
                            key={file.id}
                            onClick={() => onPlay(file)}
                            onMouseEnter={() => file.file_type === 'video' && warmFile(file.id)} onTouchStart={() => file.file_type === 'video' && warmFile(file.id)} onFocus={() => file.file_type === 'video' && warmFile(file.id)}
                            className="group w-[68vw] max-w-[252px] shrink-0 snap-start text-left sm:w-[252px]"
                            title={titleOf(file.file_name)}
                        >
                            <span className="relative block aspect-video overflow-hidden rounded-md border border-white/10 bg-dark-850">
                                {art ? (
                                    <AuthImage src={art} alt="" className="h-full w-full object-cover" />
                                ) : (
                                    <span className="grid h-full w-full place-items-center">
                                        <Film className="h-7 w-7 text-dark-600" />
                                    </span>
                                )}
                                <span className="absolute inset-0 grid place-items-center bg-black/0 opacity-0 transition-all duration-200 group-hover:bg-black/30 group-hover:opacity-100">
                                    <span className="grid h-11 w-11 place-items-center rounded-full border border-white/30 bg-black/45 text-white backdrop-blur-sm">
                                        <Play className="h-[18px] w-[18px]" fill="currentColor" />
                                    </span>
                                </span>
                                {file.duration ? (
                                    <span className="absolute bottom-2 right-2 rounded-[3px] bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-[#f2efe9] tnum">
                                        {formatDuration(file.duration)}
                                    </span>
                                ) : null}
                                {progress > 5 && (
                                    <span className="absolute inset-x-0 bottom-0 h-[3px] bg-black/50">
                                        <span className="block h-full bg-primary-500" style={{ width: `${progress}%` }} />
                                    </span>
                                )}
                            </span>
                            <span className="mt-2.5 block truncate font-display text-[17px] leading-tight text-dark-100 transition-colors group-hover:text-white sm:text-[20px]">
                                {titleOf(file.file_name)}
                            </span>
                            <span className="mt-1 block truncate font-mono text-[11.5px] text-dark-500 tnum">
                                {mode === 'watched' && file.last_pos
                                    ? `${Math.round(progress)}% · ${formatDuration(file.last_pos)} of ${file.duration ? formatDuration(file.duration) : '—'}`
                                    : `${formatFileSize(file.file_size)} · ${new Date(file.created_at).toLocaleDateString(undefined, { day: '2-digit', month: 'short' })}`}
                            </span>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}

function SectionHead({ title, count, action, onAction }: {
    title: string;
    count?: string;
    action?: string;
    onAction?: () => void;
}) {
    return (
        <div className="mb-4 flex items-baseline justify-between gap-3 sm:mb-5 sm:gap-6">
            <div className="flex min-w-0 items-baseline gap-2.5 sm:gap-3">
                <h2 className="display min-w-0 truncate text-[23px] text-white sm:text-[32px]">{title}</h2>
                {count ? <span className="shrink-0 font-mono text-[12px] text-dark-500 tnum sm:text-[12.5px]">{count}</span> : null}
            </div>
            {action && onAction ? (
                <button
                    onClick={onAction}
                    className="group -my-3 inline-flex min-h-11 shrink-0 items-center gap-1 py-3 text-[14px] text-dark-500 transition-colors hover:text-white sm:my-0 sm:min-h-0 sm:py-0"
                >
                    {action}
                    <ArrowUpRight className="lean h-3.5 w-3.5" />
                </button>
            ) : null}
        </div>
    );
}
