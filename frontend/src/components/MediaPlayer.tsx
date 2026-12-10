import { useState } from 'react';
import { useMemo, useRef, useEffect, useCallback } from 'react';
import { X, Play, Pause, SkipBack, SkipForward, Download, ExternalLink, AlertTriangle, Copy, Music, Film, ChevronDown, ChevronUp, Subtitles, Search, Loader2 } from 'lucide-react';
import { TelegramFile, formatDuration, useUpdateProgress, useFile, getFileDownloadToken, useAccessToken, searchInternetSubtitles, fetchSubtitleContent, SubtitleCandidate, API_BASE, backendUrl, isTrustedBackendUrl, openInVlc, queuePendingProgress, clearPendingProgress } from '../lib/api';
import { useAppStore } from '../lib/store';
import AuthImage from './AuthImage';

// Vendored copy of movi-player@0.4.1 dist/element.slim.js (upstream:
// https://cdn.jsdelivr.net/npm/movi-player@0.4.1/dist/element.slim.js — keep
// in sync when upgrading) + dist/movi.wasm served next to it as
// /vendor/movi.wasm. The slim build is the SAME player/API as the full
// element.js; only the FFmpeg WASM engine ships differently — as a separate
// cacheable, streaming-compiled .wasm asset instead of a base64 blob inside
// ~12MB of JS — so the JS parses ~60% faster, especially on phones and on
// cold loads (public share pages). If the .wasm ever failed to load, slim
// auto-falls back to native <video> playback instead of erroring.
// Self-hosted: loading the playback engine from a third-party CDN leaked
// every visitor's IP to jsdelivr, broke playback whenever the CDN was
// blocked/down, and allowed a silent supply-chain swap of the code (no SRI
// possible for this module format).
//
// The files are upstream's bundles, unmodified — no local patches. Behaviour
// we need from the host side (focus after the settings panel closes, hotkeys
// when focus drifts) is handled by the focus forwarder below.
const MOVI_PLAYER_URL = '/vendor/movi-player-0.4.1-element.slim.js';
let moviLoadPromise: Promise<boolean> | null = null;

// Warm the engine in the background once the page has painted, so the first
// movie the user opens mounts movi-player immediately instead of flashing the
// app's loading spinner while the ~5MB slim module downloads. No-op after the
// first load (customElements.get guard + moviLoadPromise).
if (typeof window !== 'undefined') {
    const warm = () => loadMoviPlayer();
    const scheduleWarm = () => {
        // 'idle' keeps the 11MB engine fetch out of the startup critical
        // path; the timeout guarantees it still warms when the browser never
        // reports idle (busy TVs, background tabs).
        const w = window as typeof window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
        if (w.requestIdleCallback) {
            w.requestIdleCallback(warm, { timeout: 5000 });
        } else {
            setTimeout(warm, 11000);
        }
    };
    // Warm only after the first 10s: even the slim bundle is ~5MB, and
    // fetching it in the startup window competed with the initial page +
    // thumbnails for visitors who never play anything. Anyone who opens a
    // file earlier triggers the load directly.
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        setTimeout(scheduleWarm, 10000);
    } else {
        window.addEventListener('load', () => setTimeout(scheduleWarm, 10000));
    }
}

// movi-player is the ONLY player engine: a WebCodecs + FFmpeg WASM custom
// element that decodes HEVC/H.265, AV1, H.264, AC-3, DTS and any FFmpeg
// container (MKV/MP4/TS/MOV) entirely in the browser. It ships its own
// controls, settings (quality/speed/aspect), multi-audio + subtitle menus,
// gestures, hotkeys, PiP, HDR and resume. No native <video>/<audio> fallback.
function loadMoviPlayer(): Promise<boolean> {
    if (window.customElements.get('movi-player')) return Promise.resolve(true);
    if (moviLoadPromise) return moviLoadPromise;
    moviLoadPromise = new Promise((resolve) => {
        const s = document.createElement('script');
        s.type = 'module';
        s.src = MOVI_PLAYER_URL;
        s.onload = () => {
            // A module can fire load without defining the element (blocked
            // inner import, truncated body). Treat that as failure so the
            // next open retries instead of wedging on a cached promise.
            if (window.customElements.get('movi-player')) {
                resolve(true);
            } else {
                moviLoadPromise = null;
                s.remove();
                resolve(false);
            }
        };
        s.onerror = () => {
            // Clear the cached promise: keeping a resolved-false promise
            // meant one transient network blip broke playback for the whole
            // page session — every later open instantly errored with no retry.
            moviLoadPromise = null;
            s.remove();
            resolve(false);
        };
        document.head.appendChild(s);
    });
    return moviLoadPromise;
}

function MediaPlayer() {
    // Narrow selectors: this wrapper sits at the app root for the whole
    // session — a whole-store subscription re-rendered the full 900-line
    // player tree on EVERY store write (toasts, selection drags, search).
    const file = useAppStore((s) => s.previewFile);
    const setPreviewFile = useAppStore((s) => s.setPreviewFile);
    const isPlayerMinimized = useAppStore((s) => s.isPlayerMinimized);
    const setPlayerMinimized = useAppStore((s) => s.setPlayerMinimized);

    const closePlayer = useCallback(() => {
        setPreviewFile(null);
        setPlayerMinimized(false);
    }, [setPreviewFile, setPlayerMinimized]);

    if (!file) return null;

    return <MediaPlayerContent file={file} onClose={closePlayer} isMinimized={isPlayerMinimized} setMinimized={setPlayerMinimized} />;
}

export default MediaPlayer;

interface MediaPlayerContentProps {
    file: TelegramFile;
    onClose: () => void;
    isMinimized: boolean;
    setMinimized: (minimized: boolean) => void;
}

function MediaPlayerContent({ file, onClose, isMinimized, setMinimized }: MediaPlayerContentProps) {
    const addToast = useAppStore((s) => s.addToast);
    const moviMountRef = useRef<HTMLDivElement>(null);
    const elRef = useRef<any>(null);
    const hideControlsTimeout = useRef<ReturnType<typeof setTimeout>>();
    const isMinimizedRef = useRef(isMinimized);
    useEffect(() => { isMinimizedRef.current = isMinimized; }, [isMinimized]);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [showControls, setShowControls] = useState(true);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [moviStatus, setMoviStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

    // Subtitles — a list of TRACKS the user can switch between: uploaded local
    // files plus internet downloads (movi-player's subtitle menu lists every
    // track, native embedded + these external ones, and toggles them on demand).
    const [subtitleTracks, setSubtitleTracks] = useState<{ key: string; label: string; url: string }[]>([]);
    const [activeSubKey, setActiveSubKey] = useState<string | null>(null);
    const activeSubKeyRef = useRef<string | null>(null);
    useEffect(() => { activeSubKeyRef.current = activeSubKey; }, [activeSubKey]);
    const [showSubPicker, setShowSubPicker] = useState(false);
    const subtitleInputRef = useRef<HTMLInputElement>(null);
    const subtitleBlobUrlsRef = useRef<string[]>([]);
    // In-flight local-subtitle read: aborted on unmount/file change (see the
    // cleanup effect below), otherwise a slow multi-MB read attaches the OLD
    // file's track after the user already switched files.
    const subtitleReaderRef = useRef<FileReader | null>(null);
    // Bumped on unmount/file change (cleanup below): async subtitle work
    // captures it and must not setState or create blob URLs after it went
    // stale — those URLs would be created after the revoke cleanup ran and
    // never freed.
    const subtitleGenerationRef = useRef(0);

    // Internet subtitle search
    const [internetSubs, setInternetSubs] = useState<SubtitleCandidate[] | null>(null);
    const [internetLoading, setInternetLoading] = useState(false);
    const [internetError, setInternetError] = useState<string | null>(null);
    const [internetWarnings, setInternetWarnings] = useState<string[]>([]);
    const [selectedInternet, setSelectedInternet] = useState<Set<string>>(new Set());
    const [attachingSubs, setAttachingSubs] = useState(false);

    const isVideo = file.file_type === 'video' || file.mime_type?.startsWith('video/');
    const isImage = file.file_type === 'image' || file.mime_type?.startsWith('image/');

    // Reset player state when the file changes (component instance persists across files)
    useEffect(() => {
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setError(null);
        setSubtitleTracks([]);
        setActiveSubKey(null);
        setInternetSubs(null);
        setInternetError(null);
        setSelectedInternet(new Set());
        setIsLoading(!isImage);
    }, [file.id, isImage]);

    // Revoke subtitle blob URLs on unmount / file change
    useEffect(() => {
        return () => {
            subtitleGenerationRef.current += 1;
            // Cancel a pending local-subtitle read first: without this the
            // orphaned onload fires late and attaches the old file's track.
            if (subtitleReaderRef.current) {
                try { subtitleReaderRef.current.abort(); } catch { /* noop */ }
                subtitleReaderRef.current = null;
            }
            for (const url of subtitleBlobUrlsRef.current) {
                URL.revokeObjectURL(url);
            }
            subtitleBlobUrlsRef.current = [];
        };
    }, [file.id]);

    // ponytail: minimal SRT→VTT converter, covers 99% of real SRT files
    const srtToVtt = (srt: string): string => {
        let vtt = 'WEBVTT\n\n';
        vtt += srt
            .replace(/\r\n/g, '\n')
            .replace(/(\d+)\r?\n(\d{2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,.]\d{3})/g, (_, _id, start, end) =>
                `
${start.replace(',', '.')} --> ${end.replace(',', '.')}`
            )
            .replace(/^\n+/, '');
        return vtt;
    };

    // Local subtitle files are read fully into memory + kept as blob URLs —
    // cap the size so a stray multi-MB pick can't balloon the tab's memory.
    const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024; // 5MB limit
    const handleSubtitleFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        // Reset so picking the SAME file again still fires a change event
        e.target.value = '';
        if (!file) return;
        // MicroDVD (.sub) is not supported — the SRT→VTT converter would mangle
        // it. Only .srt/.vtt reach the engine: the accept attribute is
        // advisory, so extension-spoofed .txt/.ass would otherwise be
        // mislabeled as VTT and fail silently. Toast instead of silently
        // ignoring the pick (the picker just sat there with no feedback).
        const lowerName = file.name.toLowerCase();
        if (lowerName.endsWith('.sub')) {
            addToast('MicroDVD (.sub) subtitles are not supported — use .srt or .vtt', 'error');
            return;
        }
        if (!lowerName.endsWith('.srt') && !lowerName.endsWith('.vtt')) {
            addToast('Only .srt or .vtt subtitles are supported', 'error');
            return;
        }
        if (file.size === 0) {
            addToast('Subtitle file is empty', 'error');
            return;
        }
        if (file.size > MAX_SUBTITLE_BYTES) {
            addToast('Subtitle file is too large (max 5 MB)', 'error');
            return;
        }
        const reader = new FileReader();
        subtitleReaderRef.current = reader;
        // A failed read (unreadable file, I/O error) otherwise leaves the
        // picker open with zero feedback — same silent dead-end as above.
        // Both handlers ignore orphaned events from an aborted/superseded
        // read (file switched mid-read) instead of attaching stale tracks.
        reader.onerror = () => {
            if (subtitleReaderRef.current !== reader) return;
            subtitleReaderRef.current = null;
            addToast('Could not read that subtitle file', 'error');
        };
        reader.onload = () => {
            if (subtitleReaderRef.current !== reader) return;
            subtitleReaderRef.current = null;
            let text = reader.result as string;
            // Convert SRT to VTT if needed (case-insensitive: FILE.SRT skipped
            // conversion before and reached the engine as mislabeled VTT)
            if (lowerName.endsWith('.srt')) {
                text = srtToVtt(text);
            }
            const blob = new Blob([text], { type: 'text/vtt' });
            const url = URL.createObjectURL(blob);
            subtitleBlobUrlsRef.current.push(url);
            const label = file.name.replace(/\.[^.]+$/, '');
            const key = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            setSubtitleTracks((prev) => [...prev, { key, label, url }]);
            setActiveSubKey(key);
            setShowSubPicker(false);
        };
        reader.readAsText(file);
    }, []);

    // Search the internet (OpenSubtitles + keyless providers) for subtitles
    const handleInternetSearch = useCallback(async () => {
        if (internetLoading) return;
        const generation = subtitleGenerationRef.current;
        setInternetLoading(true);
        setInternetError(null);
        setInternetWarnings([]);
        try {
            const res = await searchInternetSubtitles(file.id);
            if (subtitleGenerationRef.current !== generation) return;
            setInternetSubs(res.subtitles);
            setInternetWarnings(res.warnings ?? []);
        } catch (err: any) {
            if (subtitleGenerationRef.current !== generation) return;
            setInternetError(err?.response?.data?.detail || 'Subtitle search failed');
        } finally {
            if (subtitleGenerationRef.current === generation) setInternetLoading(false);
        }
    }, [file.id, internetLoading]);

    // Toggle a checkmark on/off for an internet result
    const toggleInternetSelect = useCallback((key: string) => {
        setSelectedInternet((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
        });
    }, []);

    // Download selected internet subtitles and attach them as tracks
    const handleAttachInternet = useCallback(async () => {
        if (!internetSubs || attachingSubs) return;
        const chosen = internetSubs.filter((s) => selectedInternet.has(`${s.provider}:${s.id}`));
        if (chosen.length === 0) return;
        setAttachingSubs(true);
        const generation = subtitleGenerationRef.current;
        const attemptUrls: string[] = [];
        try {
            const tracks = await Promise.all(
                chosen.map(async (s) => {
                    const content = await fetchSubtitleContent(file.id, s.provider, s.id, s.download_id);
                    // Player closed / file switched while downloading: do not
                    // create a blob URL now — the revoke cleanup already ran,
                    // so it would leak for the rest of the session.
                    if (subtitleGenerationRef.current !== generation) return null;
                    let text = content.text;
                    if (content.format === 'srt') text = srtToVtt(text);
                    const blob = new Blob([text], { type: 'text/vtt' });
                    const url = URL.createObjectURL(blob);
                    attemptUrls.push(url);
                    subtitleBlobUrlsRef.current.push(url);
                    const label = s.name.length > 45 ? s.name.slice(0, 45) + '…' : s.name;
                    return { key: `${s.provider}:${s.id}`, label, url };
                }),
            );
            if (subtitleGenerationRef.current !== generation) return;
            const validTracks = tracks.filter((t): t is NonNullable<typeof t> => t !== null);
            setSubtitleTracks((prev) => [...prev, ...validTracks]);
            if (validTracks.length > 0) setActiveSubKey(validTracks[0].key);
            setSelectedInternet(new Set());
            setShowSubPicker(false);
        } catch (err: any) {
            // Partial failure: URLs created for the tracks that did download
            // belong to no track (Promise.all rejected) — revoke them instead
            // of holding them until the next file change.
            for (const url of attemptUrls) URL.revokeObjectURL(url);
            subtitleBlobUrlsRef.current = subtitleBlobUrlsRef.current.filter((u) => !attemptUrls.includes(u));
            if (subtitleGenerationRef.current !== generation) return;
            setInternetError(err?.response?.data?.detail || 'Failed to attach subtitles');
        } finally {
            if (subtitleGenerationRef.current === generation) setAttachingSubs(false);
        }
    }, [internetSubs, selectedInternet, attachingSubs, file.id]);

    const { mutate: updateProgress } = useUpdateProgress();
    const { data: extendedFile, isError: extendedFileError } = useFile(file.id);

    // Load the movi-player engine unconditionally for video/audio (no native
    // fallback). Images render as a plain <img> — no engine needed.
    useEffect(() => {
        if (isImage) return;
        let cancelled = false;
        setMoviStatus('loading');
        setIsLoading(true);
        loadMoviPlayer().then((ok) => {
            if (cancelled) return;
            setMoviStatus(ok ? 'ready' : 'error');
            if (ok) {
                setIsLoading(false);
            } else {
                setError('The playback engine failed to load. Check your connection and try again.');
            }
        }).catch((err) => {
            if (cancelled) return;
            console.error('loadMoviPlayer failed:', err);
            setMoviStatus('error');
            setIsLoading(false);
            setError('The playback engine failed to load. Check your connection and try again.');
        });
        return () => { cancelled = true; };
    }, [file.id, isImage]);

    // Resolve backend paths against API_BASE (split frontend/backend deploys
    // via __BACKEND_URL__) and tolerate relative paths missing the leading
    // slash — the same shape as AuthImage's resolver. Resolving against the
    // frontend origin instead 404s every stream/image/VLC URL on split deploys.
    const getAbsoluteUrl = (url: string) => {
        if (!url) return '';
        if (/^https?:\/\//i.test(url)) return url;
        try {
            return new URL(url, API_BASE || window.location.origin).href;
        } catch {
            const base = (API_BASE || window.location.origin).replace(/\/+$/, '');
            return `${base}/${url.replace(/^\/+/, '')}`;
        }
    };

    // Origin-gated token appender (same policy as AuthImage's fetch guard):
    // stream_url ultimately comes from backend config (WEB_BASE_URL), and a
    // protocol-relative or absolute foreign value used to inherit a foreign
    // origin here — then receive the account-wide JWT below. Refuse foreign
    // origins instead of leaking the token outward. An existing `?token=`
    // (grabbed files arrive with a file-bound download token) is kept as-is
    // rather than minting a duplicate — the backend honors the first value,
    // so a second one would silently pin the stale token. Empty token yields
    // '' (no `?token=` marker with an empty value for the backend to parse).
    const getAuthorizedUrl = (url: string, token: string) => {
        if (!url || !token) return '';
        const base = getAbsoluteUrl(url);
        if (!base || !isTrustedBackendUrl(base)) return '';
        try {
            const target = new URL(base, window.location.origin);
            if (target.searchParams.has('token')) return target.href;
            target.searchParams.set('token', token);
            return target.href;
        } catch {
            return '';
        }
    };

    // Capture the authorized stream URL once per file so a token refresh
    // doesn't change the src and restart playback. Appends the access token
    // with the right separator: grabbed files arrive with a `?token=` download
    // link already in stream_url, so a second `?` would swallow both tokens
    // into one malformed query value and the stream comes back "not authed".
    const authorizedStreamUrl = useMemo(() => {
        return getAuthorizedUrl(file.stream_url || '', localStorage.getItem('access_token') || '');
    }, [file.id, file.stream_url]);
    // Still images don't risk restarting playback, so use the reactive token:
    // if it rotates mid-viewing, the <img> re-renders with a fresh token instead
    // of 401ing forever until the user reopens the file.
    const reactiveToken = useAccessToken();
    const imageUrl = useMemo(() => {
        if (!isImage) return authorizedStreamUrl;
        return getAuthorizedUrl(file.stream_url || '', reactiveToken);
    }, [file.stream_url, file.id, isImage, reactiveToken, authorizedStreamUrl]);
    // Resolved on demand by the handoff actions below (mintExternalUrl):
    // keeping a JWT-bearing URL in a render-scope const meant any consumer
    // (VLC link, copy button) could leak the account token outward.

    // A token refresh used to re-source the player immediately, which is what
    // made a tab switch look like a reload: returning to the tab triggered an
    // API 401 (or a background refresh), the access token rotated, and this
    // effect tore down + recreated the media source at the current playhead —
    // a fresh buffer and an audio/video resync. The frozen URL is fine for the
    // ranges already buffered and usually for the rest of the session, so keep
    // it and recover only if the engine actually reports an error. A ref holds
    // the recovery hook installed by the mount effect below.
    const recoverStreamRef = useRef<(() => boolean) | null>(null);

    const handleDownload = async () => {
        // Open the target tab synchronously (still inside the click gesture) so
        // browsers don't block it as a popup, then point it at the download page
        // once the token arrives. Falls back to same-tab navigation when a popup
        // was blocked (win === null). Detached opener: the blank tab must not
        // retain a handle back to the authenticated app page.
        const win = window.open('', '_blank', 'noopener,noreferrer');
        if (win) {
            try {
                win.opener = null;
            } catch { /* noop */ }
        }
        try {
            const token = await getFileDownloadToken(file.id);
            // Respect split frontend/backend deploys: backendUrl resolves the
            // path against API_BASE (a base with a trailing slash used to
            // double-slash-404 via naive string concat here).
            const dlUrl = backendUrl(`/stream/dl?id=${file.id}&token=${encodeURIComponent(token)}`);
            if (!dlUrl) throw new Error('bad download url');
            if (win) win.location.href = dlUrl;
            else window.location.href = dlUrl;
        } catch (err) {
            // No JWT fallback: navigating to the account-token stream URL would
            // leak it into browser history. A public link needs no token, so it
            // still downloads when the token mint fails; otherwise close the
            // blank tab opened above (don't leave it lingering) and toast.
            console.warn('Failed to get download token:', err);
            const pub = getAbsoluteUrl((extendedFile ?? file).public_stream_url ?? '');
            if (pub) {
                if (win) win.location.href = pub;
                else window.location.href = pub;
            } else {
                if (win) win.close();
                addToast('Download failed — please try again', 'error');
            }
        }
    };

    // Share-safe external URL for handoff actions (VLC, copy): prefer the
    // token-free public link, otherwise mint a short-lived file-bound download
    // token. Never hand out the account-wide JWT backing authorizedStreamUrl —
    // clipboard contents and vlc:// launches end up in chat history, logs and
    // external apps (same rule as GlobalContextMenu's VLC/copy handlers).
    const mintExternalUrl = async (): Promise<string | null> => {
        const pub = getAbsoluteUrl((extendedFile ?? file).public_stream_url ?? '');
        if (pub) return isTrustedBackendUrl(pub) ? pub : null;
        try {
            const base = getAbsoluteUrl(file.stream_url || '');
            if (!base || !isTrustedBackendUrl(base)) return null;
            // Grabbed previews arrive with a file-bound `?token=` already in
            // stream_url: appending a second one leaves two token params and
            // the backend honors the first, silently pinning the stale value.
            try {
                const parsed = new URL(base, window.location.origin);
                if (parsed.searchParams.has('token')) return parsed.href;
            } catch {
                return null;
            }
            const token = await getFileDownloadToken(file.id);
            const sep = base.includes('?') ? '&' : '?';
            return `${base}${sep}token=${encodeURIComponent(token)}`;
        } catch (err) {
            console.warn('Failed to mint stream token:', err);
            return null;
        }
    };

    const handleOpenVlc = () => {
        void (async () => {
            const url = await mintExternalUrl();
            if (!url) { addToast('Could not open in VLC', 'error'); return; }
            openInVlc(url, window.location.href);
        })();
    };

    const handleCopyExternalUrl = () => {
        void (async () => {
            const url = await mintExternalUrl();
            if (!url) { addToast('Could not copy stream URL', 'error'); return; }
            try {
                await navigator.clipboard.writeText(url);
                addToast('URL copied to clipboard', 'success');
            } catch {
                addToast('Copy failed (browser blocked clipboard)', 'error');
            }
        })();
    };

    const resumeStart = Math.floor(extendedFile?.last_pos ?? 0);
    // Stable snapshot of the resume position: the mount effect below must read
    // the latest value without re-running (and recreating the player) every time
    // a refetched file updates last_pos — that recreation was causing a full
    // reload whenever the tab regained focus.
    const resumeStartRef = useRef(resumeStart);
    useEffect(() => { resumeStartRef.current = resumeStart; }, [resumeStart]);

    // Wait for the first successful file fetch before mounting the player so
    // `resumeStartRef` holds the latest last_pos (startat would otherwise be
    // built from a stale/zero resume point). This is state keyed on the file id
    // rather than the `extendedFile` object itself: the mount effect must re-run
    // when the FIRST fetch resolves, but must NOT re-run (and rebuild the player)
    // on later refetches, or playback would restart mid-watch.
    const [extendedReadyForFile, setExtendedReadyForFile] = useState<number | null>(null);
    useEffect(() => {
        if (extendedFile || extendedFileError) {
            setExtendedReadyForFile((prev) => (prev === file.id ? prev : file.id));
        }
    }, [extendedFile, extendedFileError, file.id]);

    // Tracks whether playback actually started in this session. Progress is only
    // reported once the media has played, so merely opening a movie (or having
    // the startat seek fail and currentTime sit at 0) can never overwrite a
    // stored "continue watching" position with a stale 0.
    const hasPlayedRef = useRef(false);

    // True once playback has advanced past the session's resume point. It tells
    // a deliberate user seek (which may legitimately drop below the stored
    // resume point) apart from the initial startat seek or a failed restart-to-0,
    // which must never regress the saved "continue watching" position.
    const passedResumeRef = useRef(false);
    // The engine applies the resume position (startat) with an automatic seek
    // as the FIRST seeking of the session — that one is never a user action, so
    // it must not lift the regress guard. Every later seek (seekbar drag, arrow
    // keys, click-to-seek, tap-to-seek) is user-initiated and may legitimately
    // land below the resume point (e.g. rewinding to rewatch a movie while it
    // is paused), so it unlocks saving again.
    const sessionSeekCountRef = useRef(0);
    // Once the user has deliberately sought, allow saving positions below the
    // session's resume point again (e.g. scrubbing back or rewatching a movie).
    const allowRegressRef = useRef(false);

    // Error mirror kept in a ref so `saveProgress` can gate on it without the
    // `error` state in its dependency array: the player-mount effect depends on
    // saveProgress, so a changing `error` state would otherwise tear down and
    // rebuild the (already-failed) player every time an error message changed.
    const errorRef = useRef<string | null>(null);
    useEffect(() => { errorRef.current = error; }, [error]);

    // Snapshot the saveable playhead, applying the regress guards. Null when
    // there is nothing legitimate to report.
    const collectProgress = useCallback((): { position: number; duration: number } | null => {
        const el = elRef.current;
        if (!el || errorRef.current) return null;
        const position = Math.floor(el.currentTime || 0);
        // Never report 0, never report a session that never started playing,
        // and never regress a stored resume point to a smaller value (e.g.
        // when the startat seek failed and playback restarted from 0) — that
        // would wipe the user's saved watch position. Once the user has
        // deliberately sought (allowRegressRef), smaller positions are valid.
        if (position <= 0 || !hasPlayedRef.current) return null;
        if (resumeStartRef.current > 0 && position < resumeStartRef.current && !allowRegressRef.current) return null;
        return { position, duration: el.duration || 0 };
    }, []);

    // Save progress to the backend (queued write-ahead in api.ts, so a failed
    // request is retried on the next flush instead of being dropped).
    const saveProgress = useCallback(() => {
        const data = collectProgress();
        if (!data) return;
        updateProgress({
            fileId: file.id,
            position: data.position,
            duration: data.duration
        });
    }, [file.id, updateProgress, collectProgress]);

    // Unload-safe save for tab hide / page teardown: an axios call dispatched
    // during pagehide is aborted with the page, losing exactly the final
    // position. Queue locally first (survives even if the fetch dies), then
    // fire a keepalive fetch the browser lets finish after unload.
    const saveProgressOnHide = useCallback(() => {
        const data = collectProgress();
        if (!data) return;
        const pending = queuePendingProgress(file.id, data.position, data.duration);
        try {
            const token = localStorage.getItem('access_token');
            void fetch(`${API_BASE}/api/files/${file.id}/progress`, {
                method: 'POST',
                keepalive: true,
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({
                    position: data.position,
                    duration: data.duration,
                    client_ts: pending.clientTs,
                }),
            }).then((res) => {
                if (res.ok) clearPendingProgress(file.id, pending.clientTs);
            }).catch(() => { /* queued entry flushes on next launch */ });
        } catch { /* queued entry flushes on next launch */ }
    }, [file.id, collectProgress]);

    // movi-player: construct directly via `new Ctor()` and mount into a plain
    // holder div. The engine's constructor schedules a microtask that sets the
    // host `tabindex` attribute, which violates the custom element spec — so
    // `document.createElement('movi-player')` (what React uses for <MoviTag>)
    // throws "The result must not have attributes" in WebKit and returns a
    // broken element in Chromium. Direct construction bypasses that check.
    // The engine dispatches native-like events that don't bubble, so listeners
    // are wired directly here to keep progress saving + the minimized bar in
    // sync. Playback features (quality/speed/audio/subtitles/PiP/HDR/resume,
    // gestures, hotkeys) are handled by the element's own UI.
    useEffect(() => {
        if (moviStatus !== 'ready') return;
        if (isImage) return;
        // Wait for the fresh file fetch so `resumeStartRef` holds the latest
        // last_pos before the engine is constructed — otherwise the startat
        // resume position could be read as 0 (player mounts before the fetch).
        // `extendedReadyForFile` (not `extendedFile`) gates this so later
        // refetches don't recreate the player mid-playback.
        if (extendedReadyForFile !== file.id) return;
        const holder = moviMountRef.current;
        const Ctor = (window as any).customElements?.get('movi-player');
        if (!holder || !Ctor) return;
        const el = new Ctor() as any;
        el.setAttribute('src', authorizedStreamUrl);
        el.setAttribute('autoplay', '');
        el.setAttribute('controls', '');
        el.setAttribute('playsinline', '');
        el.setAttribute('theme', 'dark');
        el.setAttribute('title', file.file_name);
        el.setAttribute('fastseek', '');
        el.setAttribute('noerrorscreen', '');
        el.setAttribute('sw', 'auto');
        // Client-side buffer cap in MB (engine default when unset). The server
        // prefetches ~192MB ahead from Telegram, so a 128MB engine buffer
        // absorbs chunk-pipeline jitter without stalling on jitter spikes —
        // the "sometimes buffering" stall. Higher values smooth high-bitrate
        // files further but cost browser RAM (matters on low-end TVs).
        el.setAttribute('buffersize', '128');
        hasPlayedRef.current = false;
        passedResumeRef.current = false;
        sessionSeekCountRef.current = 0;
        allowRegressRef.current = false;
        if (!isVideo) el.setAttribute('audioonly', '');
        if (resumeStartRef.current > 0) el.setAttribute('startat', String(resumeStartRef.current));
        el.style.width = '100%';
        el.style.height = '100%';
        holder.replaceChildren(el);
        elRef.current = el;
        // The engine's constructor sets the host tabindex on a microtask, so
        // focus is deferred a tick. Without this the player never has focus on
        // open and its hotkeys stay dead until the user clicks the video.
        setTimeout(() => { try { el.focus({ preventScroll: true }); } catch { /* noop */ } }, 0);

        // Recovery is error-driven, not token-driven: the URL keeps the token
        // it mounted with. If a later range really 401s after a refresh, the
        // engine reports an error and only then do we re-source at the same
        // playhead with the new token. Switching tabs therefore never reloads
        // the film.
        let recoveryAttempts = 0;
        let pendingRecoverRestore: (() => void) | null = null;
        const recoverStream = () => {
            if (recoveryAttempts >= 2) return false;
            const freshUrl = getAuthorizedUrl(file.stream_url || '', localStorage.getItem('access_token') || '');
            if (!freshUrl || freshUrl === (el.getAttribute('src') || '')) return false;
            recoveryAttempts += 1;
            const wasPlaying = !el.paused;
            const prevTime = el.currentTime || 0;
            try {
                el.source({ video: { src: freshUrl, type: 'video/mp4' } });
            } catch { return false; }
            // A still-pending restore from an earlier recovery must not fire
            // against this source with its stale playhead.
            if (pendingRecoverRestore) el.removeEventListener('loadeddata', pendingRecoverRestore);
            const restore = () => {
                if (pendingRecoverRestore === restore) pendingRecoverRestore = null;
                try { if (prevTime > 0) el.currentTime = prevTime; } catch { /* noop */ }
                if (wasPlaying) {
                    try { el.play(); } catch { /* noop */ }
                }
                el.removeEventListener('loadeddata', restore);
            };
            pendingRecoverRestore = restore;
            el.addEventListener('loadeddata', restore);
            return true;
        };
        recoverStreamRef.current = recoverStream;

        // YouTube-like tab switching: backgrounding the tab must not rebuild
        // the player. If the browser pauses/throttles the element while hidden,
        // resume from the current playhead on return — never reset the source
        // or currentTime, which is what caused the fresh buffer plus A/V drift.
        let playingBeforeHide = false;
        const onPageHide = () => saveProgressOnHide();
        window.addEventListener('pagehide', onPageHide);
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') {
                playingBeforeHide = !el.paused;
                // Backgrounding is the last reliable chance to save before
                // the OS/browser kills the tab; hidden-tab timers are
                // throttled, so the periodic save may not fire again.
                saveProgressOnHide();
                return;
            }
            if (!playingBeforeHide || !el.paused) return;
            setTimeout(() => {
                if (el.paused) {
                    try { el.play().catch(() => { /* noop */ }); } catch { /* noop */ }
                }
            }, 0);
        };
        document.addEventListener('visibilitychange', onVisibility);

        // The engine's hotkeys only fire when a keydown bubbles through the host
        // element, so any focus drift (e.g. focus lingering on the shadow-DOM
        // fullscreen button after clicking it, or on an overlay button) silently
        // kills them. On fullscreen, bring focus back so keys keep working.
        const onFullscreenChange = () => {
            if (document.fullscreenElement === el) {
                setTimeout(() => { try { el.focus({ preventScroll: true }); } catch { /* noop */ } }, 0);
            }
        };
        document.addEventListener('fullscreenchange', onFullscreenChange);

        // Broader guard: if a player control key is pressed while focus is
        // outside the player (body, overlay chrome, stale focused element),
        // route it to the player instead of dropping it. Only fires when the
        // element itself is NOT on the event path, so there's no double handling.
        const isEditableTarget = (t: any) =>
            t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ||
            t instanceof HTMLSelectElement || !!(t as HTMLElement)?.isContentEditable;
        const isInteractiveTarget = (t: any) =>
            t instanceof HTMLElement &&
            (t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'INPUT' ||
             t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
        const CONTROL_KEYS = new Set([' ', 'k', 'K', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'm', 'M', 'f', 'F', 'p', 'P', 's', 'S']);
        // Guards against the forwarded synthetic keydown re-entering this same
        // window capture listener and being re-forwarded (an infinite loop if
        // focus ever fails to land on the element).
        let forwarding = false;
        const onKeyDown = (e: KeyboardEvent) => {
            if (forwarding) return;
            if (e.defaultPrevented || isMinimizedRef.current || !CONTROL_KEYS.has(e.key)) return;
            // Skip Ctrl/Cmd/Alt combos — they belong to the browser/app
            // (Ctrl+F find, Ctrl+S save, Ctrl+P print, Alt+Arrow back/forward),
            // never to the player. Plain keys only.
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const t = e.target as any;
            if (isEditableTarget(t) || isInteractiveTarget(t)) return;
            if (document.activeElement === el ||
                el.contains(document.activeElement as Node) ||
                el.shadowRoot?.contains(document.activeElement as Node)) return;
            e.preventDefault();
            try { el.focus({ preventScroll: true }); } catch { /* noop */ }
            forwarding = true;
            try {
                el.dispatchEvent(new KeyboardEvent('keydown', {
                    key: e.key, code: e.code, bubbles: true, cancelable: true,
                    ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey,
                }));
            } finally {
                forwarding = false;
            }
        };
        window.addEventListener('keydown', onKeyDown, true);

        const syncDuration = () => {
            const d = el.duration;
            if (typeof d === 'number' && isFinite(d) && d > 0) setDuration(d);
        };
        const onTime = () => {
            const t = el.currentTime || 0;
            // currentTime state is only read when minimized or in the first
            // seconds — updating it on every timeupdate (~4x/s) re-rendered
            // the whole overlay for nothing.
            if (isMinimizedRef.current || t < 5) setCurrentTime(t);
            if (t > resumeStartRef.current + 1) passedResumeRef.current = true;
        };
        const onLoaded = () => { syncDuration(); setIsLoading(false); };
        const onPlay = () => { hasPlayedRef.current = true; setIsPlaying(true); };
        // Pausing via the engine's own controls (not our togglePlay) never
        // reached saveProgress, so the position at pause — and any seek done
        // while paused — was only saved by the next periodic tick (which is
        // gated on isPlaying and never fires while paused) or unmount. A
        // power cut while paused lost it all. Save on every pause.
        const onPause = () => { setIsPlaying(false); saveProgress(); };
        const onPlaying = () => { hasPlayedRef.current = true; setIsLoading(false); recoveryAttempts = 0; };
        const onWaiting = () => setIsLoading(true);
        const onEnded = () => { setIsPlaying(false); saveProgress(); };
        const fail = (msg: string) => {
            // A rotated token turns later range requests into 401s. Re-source
            // once at the same playhead with the current token; only surface
            // the failure when that cannot help (same URL, no token, retried).
            if (recoverStream()) { setIsLoading(true); return; }
            setIsLoading(false);
            setError(msg);
        };
        const onState = (e: any) => {
            const s = e.detail;
            // A seek that happens after playback has advanced past the resume
            // point, or after the engine's own initial startat seek (the first
            // seeking of the session), is deliberate — so allow saving below
            // the resume point from here on. The startat seek itself and any
            // failed restart-to-0 occur before that, and must never wipe the
            // saved "continue watching" position.
            if (s === 'seeking') {
                sessionSeekCountRef.current++;
                if (passedResumeRef.current || sessionSeekCountRef.current > 1) allowRegressRef.current = true;
            }
            if (s === 'buffering' || s === 'loading' || s === 'seeking') setIsLoading(true);
            else if (s === 'playing' || s === 'ready' || s === 'paused' || s === 'ended') setIsLoading(false);
            if (s === 'error') fail('Unable to play this media.');
            syncDuration();
        };
        const onError = (e?: any) => {
            const msg = (e as any)?.detail?.message || 'Unable to play this media.';
            fail(msg);
        };

        el.addEventListener('timeupdate', onTime);
        el.addEventListener('durationchange', onLoaded);
        el.addEventListener('loadeddata', onLoaded);
        el.addEventListener('play', onPlay);
        el.addEventListener('pause', onPause);
        el.addEventListener('playing', onPlaying);
        el.addEventListener('waiting', onWaiting);
        el.addEventListener('ended', onEnded);
        el.addEventListener('statechange', onState);
        el.addEventListener('error', onError);

        return () => {
            saveProgress();
            window.removeEventListener('pagehide', onPageHide);
            document.removeEventListener('fullscreenchange', onFullscreenChange);
            document.removeEventListener('visibilitychange', onVisibility);
            if (recoverStreamRef.current === recoverStream) recoverStreamRef.current = null;
            window.removeEventListener('keydown', onKeyDown, true);
            el.removeEventListener('timeupdate', onTime);
            el.removeEventListener('durationchange', onLoaded);
            el.removeEventListener('loadeddata', onLoaded);
            el.removeEventListener('play', onPlay);
            el.removeEventListener('pause', onPause);
            el.removeEventListener('playing', onPlaying);
            el.removeEventListener('waiting', onWaiting);
            el.removeEventListener('ended', onEnded);
            el.removeEventListener('statechange', onState);
            el.removeEventListener('error', onError);
            if (pendingRecoverRestore) el.removeEventListener('loadeddata', pendingRecoverRestore);
            if (elRef.current === el) elRef.current = null;
            try { el.dispose?.(); } catch { /* noop */ }
            holder.replaceChildren();
        };
    }, [moviStatus, file.id, authorizedStreamUrl, file.file_name, isVideo, isImage, saveProgress, saveProgressOnHide, extendedReadyForFile]);

    // Save progress periodically
    useEffect(() => {
        const interval = setInterval(() => {
            if (isPlaying && elRef.current && !error) saveProgress();
        }, 10000);

        return () => clearInterval(interval);
    }, [isPlaying, file.id, error, saveProgress]);

    const togglePlay = useCallback((e?: any) => {
        e?.stopPropagation();
        const el = elRef.current;
        if (!el) return;
        if (!el.paused) {
            el.pause();
            saveProgress();
        } else {
            el.play().catch(() => { /* noop */ });
        }
    }, [saveProgress]);

    const handleSkip = useCallback((seconds: number) => {
        const el = elRef.current;
        if (!el) return;
        el.currentTime = (el.currentTime || 0) + seconds;
    }, []);

    // Root cause of the "clicked a button, controls go dead" reports: after
    // clicking any overlay-chrome button, focus parks ON that <button>. The
    // window keydown forwarder deliberately skips BUTTON targets (Space must
    // activate buttons, not toggle play), so every player hotkey silently
    // dies until the user clicks the video again. The engine refocuses itself
    // on pointerdown inside its own host, but clicks on OUR overlay never
    // reach it — so every overlay action must hand focus back explicitly.
    const focusPlayer = useCallback(() => {
        const el = elRef.current;
        if (!el) return;
        try { (document.activeElement as HTMLElement)?.blur?.(); } catch { /* noop */ }
        try { el.focus({ preventScroll: true }); } catch { /* noop */ }
    }, []);

    // Subtitle picker modal: while open, focus belongs to the modal. Hand it
    // back to the player only on the true→false transition — the mount run
    // (false initially, no element yet) must not steal focus.
    const prevPickerRef = useRef(showSubPicker);
    useEffect(() => {
        if (prevPickerRef.current && !showSubPicker) focusPlayer();
        prevPickerRef.current = showSubPicker;
    }, [showSubPicker, focusPlayer]);

    // Declare the attached external subtitle tracks on the element. This reloads
    // the source (movi-player's documented way to attach external subs); the
    // previous playhead position is restored once the media is loaded again.
    // Every track in `subtitleTracks` becomes a switchable VTT track — the
    // player's own subtitle menu then lists them alongside the native embedded
    // tracks. Re-sourcing is skipped when there are no tracks to keep a first
    // mount (empty subtitleTracks) from needlessly reloading the video.
    useEffect(() => {
        const el = elRef.current;
        if (!el || subtitleTracks.length === 0) return;
        const prevTime = el.currentTime || 0;
        const activeIdxRef = activeSubKeyRef.current === null ? -1 : subtitleTracks.findIndex((t) => t.key === activeSubKeyRef.current);
        el.source({
            video: { src: authorizedStreamUrl, type: 'video/mp4' },
            subtitles: subtitleTracks.map((t, i) => ({
                src: t.url,
                lang: `s${i}`,
                label: t.label || 'Subtitles',
                format: 'vtt',
            })),
        });
        const restore = () => {
            try {
                if (prevTime > 0) el.currentTime = prevTime;
            } catch { /* noop */ }
            // Re-apply the active track after the reloaded source registers it
            // (selecting too early, before the subtitles array is parsed, is a no-op).
            if (activeIdxRef >= 0) {
                try { el.selectSubtitleLang(`s${activeIdxRef}`); } catch { /* noop */ }
            }
            el.removeEventListener('loadeddata', restore);
        };
        el.addEventListener('loadeddata', restore);
        // If the tracks change again (or we unmount) before loadeddata fires,
        // this restore is stale — remove it so it cannot seek the NEW source
        // back to the old playhead / re-select the old subtitle lang.
        return () => { el.removeEventListener('loadeddata', restore); };
    }, [subtitleTracks, authorizedStreamUrl]);

    // Switch the active subtitle track (null = off). The track list snapshot
    // is captured upfront so changing `subtitleTracks` after a selection does
    // not re-source the player just to keep a lang in sync.
    useEffect(() => {
        const el = elRef.current;
        if (!el) return;
        if (activeSubKey === null) {
            try { el.selectSubtitleLang(null); } catch { /* noop */ }
            return;
        }
        const idx = subtitleTracks.findIndex((t) => t.key === activeSubKey);
        if (idx === -1) return;
        try { el.selectSubtitleLang(`s${idx}`); } catch { /* noop */ }
    }, [activeSubKey]);

    const handleMouseMove = () => {
        setShowControls(true);
        if (hideControlsTimeout.current) {
            clearTimeout(hideControlsTimeout.current);
        }
        hideControlsTimeout.current = setTimeout(() => {
            if (isPlaying && !isMinimized) setShowControls(false);
        }, 3000);
    };

    useEffect(() => {
        return () => {
            if (hideControlsTimeout.current) {
                clearTimeout(hideControlsTimeout.current);
            }
        };
    }, []);

    const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

    return (
        <div
            data-theme="dark"
            className={`fixed transition-all duration-300 ease-in-out z-[100] ${
                isMinimized
                    ? 'bottom-0 left-0 right-0 h-20 bg-dark-900 border-t border-white/10 pb-[env(safe-area-inset-bottom)] shadow-2xl lg:pb-0'
                    : 'inset-0 bg-black flex items-center justify-center font-sans'
            }`}
            onMouseMove={!isMinimized ? handleMouseMove : undefined}
        >
            {/* Media Element */}
            <div className={`w-full h-full ${isMinimized ? 'hidden' : 'flex items-center justify-center'}`}>
                {isImage ? (
                    <img
                        src={imageUrl}
                        alt={file.file_name}
                        className="max-h-full max-w-full object-contain"
                        referrerPolicy="no-referrer"
                        onLoad={() => setError(null)}
                        onError={() => setError('Failed to load this image. The link may have expired — try reopening it.')}
                    />
                ) : error ? (
                    // Solid panel (no backdrop-blur, no scale animation): on
                    // Chromium a backdrop-filter element that also runs a
                    // scale transform composites the blurred backdrop on a
                    // separate layer, which can render offset from the content
                    // and look like the icon and the background are apart.
                    <div className="mx-4 w-full max-w-[calc(100vw-2rem)] text-center p-6 sm:mx-0 sm:max-w-md sm:p-8 bg-dark-900/95 border border-white/[0.05] rounded-2xl shadow-2xl z-10 animate-fade-in">
                        <div className="w-16 h-16 rounded-2xl bg-yellow-500/20 flex items-center justify-center mx-auto mb-5 border border-yellow-500/30">
                            <AlertTriangle className="w-8 h-8 text-yellow-400" />
                        </div>
                        <h3 className="text-xl font-bold text-white mb-2">Playback Not Supported</h3>
                        <p className="text-dark-300 mb-6">{error}</p>

                        <div className="flex flex-col gap-3">
                            <button
                                onClick={(e) => { e.stopPropagation(); handleOpenVlc(); }}
                                className="btn-primary flex items-center justify-center gap-2"
                            >
                                <ExternalLink className="w-4 h-4" />
                                Open in VLC
                            </button>
                            <div className="flex gap-3">
                                <Button
                                    onClick={(e) => { e.stopPropagation(); handleCopyExternalUrl(); }}
                                    className="flex-1 btn-secondary flex items-center justify-center gap-2"
                                >
                                    <Copy className="w-4 h-4" />
                                    Copy URL
                                </Button>
                                <Button
                                    onClick={(e) => { e.stopPropagation(); void handleDownload(); }}
                                    className="flex-1 btn-secondary flex items-center justify-center gap-2"
                                >
                                    <Download className="w-4 h-4" />
                                    Download
                                </Button>
                            </div>
                        </div>
                        <button
                            onClick={onClose}
                            className="mt-4 inline-flex min-h-11 items-center px-4 text-dark-400 hover:text-white text-sm transition-colors sm:mt-6 sm:min-h-0"
                        >
                            Close
                        </button>
                    </div>
                ) : (
                    <>
                        {moviStatus === 'ready' && (
                            <div className="w-full h-full">
                                <div ref={moviMountRef} className="w-full h-full" />
                            </div>
                        )}

                        {/* Loading Spinner: only before the engine mounts — after
                            'ready' the engine shows its own loader in shadow DOM,
                            so showing ours too stacks two spinners on top of each
                            other (purple over the engine's white one). */}
                        {isLoading && moviStatus !== 'ready' && !isMinimized && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                                <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-primary-500"></div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Slim top bar for the movi-player engine (it has its own bottom controls) */}
            {/* Images keep their chrome even on error: the error panel is
                unreachable for images (the <img> branch wins), so gating the
                top bar on !error left a broken image with no way to close. */}
            {(isImage || moviStatus === 'ready') && (!error || isImage) && !isMinimized && (
                <div
                    className={`absolute top-0 left-0 right-0 p-3 sm:p-4 bg-gradient-to-b from-black/80 to-transparent flex items-start justify-between gap-2 z-40 transition-opacity duration-300 pointer-events-none ${
                        // `invisible` (visibility:hidden) pulls the buttons out
                        // of the tab order while faded — without it, Tab lands
                        // on invisible controls and Space fires unseen buttons.
                        showControls ? 'opacity-100' : 'opacity-0 invisible'
                    }`}
                >
                    <div className="min-w-0 flex-1 pr-2">
                        <h3 className="truncate font-display text-base font-normal text-white sm:text-lg">{file.file_name}</h3>
                        {((extendedFile?.last_pos || 0) > 0) && currentTime < 5 && (
                            <p className="text-xs text-primary-400">Resumed from {formatDuration(extendedFile?.last_pos || 0)}</p>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1 pointer-events-auto sm:gap-2">
                        <button
                            onClick={() => setShowSubPicker(true)}
                            aria-label="Load subtitles"
                            className={`grid h-11 w-11 shrink-0 place-items-center p-2 text-white hover:bg-white/20 rounded-full transition-colors lg:h-auto lg:w-auto ${subtitleTracks.length > 0 ? 'text-primary-400' : ''}`}
                            title="Load Subtitles"
                        >
                            <Subtitles className="w-6 h-6" />
                        </button>
                        <button
                            onClick={() => setMinimized(true)}
                            aria-label="Minimize player"
                            className="grid h-11 w-11 shrink-0 place-items-center p-2 text-white hover:bg-white/20 rounded-full transition-colors lg:h-auto lg:w-auto"
                            title="Minimize"
                        >
                            <ChevronDown className="w-6 h-6" />
                        </button>
                        <button
                            onClick={onClose}
                            aria-label="Close player"
                            className="grid h-11 w-11 shrink-0 place-items-center p-2 text-white hover:bg-white/20 rounded-full transition-colors lg:h-auto lg:w-auto"
                        >
                            <X className="w-6 h-6" />
                        </button>
                    </div>
                </div>
            )}

            {/* Minimized Controls */}
            {isMinimized && (
                <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 p-3 h-full sm:gap-4">
                    <div className="flex items-center gap-3 overflow-hidden flex-1 cursor-pointer" onClick={() => setMinimized(false)}>
                        <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-lg bg-dark-800 flex items-center justify-center flex-shrink-0 overflow-hidden border border-white/5 relative">
                            {file.thumbnail_url ? (
                                <AuthImage src={file.thumbnail_url} alt={file.file_name} className="w-full h-full object-cover" />
                            ) : isImage ? (
                                <img src={imageUrl} alt={file.file_name} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                            ) : (
                                isVideo ? <Film className="w-6 h-6 text-primary-400" /> : <Music className="w-6 h-6 text-primary-400" />
                            )}
                        </div>
                        <div className="truncate flex-1 min-w-0">
                            <h4 className="text-sm font-bold text-white truncate leading-tight">{file.file_name}</h4>
                            <p className="text-xs text-dark-400 font-mono">{formatDuration(currentTime)} / {formatDuration(duration)}</p>
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5 sm:gap-3">
                        <button onClick={(e) => { e.stopPropagation(); handleSkip(-10); }} aria-label="Back 10 seconds" className="grid h-11 w-11 place-items-center p-2 text-dark-300 hover:text-white lg:h-auto lg:w-auto">
                            <SkipBack className="w-5 h-5" />
                        </button>
                        <button
                            onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                            aria-label={isPlaying ? 'Pause' : 'Play'}
                            className="grid h-11 w-11 place-items-center p-2 bg-primary-600 rounded-full text-white hover:bg-primary-500 shadow-lg shadow-primary-500/20 lg:h-auto lg:w-auto"
                        >
                            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); handleSkip(10); }} aria-label="Forward 10 seconds" className="grid h-11 w-11 place-items-center p-2 text-dark-300 hover:text-white lg:h-auto lg:w-auto">
                            <SkipForward className="w-5 h-5" />
                        </button>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5 border-l border-white/10 pl-1 sm:gap-2 sm:pl-4">
                        <button onClick={() => { setMinimized(false); focusPlayer(); }} aria-label="Maximize player" className="grid h-11 w-11 place-items-center p-2 text-dark-400 hover:text-white lg:h-auto lg:w-auto" title="Maximize">
                            <ChevronUp className="w-5 h-5" />
                        </button>
                        <button onClick={onClose} aria-label="Close player" className="grid h-11 w-11 place-items-center p-2 text-dark-400 hover:text-red-400 lg:h-auto lg:w-auto" title="Close">
                            <X className="w-5 h-5" />
                        </button>
                    </div>

                    {/* Progress bar line at top */}
                    <div className="absolute top-0 left-0 right-0 h-0.5 bg-dark-800">
                        <div className="h-full bg-primary-500" style={{ width: `${progressPercent}%` }}></div>
                    </div>
                </div>
            )}

            {/* Subtitle Picker: attached tracks + local upload + internet search */}
            {showSubPicker && (
                <div className="absolute inset-0 z-50 flex items-center justify-center" onClick={() => setShowSubPicker(false)}>
                    <div className="absolute inset-0 bg-black/60" />
                    <div
                        className="relative bg-dark-900/95 backdrop-blur-xl rounded-2xl border border-white/10 p-4 sm:p-6 animate-scale-in max-w-md w-full mx-4 max-h-[85dvh] overflow-y-auto sm:max-h-[80vh]"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <h3 className="text-lg font-bold text-white mb-1">Subtitles</h3>
                        <p className="text-sm text-dark-300 mb-4">Load from file or search the internet</p>

                        {/* Attached tracks (uploaded + internet downloads) */}
                        {subtitleTracks.length > 0 && (
                            <div className="mb-4">
                                <p className="text-xs uppercase tracking-wider text-dark-400 font-medium mb-2">Loaded tracks</p>
                                <div className="space-y-1.5">
                                    {subtitleTracks.map((t) => (
                                        <button
                                            key={t.key}
                                            onClick={() => setActiveSubKey(activeSubKey === t.key ? null : t.key)}
                                            className={`flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition-colors sm:min-h-0 ${
                                                activeSubKey === t.key
                                                    ? 'border-primary-500/60 bg-primary-500/10 text-primary-300'
                                                    : 'border-white/10 bg-white/[0.03] text-dark-200 hover:bg-white/[0.06]'
                                            }`}
                                            title="Click to enable / disable"
                                        >
                                            <span className="text-sm truncate">{t.label}</span>
                                            <span className="text-xs text-primary-400 flex-shrink-0">{activeSubKey === t.key ? 'ON' : 'OFF'}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Local file upload */}
                        <button
                            onClick={() => subtitleInputRef.current?.click()}
                            className="w-full py-3 border-2 border-dashed border-white/20 rounded-xl text-white/60 hover:border-primary-500/50 hover:text-primary-400 transition-colors flex flex-col items-center gap-2 mb-4"
                        >
                            <Subtitles className="w-6 h-6" />
                            <span className="text-sm font-medium">Choose .srt or .vtt file</span>
                        </button>

                        {/* Internet search */}
                        <div className="border-t border-white/10 pt-4">
                            <div className="flex items-center justify-between mb-2">
                                <p className="text-xs uppercase tracking-wider text-dark-400 font-medium">Search internet</p>
                                <button
                                    onClick={handleInternetSearch}
                                    disabled={internetLoading}
                                    className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-500 text-white text-xs font-medium transition-colors disabled:opacity-50 sm:min-h-0"
                                >
                                    {internetLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                                    {internetLoading ? 'Searching…' : 'Search'}
                                </button>
                            </div>

                            {internetError && (
                                <p className="text-xs text-red-400 mb-2">{internetError}</p>
                            )}

                            {internetWarnings.map((w) => (
                                <p key={w} className="text-xs text-amber-400 mb-2">{w}</p>
                            ))}

                            {internetSubs === null && !internetLoading && (
                                <p className="text-xs text-dark-400">Search OpenSubtitles and other providers for this movie / episode.</p>
                            )}

                            {internetSubs && internetSubs.length === 0 && (
                                <p className="text-xs text-dark-400">No internet subtitles found for this title.</p>
                            )}

                            {internetSubs && internetSubs.length > 0 && (
                                <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                                    {internetSubs.map((s) => {
                                        const key = `${s.provider}:${s.id}`;
                                        const selected = selectedInternet.has(key);
                                        const alreadyLoaded = subtitleTracks.some((t) => t.key === key);
                                        return (
                                            <div
                                                key={key}
                                                onClick={() => !alreadyLoaded && toggleInternetSelect(key)}
                                                className={`flex min-h-11 items-center gap-2 px-3 py-2.5 rounded-lg border text-left cursor-pointer transition-colors sm:min-h-0 sm:py-2 ${
                                                    alreadyLoaded
                                                        ? 'border-white/5 bg-white/[0.02] opacity-50'
                                                        : selected
                                                            ? 'border-primary-500/60 bg-primary-500/10'
                                                            : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.06]'
                                                }`}
                                            >
                                                <span className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 text-[11px] ${selected ? 'bg-primary-500 border-primary-500 text-white' : 'border-white/30'}`}>
                                                    {selected ? '✓' : ''}
                                                </span>
                                                <div className="min-w-0 flex-1">
                                                    <p className="text-sm text-white truncate">{s.name}</p>
                                                    <p className="text-[12px] text-dark-400">
                                                        {s.provider} · {s.language_name || s.language} · {s.score.toLocaleString()} downloads
                                                    </p>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {internetSubs && internetSubs.length > 0 && (
                                <button
                                    onClick={handleAttachInternet}
                                    disabled={attachingSubs || selectedInternet.size === 0}
                                    className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 py-2 rounded-lg bg-primary-600 hover:bg-primary-500 text-white text-sm font-medium transition-colors disabled:opacity-50 sm:min-h-0"
                                >
                                    {attachingSubs && <Loader2 className="w-4 h-4 animate-spin" />}
                                    {attachingSubs ? 'Attaching…' : `Add selected (${selectedInternet.size})`}
                                </button>
                            )}
                        </div>

                        <button
                            onClick={() => setShowSubPicker(false)}
                            className="mt-3 inline-flex min-h-11 w-full items-center justify-center py-2 text-dark-400 hover:text-white text-sm transition-colors sm:min-h-0"
                        >
                            Close
                        </button>
                    </div>
                </div>
            )}
            <input
                ref={subtitleInputRef}
                type="file"
                accept=".srt,.vtt"
                onChange={handleSubtitleFile}
                className="hidden"
            />
        </div>
    );
}

// Helper button component for cleaner code
function Button({ onClick, className, children }: { onClick?: (e: any) => void, className?: string, children: React.ReactNode }) {
    return (
        <button onClick={onClick} className={className}>
            {children}
        </button>
    );
}
