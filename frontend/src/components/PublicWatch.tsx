import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
    AlertTriangle,
    ArrowLeft,
    ExternalLink,
    Film,
    Link2,
    Loader2,
    MonitorPlay,
    Moon,
    Play,
    Smartphone,
    Sun,
} from 'lucide-react';
import { API_BASE, backendUrl, buildVlcIntentUrl, formatDuration, formatFileSize } from '../lib/api';
import { useAppStore } from '../lib/store';
import { titleOf } from '../lib/title';
import logo from '../assets/logo.png';

/**
 * Public share landing page — `/w/<hash>`.
 *
 * A film is the only thing on the page: a still, the title, and three ways to
 * watch it (browser, the Aruvi app, VLC). No account, no library chrome. The
 * link is the same bearer secret as the raw stream; the owner can revoke it.
 */

interface PublicFileInfo {
    file_name: string;
    file_size: number;
    mime_type: string | null;
    file_type: string;
    duration: number | null;
    width: number | null;
    height: number | null;
    created_at: string | null;
    has_poster: boolean;
    poster_url: string | null;
    stream_url: string;
    watch_url: string;
}

// Slim build: same player/API as the full element bundle; the FFmpeg WASM
// engine ships as /vendor/movi.wasm (resolved relative to the module URL)
// instead of base64 inside the JS — ~60% less JS to parse on cold load.
const MOVI_PLAYER_URL = '/vendor/movi-player-0.4.1-element.slim.js';
let moviLoadPromise: Promise<boolean> | null = null;

function loadMoviPlayer(): Promise<boolean> {
    if (typeof window !== 'undefined' && window.customElements.get('movi-player')) {
        return Promise.resolve(true);
    }
    if (moviLoadPromise) return moviLoadPromise;
    moviLoadPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.type = 'module';
        s.src = MOVI_PLAYER_URL;
        s.onload = () => {
            // See MediaPlayer: load without defining the element is a
            // failure — clear the cached promise so a retry is possible.
            if (window.customElements.get('movi-player')) {
                resolve(true);
            } else {
                moviLoadPromise = null;
                s.remove();
                resolve(false);
            }
        };
        s.onerror = () => {
            moviLoadPromise = null;
            s.remove();
            resolve(false);
        };
        document.head.appendChild(s);
    });
    return moviLoadPromise;
}

function isMobileBrowser(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export default function PublicWatch() {
    const { hash = '' } = useParams<{ hash: string }>();
    const theme = useAppStore((s) => s.theme);
    const toggleTheme = useAppStore((s) => s.toggleTheme);

    const [info, setInfo] = useState<PublicFileInfo | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [watching, setWatching] = useState(false);
    const [queueWait, setQueueWait] = useState<{ position: number; waiting: number } | null>(null);
    const [posterFailed, setPosterFailed] = useState(false);
    const [hint, setHint] = useState<string | null>(null);
    const [copied, setCopied] = useState<'watch' | 'direct' | null>(null);
    const copiedTimer = useRef<number | null>(null);
    const hintTimer = useRef<number | null>(null);
    const holderRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        // New hash: drop the previous film's state. Without this the old
        // title/buttons/poster (and a stuck posterFailed) rendered against
        // the NEW hash's streamUrl until the fetch landed — and Play would
        // stream the new hash under the old film's name.
        setInfo(null);
        setError(null);
        setPosterFailed(false);
        setWatching(false);
        setQueueWait(null);
        setHint(null);
        setCopied(null);
        setLoading(true);
        fetch(`${API_BASE}/api/stream/s/${encodeURIComponent(hash)}/info`, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
        })
            .then(async (res) => {
                if (!res.ok) throw new Error(res.status === 404 ? 'This link is no longer available.' : `Could not load this film (${res.status}).`);
                return (await res.json()) as PublicFileInfo;
            })
            .then((data) => {
                setInfo(data);
                setError(null);
            })
            .catch((err: unknown) => {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                setError(err instanceof Error ? err.message : 'Could not load this film.');
            })
            .finally(() => {
                // An aborted (superseded) fetch must not clear the NEW
                // fetch's loading state — its finally runs after the new
                // effect already set loading=true.
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [hash]);

    useEffect(() => {
        document.title = info ? `${titleOf(info.file_name)} — Aruvi` : 'Aruvi';
        return () => {
            document.title = 'Aruvi';
        };
    }, [info]);

    useEffect(() => {
        return () => {
            if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
            if (hintTimer.current !== null) window.clearTimeout(hintTimer.current);
        };
    }, []);

    const streamUrl = useMemo(
        () => backendUrl(`/api/stream/s/${encodeURIComponent(hash)}`),
        [hash],
    );
    const watchUrl = useMemo(() => {
        if (typeof window === 'undefined') return '';
        return `${window.location.origin}/w/${encodeURIComponent(hash)}`;
    }, [hash]);
    const posterUrl = info?.poster_url ? backendUrl(info.poster_url) : null;

    const appUrl = useMemo(() => {
        const server = (API_BASE || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
        const title = info ? titleOf(info.file_name) : '';
        return `aruvi://watch/${encodeURIComponent(hash)}?server=${encodeURIComponent(server)}&title=${encodeURIComponent(title)}`;
    }, [hash, info]);

    const note = useCallback((message: string) => {
        setHint(message);
        if (hintTimer.current !== null) window.clearTimeout(hintTimer.current);
        hintTimer.current = window.setTimeout(() => setHint(null), 4000);
    }, []);

    const copy = useCallback(
        async (value: string, kind: 'watch' | 'direct') => {
            try {
                await navigator.clipboard.writeText(value);
                setCopied(kind);
                if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
                copiedTimer.current = window.setTimeout(() => {
                    setCopied(null);
                    copiedTimer.current = null;
                }, 1800);
            } catch {
                note('Copy failed — select the link and copy it manually.');
            }
        },
        [note],
    );

    // Pre-flight queue check: when all cold slots are busy, hold the player
    // behind a "you're #n in line" banner instead of a bare spinner. The
    // stream request itself still gates server-side, so this is display
    // only — any failure here just proceeds straight to playback.
    const handleWatch = useCallback(async () => {
        setError(null);
        try {
            const res = await fetch(
                `${API_BASE}/api/stream/s/${encodeURIComponent(hash)}/queue-position`,
                { headers: { Accept: 'application/json' } },
            );
            if (res.ok) {
                const q = (await res.json()) as { state?: string; position?: number; waiting?: number };
                if (q.state === 'waiting') {
                    setQueueWait({ position: Number(q.position || 0), waiting: Number(q.waiting || 0) });
                }
            }
        } catch {
            // advisory only — proceed to playback regardless
        }
        setWatching(true);
    }, [hash]);

    const openInApp = useCallback(() => {
        window.location.href = appUrl;
        if (hintTimer.current !== null) window.clearTimeout(hintTimer.current);
        // The browser stays on this page whether or not the app handles the
        // scheme, so show the fallback after the intent has had time to fire.
        hintTimer.current = window.setTimeout(() => {
            setHint('No Aruvi app? Watch in the browser — it uses the same player engine.');
        }, 1800);
    }, [appUrl]);

    const openInVlc = useCallback(async () => {
        if (isMobileBrowser()) {
            // intent:// scoped to VLC: the vlc://https:// form is mangled by
            // current VLC Android into http://https//... (see lib/api.ts).
            window.location.href = buildVlcIntentUrl(streamUrl, watchUrl);
            return;
        }
        // Desktop VLC does not register a vlc:// handler, so hand the direct
        // stream URL over instead of failing silently.
        try {
            await navigator.clipboard.writeText(streamUrl);
            note('Direct link copied. In VLC choose Media → Open Network Stream, then paste.');
        } catch {
            note('Copy the direct link below, then open it in VLC (Open Network Stream).');
        }
    }, [note, streamUrl, watchUrl]);

    // Mount the engine only after the viewer presses Play: the page itself
    // stays light, and the 11 MB player module is fetched on demand.
    useEffect(() => {
        if (!watching) return;
        if (queueWait) return; // held behind the queue banner until a slot opens
        let cancelled = false;
        let saveTimer: number | null = null;
        let playerEl: (HTMLElement & { dispose?: () => void }) | null = null;
        let flushLocalPosition: (() => void) | null = null;
        let removeHideListeners: (() => void) | null = null;
        const storageKey = `aruvi-watch-${hash}`;

        loadMoviPlayer().then((loaded) => {
            if (cancelled) return;
            const holder = holderRef.current;
            const Ctor = (window as unknown as { customElements?: { get: (n: string) => unknown } }).customElements?.get('movi-player') as
                | (new () => HTMLElement & { currentTime: number; duration: number })
                | undefined;
            if (!loaded || !holder || !Ctor) {
                setError('The player engine could not load. Try VLC or the Aruvi app.');
                return;
            }
            const el = new Ctor() as HTMLElement & { currentTime: number; duration: number };
            el.setAttribute('src', streamUrl);
            el.setAttribute('autoplay', '');
            el.setAttribute('controls', '');
            el.setAttribute('playsinline', '');
            el.setAttribute('theme', theme === 'light' ? 'light' : 'dark');
            el.setAttribute('title', info ? titleOf(info.file_name) : 'Aruvi');
            el.setAttribute('fastseek', '');
            el.setAttribute('noerrorscreen', '');
            el.setAttribute('sw', 'auto');
            el.setAttribute('buffersize', '128');
            if (info?.file_type === 'audio') el.setAttribute('audioonly', '');
            try {
                const saved = Number(localStorage.getItem(storageKey) || '0');
                if (saved > 5) el.setAttribute('startat', String(Math.floor(saved)));
            } catch {
                // storage blocked — playback simply starts at 0
            }
            el.style.width = '100%';
            el.style.height = '100%';
            playerEl = el as typeof playerEl;
            holder.replaceChildren(el);

            const flushLocal = () => {
                try {
                    const position = Math.floor(el.currentTime || 0);
                    if (position > 5) localStorage.setItem(storageKey, String(position));
                } catch {
                    // storage blocked — nothing to save
                }
            };
            flushLocalPosition = flushLocal;
            saveTimer = window.setInterval(flushLocal, 5000);
            // The interval alone lost up to 5s on every exit path that
            // skipped it: Back (cleanup cleared the timer without a final
            // write), a seek done while paused, tab backgrounded (hidden
            // timers are throttled), and page unload/power cut.
            el.addEventListener('pause', flushLocal);
            el.addEventListener('ended', flushLocal);
            const onVisibility = () => {
                if (document.visibilityState === 'hidden') flushLocal();
            };
            const onPageHide = () => flushLocal();
            document.addEventListener('visibilitychange', onVisibility);
            window.addEventListener('pagehide', onPageHide);
            removeHideListeners = () => {
                el.removeEventListener('pause', flushLocal);
                el.removeEventListener('ended', flushLocal);
                document.removeEventListener('visibilitychange', onVisibility);
                window.removeEventListener('pagehide', onPageHide);
            };
        });

        return () => {
            cancelled = true;
            // Final write BEFORE teardown: leaving via Back used to drop
            // everything watched since the last 5s tick.
            try { flushLocalPosition?.(); } catch { /* storage blocked */ }
            removeHideListeners?.();
            if (saveTimer !== null) window.clearInterval(saveTimer);
            // Same teardown as MediaPlayer: removing the node alone leaves
            // the engine's WASM/workers/listeners alive — every Back→Watch
            // cycle stacked another undisposed player.
            try { playerEl?.dispose?.(); } catch { /* noop */ }
            if (playerEl) playerEl.remove();
            else holderRef.current?.replaceChildren();
        };
    }, [watching, queueWait, streamUrl, hash, info, theme]);

    // Poll queue position while held; release the player mount as soon as
    // a slot is ours (state flips to idle/active) or polling fails.
    useEffect(() => {
        if (!watching || !queueWait) return;
        let stop = false;
        const tick = async () => {
            try {
                const res = await fetch(
                    `${API_BASE}/api/stream/s/${encodeURIComponent(hash)}/queue-position`,
                    { headers: { Accept: 'application/json' } },
                );
                if (!res.ok) throw new Error(String(res.status));
                const q = (await res.json()) as { state?: string; position?: number; waiting?: number };
                if (stop) return;
                if (q.state === 'waiting') {
                    const next = { position: Number(q.position || 0), waiting: Number(q.waiting || 0) };
                    setQueueWait((prev) =>
                        prev && prev.position === next.position && prev.waiting === next.waiting ? prev : next,
                    );
                } else {
                    setQueueWait(null);
                }
            } catch {
                if (!stop) setQueueWait(null);
            }
        };
        const timer = window.setInterval(() => void tick(), 3000);
        return () => {
            stop = true;
            window.clearInterval(timer);
        };
    }, [watching, queueWait, hash]);

    useEffect(() => {
        if (!watching) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = previous;
        };
    }, [watching]);

    if (watching) {
        return (
            <div className="fixed inset-0 z-[100] flex h-dvh flex-col bg-black lg:h-screen">
                <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-2 sm:py-3">
                    <button
                        type="button"
                        onClick={() => setWatching(false)}
                        className="-ml-2 inline-flex min-h-11 items-center gap-2 px-2 text-[13px] text-dark-300 transition hover:text-white lg:min-h-0 lg:py-0"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        Back
                    </button>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-white">
                            {info ? titleOf(info.file_name) : 'Aruvi'}
                        </p>
                        <p className="mono-label text-[10px] text-dark-500">shared from Aruvi</p>
                    </div>
                    <a
                        href={isMobileBrowser() ? buildVlcIntentUrl(streamUrl, watchUrl) : `vlc://${streamUrl}`}
                        className="-mr-2 hidden min-h-11 items-center gap-1.5 px-2 text-[12px] text-dark-400 hover:text-white sm:inline-flex lg:min-h-0 lg:py-0"
                    >
                        <ExternalLink className="h-3.5 w-3.5" />
                        VLC
                    </a>
                </div>
                {error && (
                    <div className="flex items-center gap-2.5 border-b border-red-500/20 bg-red-500/[0.08] px-4 py-2.5 text-[13px] text-red-300">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
                        <span>{error}</span>
                    </div>
                )}
                {queueWait && (
                    <div className="flex items-center gap-2.5 border-b border-amber-500/20 bg-amber-500/[0.08] px-4 py-2.5 text-[13px] text-amber-200">
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span className="flex-1">
                            Server busy — you&apos;re #{queueWait.position || '?'} in line
                            {queueWait.waiting > 0 ? ` (${queueWait.waiting} waiting)` : ''}. Playback starts
                            automatically when a slot opens.
                        </span>
                        <button
                            type="button"
                            onClick={() => setQueueWait(null)}
                            className="shrink-0 rounded border border-amber-500/30 px-2 py-1 text-[12px] transition hover:bg-amber-500/10"
                        >
                            Start now anyway
                        </button>
                    </div>
                )}
                <div ref={holderRef} className="min-h-0 flex-1 bg-black" />
            </div>
        );
    }

    return (
        <div className="relative min-h-dvh overflow-hidden bg-dark-950 text-dark-50 lg:min-h-screen">
            {/* projectors, not gradients for their own sake: a quiet pool of
                light behind the still, the same gesture as the home hero */}
            <div
                aria-hidden
                className="pointer-events-none absolute -left-40 top-[-18rem] h-[42rem] w-[42rem] rounded-full bg-primary-500/[0.07] blur-[120px]"
            />
            <div
                aria-hidden
                className="pointer-events-none absolute right-[-12rem] top-24 h-[30rem] w-[30rem] rounded-full bg-amber-200/[0.04] blur-[110px]"
            />

            <header className="relative z-10 mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-8 sm:py-5">
                <div className="flex items-center gap-3">
                    <img
                        src={logo}
                        alt=""
                        className="h-[38px] w-[38px] rounded-md bg-[#101114] object-contain p-0.5"
                    />
                    <div>
                        <p className="display text-[26px] leading-none text-dark-50">Aruvi</p>
                        <p className="mt-1 font-mono text-[11px] text-dark-500">Private film library</p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={toggleTheme}
                    aria-label="Toggle theme"
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-[var(--line-2)] text-dark-400 transition hover:text-dark-50 sm:h-9 sm:w-9"
                >
                    {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                </button>
            </header>

            <main className="relative z-10 mx-auto grid max-w-6xl gap-8 px-4 pb-12 pt-4 sm:gap-10 sm:px-8 sm:pb-16 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:items-center lg:gap-16 lg:pt-10">
                <div className="anim-rise">
                    <div className="relative aspect-video overflow-hidden rounded-lg border border-[var(--line)] bg-dark-900 shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)]">
                        {posterUrl && !posterFailed ? (
                            <img
                                src={posterUrl}
                                alt=""
                                className="h-full w-full object-cover"
                                onError={() => setPosterFailed(true)}
                            />
                        ) : (
                            <div className="relative flex h-full w-full items-center justify-center bg-gradient-to-br from-[#23324a] via-[#1a1d24] to-[#2b1f22]">
                                <div className="absolute -left-10 -top-12 h-56 w-56 rounded-full bg-white/[0.06] blur-2xl" />
                                <div className="absolute -bottom-16 right-4 h-52 w-52 rounded-full bg-primary-500/[0.10] blur-3xl" />
                                <Film className="h-10 w-10 text-white/30" />
                            </div>
                        )}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/10" />
                    </div>
                    <p className="mono-label mt-3 text-[10px] text-dark-500">a film shared with you · link is private</p>
                </div>

                <div className="anim-rise" style={{ animationDelay: '80ms' }}>
                    <p className="mono-label text-[10.5px] uppercase tracking-[0.18em] text-[rgb(var(--accent))]">
                        Now showing
                    </p>

                    {loading && (
                        <div className="mt-5 flex items-center gap-2 text-[13px] text-dark-400">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Opening the house…
                        </div>
                    )}

                    {error && !loading && (
                        <div className="mt-5 rounded-md border border-red-500/20 bg-red-500/[0.06] p-4">
                            <div className="flex items-start gap-2.5">
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                                <div>
                                    <p className="text-[14px] text-dark-50">This film can’t be shown</p>
                                    <p className="mt-1 text-[12.5px] leading-relaxed text-dark-400">{error}</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {info && (
                        <>
                            <h1 className="film-title mt-3 text-[clamp(1.85rem,5vw,3.6rem)] text-dark-50">
                                {titleOf(info.file_name)}
                            </h1>
                            <p className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11.5px] text-dark-400">
                                {info.duration ? <span>{formatDuration(info.duration)}</span> : null}
                                {info.duration ? <span className="text-dark-600">·</span> : null}
                                <span>{formatFileSize(info.file_size)}</span>
                                <span className="text-dark-600">·</span>
                                <span className="uppercase tracking-wider">{info.file_type}</span>
                            </p>

                            <div className="mt-8 flex flex-col gap-2.5">
                                <button
                                    type="button"
                                    onClick={() => void handleWatch()}
                                    className="btn-primary h-12 w-full justify-between px-5 text-[14px] sm:h-11"
                                >
                                    <span className="inline-flex items-center gap-2.5">
                                        <Play className="h-4 w-4 fill-current" />
                                        Watch in browser
                                    </span>
                                    <span className="mono-label hidden text-[9px] opacity-60 min-[400px]:block">FULL PLAYER</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={openInApp}
                                    className="btn-secondary h-12 w-full justify-between px-5 text-[14px] sm:h-11"
                                >
                                    <span className="inline-flex items-center gap-2.5">
                                        <Smartphone className="h-4 w-4" />
                                        Open in Aruvi app
                                    </span>
                                    <span className="mono-label hidden text-[9px] opacity-60 min-[400px]:block">ANDROID</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => void openInVlc()}
                                    className="btn-secondary h-12 w-full justify-between px-5 text-[14px] sm:h-11"
                                >
                                    <span className="inline-flex items-center gap-2.5">
                                        <MonitorPlay className="h-4 w-4" />
                                        Open in VLC
                                    </span>
                                    <span className="mono-label hidden text-[9px] opacity-60 min-[400px]:block">DIRECT STREAM</span>
                                </button>
                            </div>

                            {hint && (
                                <p className="anim-rise mt-4 rounded-md border border-[var(--line)] bg-[rgb(var(--surface))] px-3 py-2 text-[12px] leading-relaxed text-dark-300">
                                    {hint}{' '}
                                    {hint.includes('No Aruvi app') && (
                                        <a
                                            href="https://github.com/tirforge/Aruvi/releases"
                                            target="_blank"
                                            rel="noreferrer"
                                            className="underline underline-offset-2 hover:text-dark-50"
                                        >
                                            Get the app
                                        </a>
                                    )}
                                </p>
                            )}

                            <div className="mt-7 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--line)] pt-2 text-[12px] text-dark-500 sm:gap-x-5 sm:pt-4">
                                <button
                                    type="button"
                                    onClick={() => void copy(watchUrl, 'watch')}
                                    className="-ml-2 inline-flex min-h-11 items-center gap-1.5 px-2 hover:text-dark-50 lg:ml-0 lg:min-h-0 lg:px-0"
                                >
                                    <Link2 className="h-3.5 w-3.5" />
                                    {copied === 'watch' ? 'Link copied' : 'Copy invite link'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void copy(streamUrl, 'direct')}
                                    className="inline-flex min-h-11 items-center gap-1.5 px-2 hover:text-dark-50 lg:min-h-0 lg:px-0"
                                >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    {copied === 'direct' ? 'Direct link copied' : 'Copy direct link'}
                                </button>
                            </div>

                            <p className="mt-6 max-w-md text-[11.5px] leading-relaxed text-dark-600">
                                Anyone with this link can watch. Playback happens on the owner’s
                                Aruvi server; nothing is uploaded from this device. The owner can
                                revoke the link at any time.
                            </p>
                        </>
                    )}
                </div>
            </main>

            <footer className="relative z-10 mx-auto max-w-6xl px-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-8">
                <p className="font-mono text-[11px] text-dark-600">
                    Aruvi — streamed from the owner’s Telegram storage ·{' '}
                    <a className="hover:text-dark-400" href="https://github.com/tirforge/Aruvi">
                        GitHub
                    </a>
                </p>
            </footer>
        </div>
    );
}
