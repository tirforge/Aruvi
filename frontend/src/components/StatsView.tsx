/**
 * StatsView — the projection booth.
 *
 * A live reading of the machine behind the library: CPU, RAM, network,
 * the chunk cache (backward + forward prebuffer), disk, uptime and the
 * streamer log ring. Everything comes from GET /api/stats, polled every
 * two seconds while the room is open.
 *
 * Metrics are readable by any signed-in user; logs and the per-video cache
 * table are admin/debug-only and arrive empty for everyone else, with
 * `privileged` telling us which we got.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
    Check, Copy, Lock, Pause, Play, RefreshCw, ShieldAlert,
} from 'lucide-react';
import {
    useStats,
    type StatsCacheVideo,
    type StatsHistoryPoint,
} from '../lib/api';

type LogLevel = 'all' | 'info' | 'warn' | 'error';

const LOG_LEVELS: Array<{ id: LogLevel; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'info', label: 'Info' },
    { id: 'warn', label: 'Warn' },
    { id: 'error', label: 'Error' },
];

/** Tab-scoped, never localStorage: closing the tab forgets the password. */
const PASSWORD_KEY = 'aruvi-stats-password';

/** 0–100, never NaN. */
function pct(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(100, Math.max(0, value));
}

/** MB, or GB once it stops being readable as MB. */
function fmtMb(mb: number): string {
    if (!Number.isFinite(mb)) return '—';
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
    return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

function fmtRate(mbps: number): string {
    if (!Number.isFinite(mbps)) return '0.0';
    if (mbps >= 100) return mbps.toFixed(0);
    if (mbps >= 10) return mbps.toFixed(1);
    return mbps.toFixed(2);
}

function fmtUptime(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
}

function fmtCount(n: number): string {
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString();
}

function levelOf(line: string): Exclude<LogLevel, 'all'> {
    const head = line.slice(0, 24).toUpperCase();
    if (head.startsWith('ERROR') || head.startsWith('CRITICAL') || head.startsWith('FATAL')) return 'error';
    if (head.startsWith('WARNING') || head.startsWith('WARN')) return 'warn';
    return 'info';
}

/** A small area sparkline drawn from the backend's 60-sample history. */
function Sparkline({ series, height = 48, max }: {
    series: Array<{ values: number[]; className: string }>;
    height?: number;
    max?: number;
}) {
    const peak = Math.max(1, max ?? 0, ...series.flatMap((s) => s.values));
    return (
        <svg
            viewBox={`0 0 100 ${height}`}
            preserveAspectRatio="none"
            className="h-12 w-full"
            aria-hidden="true"
        >
            {series.map((s, i) => {
                const pts = s.values.map((value, j) => {
                    const x = s.values.length <= 1 ? 0 : (j / (s.values.length - 1)) * 100;
                    const y = height - pct((value / peak) * 100) / 100 * (height - 2) - 1;
                    return `${x.toFixed(2)},${y.toFixed(2)}`;
                });
                if (pts.length < 2) return null;
                return (
                    <g key={i} className={s.className}>
                        <polygon
                            points={`0,${height} ${pts.join(' ')} 100,${height}`}
                            fill="currentColor"
                            opacity={0.07}
                        />
                        <polyline
                            points={pts.join(' ')}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.5}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                            vectorEffect="non-scaling-stroke"
                        />
                    </g>
                );
            })}
        </svg>
    );
}

function MetricCard({ label, value, unit, sub, children }: {
    label: string;
    value: string;
    unit?: string;
    sub: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="glass-card flex flex-col p-5">
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-dark-500">
                {label}
            </span>
            <div className="mt-3 flex items-baseline gap-1.5">
                <span className="font-mono text-[34px] leading-none text-white tnum">{value}</span>
                {unit && <span className="font-mono text-[13px] text-dark-500">{unit}</span>}
            </div>
            <p className="mt-1.5 font-mono text-[11.5px] text-dark-500 tnum">{sub}</p>
            <div className="mt-auto pt-4">{children}</div>
        </div>
    );
}

function CacheStat({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <dt className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-dark-500">{label}</dt>
            <dd className="mt-1 font-mono text-[15px] text-dark-100 tnum">{value}</dd>
        </div>
    );
}

function PerVideoTable({ rows }: { rows: StatsCacheVideo[] }) {
    return (
        <section className="glass-card mt-3 overflow-hidden">
            <header className="flex flex-wrap items-end justify-between gap-3 border-b border-white/10 px-5 py-4">
                <div>
                    <p className="eyebrow">Per-stream cache</p>
                    <h2 className="display mt-1 text-[22px] text-white">Videos in RAM</h2>
                </div>
                <span className="font-mono text-[12px] text-dark-500 tnum">
                    {rows.length} {rows.length === 1 ? 'stream' : 'streams'}
                </span>
            </header>

            {rows.length === 0 ? (
                <p className="px-5 py-10 text-center font-mono text-[12.5px] text-dark-500">
                    Nothing cached yet — play a film and its chunks will appear here.
                </p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[760px] text-left">
                        <thead>
                            <tr className="border-b border-white/[0.06] font-mono text-[10.5px] uppercase tracking-[0.12em] text-dark-500">
                                <th className="px-5 py-2.5 font-normal">Message</th>
                                <th className="px-3 py-2.5 font-normal">Chat</th>
                                <th className="px-3 py-2.5 text-right font-normal">Backward</th>
                                <th className="px-3 py-2.5 text-right font-normal">Forward</th>
                                <th className="px-3 py-2.5 text-right font-normal">Chunks</th>
                                <th className="px-3 py-2.5 text-right font-normal">Hits</th>
                                <th className="px-3 py-2.5 text-right font-normal">Misses</th>
                                <th className="px-5 py-2.5 text-right font-normal">Evictions</th>
                            </tr>
                        </thead>
                        <tbody className="font-mono text-[12.5px] tnum">
                            {rows.map((v) => (
                                <tr
                                    key={`${v.chat_id}-${v.message_id}`}
                                    className="border-b border-white/[0.05] last:border-b-0 hover:bg-white/[0.03]"
                                >
                                    <td className="px-5 py-2.5 text-dark-100">#{v.message_id}</td>
                                    <td className="px-3 py-2.5 text-dark-400">{v.chat_id}</td>
                                    <td className="px-3 py-2.5 text-right text-dark-200">
                                        {fmtMb(v.size_mb)}
                                        <span className="text-dark-500"> / {fmtMb(v.max_mb)}</span>
                                    </td>
                                    <td className="px-3 py-2.5 text-right text-dark-300">
                                        {v.forward_max_mb > 0
                                            ? `${fmtMb(v.forward_mb)} / ${fmtMb(v.forward_max_mb)}`
                                            : '—'}
                                    </td>
                                    <td className="px-3 py-2.5 text-right text-dark-300">{fmtCount(v.chunks)}</td>
                                    <td className="px-3 py-2.5 text-right text-dark-300">{fmtCount(v.hits)}</td>
                                    <td className="px-3 py-2.5 text-right text-dark-400">{fmtCount(v.misses)}</td>
                                    <td className="px-5 py-2.5 text-right text-dark-400">{fmtCount(v.evictions)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

export default function StatsView() {
    const [paused, setPaused] = useState(false);
    const [logQuery, setLogQuery] = useState('');
    const [logLevel, setLogLevel] = useState<LogLevel>('all');
    const [follow, setFollow] = useState(true);
    const [copied, setCopied] = useState(false);
    const [password, setPassword] = useState(() => {
        try {
            return sessionStorage.getItem(PASSWORD_KEY) ?? '';
        } catch {
            return '';
        }
    });
    const [draft, setDraft] = useState('');
    const logRef = useRef<HTMLDivElement>(null);
    const copiedTimerRef = useRef<number | null>(null);
    const queryClient = useQueryClient();

    useEffect(() => {
        return () => {
            if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
        };
    }, []);

    const unlocked = password.length > 0;
    const { data, isLoading, isError, error, refetch, dataUpdatedAt } = useStats(
        unlocked,
        paused,
        password,
    );

    // 403 is overloaded on purpose: the backend uses "Admin access required"
    // for a non-admin and "Invalid stats password" for the env secret. A 401
    // is left alone so the app's JWT refresh interceptor still handles expiry.
    const errorStatus = (error as { response?: { status?: number; data?: { detail?: string } } } | null)?.response?.status;
    const errorDetail = (error as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail ?? '';
    const passwordRejected = errorStatus === 403 && /password/i.test(errorDetail);
    const notAdmin = errorStatus === 403 && /admin/i.test(errorDetail);
    const gateError = passwordRejected
        ? 'That password did not match.'
        : errorStatus === 503
            ? 'DEBUG_PASSWORD is not set on the server.'
            : '';
    const locked = !unlocked || Boolean(gateError) || notAdmin;

    // Locking must also forget the payload (logs included) that was cached
    // under the old secret. The effect runs after `password` clears, so the
    // query is already disabled and cannot refetch on removal.
    useEffect(() => {
        if (!password) queryClient.removeQueries({ queryKey: ['stats'] });
    }, [password, queryClient]);

    const unlock = (e: React.FormEvent) => {
        e.preventDefault();
        const value = draft.trim();
        if (!value) return;
        try {
            sessionStorage.setItem(PASSWORD_KEY, value);
        } catch {
            // storage blocked — the password still lives in this render
        }
        // Drop any payload cached under the previous secret (logs included).
        if (value === password) {
            void refetch();
            return;
        }
        queryClient.removeQueries({ queryKey: ['stats'] });
        setPassword(value);
    };

    const lock = () => {
        try {
            sessionStorage.removeItem(PASSWORD_KEY);
        } catch {
            // nothing to clear
        }
        setPassword('');
        setDraft('');
        setPaused(false);
    };

    const history = useMemo<StatsHistoryPoint[]>(() => data?.history ?? [], [data]);
    const logs = useMemo(() => data?.logs ?? [], [data]);

    const cpuSeries = useMemo(() => history.map((h) => h.cpu), [history]);
    const ramSeries = useMemo(() => history.map((h) => h.ram), [history]);
    const rxSeries = useMemo(() => history.map((h) => h.rx), [history]);
    const txSeries = useMemo(() => history.map((h) => h.tx), [history]);

    const filteredLogs = useMemo(() => {
        const needle = logQuery.trim().toLowerCase();
        return logs.filter((line) => {
            if (logLevel !== 'all' && levelOf(line) !== logLevel) return false;
            if (needle && !line.toLowerCase().includes(needle)) return false;
            return true;
        });
    }, [logs, logLevel, logQuery]);

    // Keep the newest line in view unless the reader scrolled up to inspect
    // something. `logs.length` alone misses the ring at capacity (500 → 500).
    const lastLine = logs.length > 0 ? logs[logs.length - 1] : '';

    useEffect(() => {
        const el = logRef.current;
        if (el && follow) el.scrollTop = el.scrollHeight;
    }, [lastLine, follow, logLevel, logQuery]);

    const copyLogs = async () => {
        try {
            await navigator.clipboard.writeText(filteredLogs.join('\n'));
            setCopied(true);
            if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = window.setTimeout(() => {
                setCopied(false);
                copiedTimerRef.current = null;
            }, 1600);
        } catch {
            // Clipboard permission denied — leave the buffer as it is.
        }
    };

    if (locked) {
        return (
            <div className="mx-auto w-full max-w-[1400px]">
                <p className="eyebrow">The projection booth</p>
                <h1 className="display mt-1 text-[clamp(2.3rem,3.6vw,3rem)] leading-none text-white">
                    System
                </h1>

                <div className="mt-8 flex min-h-[340px] items-center justify-center">
                    {notAdmin ? (
                        <div className="glass-panel w-full max-w-md p-7 text-center">
                            <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-red-500/25 bg-red-500/10">
                                <ShieldAlert className="h-5 w-5 text-red-600 dark:text-red-400" />
                            </div>
                            <h2 className="display text-[24px] text-white">Administrators only</h2>
                            <p className="mt-1.5 text-[14.5px] leading-relaxed text-dark-400">
                                This room shows the streamer log and per-video cache. Ask an
                                administrator for access.
                            </p>
                        </div>
                    ) : (
                        <form onSubmit={unlock} className="glass-panel w-full max-w-md p-7">
                            <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-white/15 bg-white/[0.03]">
                                <Lock className="h-5 w-5 text-dark-300" />
                            </div>
                            <h2 className="display text-center text-[24px] text-white">The booth is locked</h2>
                            <p className="mt-1.5 text-center text-[14.5px] leading-relaxed text-dark-400">
                                System stats, the chunk cache and the streamer log are for
                                administrators. Enter the{' '}
                                <span className="font-mono text-[13px] text-dark-200">DEBUG_PASSWORD</span>{' '}
                                from the server environment.
                            </p>

                            <label htmlFor="stats-password" className="mt-5 block font-mono text-[11px] uppercase tracking-[0.14em] text-dark-500">
                                Stats password
                            </label>
                            <input
                                id="stats-password"
                                type="password"
                                autoFocus
                                autoComplete="off"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                placeholder="••••••••"
                                className="input mt-2"
                            />

                            {gateError && (
                                <p className="mt-2 font-mono text-[12px] text-red-600 dark:text-red-400">{gateError}</p>
                            )}

                            <button type="submit" className="btn-primary mt-4 w-full">
                                Unlock
                            </button>
                            <p className="mt-3 text-center font-mono text-[11px] text-dark-500">
                                Kept in this tab only · never stored on the server
                            </p>
                        </form>
                    )}
                </div>
            </div>
        );
    }

    if (isLoading && !data) {
        return (
            <div className="mx-auto w-full max-w-[1400px]">
                <p className="eyebrow">The projection booth</p>
                <h1 className="display mt-1 text-[clamp(2.3rem,3.6vw,3rem)] leading-none text-white">
                    System
                </h1>
                <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {[0, 1, 2, 3].map((i) => (
                        <div key={i} className="glass-card h-[168px] animate-pulse" />
                    ))}
                </div>
            </div>
        );
    }

    if (isError && !data) {
        return (
            <div className="mx-auto w-full max-w-[1400px]">
                <p className="eyebrow">The projection booth</p>
                <h1 className="display mt-1 text-[clamp(2.3rem,3.6vw,3rem)] leading-none text-white">
                    System
                </h1>
                <div className="glass-card mt-8 p-6">
                    <p className="text-[15px] text-white">The stats endpoint did not answer.</p>
                    <p className="mt-1 text-[14px] leading-relaxed text-dark-400">
                        Check that the backend is running, then try again.
                    </p>
                    <button onClick={() => void refetch()} className="btn-secondary mt-4 h-9 px-4 text-[14px]">
                        <RefreshCw className="h-4 w-4" />
                        Try again
                    </button>
                </div>
            </div>
        );
    }

    const stats = data!;
    const { cpu, ram, net, cache, disk, uptime_seconds: uptime, system_uptime_seconds: systemUptime, privileged } = stats;
    const cachePct = cache.max_mb > 0 ? pct((cache.size_mb / cache.max_mb) * 100) : 0;
    const cacheRequests = cache.hits + cache.misses;
    const hitRate = cacheRequests > 0 ? (cache.hits / cacheRequests) * 100 : 0;
    const updated = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : '—';
    // A refetch failure keeps the last payload; say so instead of pretending
    // the numbers are current.
    const stale = isError && Boolean(data);

    return (
        <div className="mx-auto w-full max-w-[1400px]">
            {/* Page head */}
            <header className="anim-rise-sm flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                    <p className="eyebrow">The projection booth</p>
                    <h1 className="display mt-1 text-[clamp(2.3rem,3.6vw,3rem)] leading-none text-white">
                        System
                    </h1>
                    <p className="mt-2 font-mono text-[12.5px] text-dark-500 tnum">
                        {paused
                            ? 'Paused snapshot'
                            : stale
                                ? 'Connection lost · showing the last sample'
                                : 'Live snapshot'}{' '}
                        · updated {updated} · {history.length} samples
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-9 items-center gap-2 rounded-md border border-white/10 px-3 font-mono text-[11.5px] text-dark-400">
                        <span
                            className={`h-1.5 w-1.5 rounded-full ${
                                stale || paused ? 'bg-amber-400' : 'animate-pulse bg-emerald-400'
                            }`}
                        />
                        {stale ? 'Stale · retrying' : paused ? 'Paused' : 'Live · 2s'}
                    </span>
                    <button
                        onClick={() => setPaused((p) => !p)}
                        className="btn-secondary h-9 px-3.5 text-[14px]"
                        aria-pressed={paused}
                    >
                        {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                        {paused ? 'Resume' : 'Pause'}
                    </button>
                    <button
                        onClick={() => void refetch()}
                        className="btn-secondary h-9 px-3.5 text-[14px]"
                        title="Refresh now"
                    >
                        <RefreshCw className="h-4 w-4" />
                        Refresh
                    </button>
                    <button
                        onClick={lock}
                        className="btn-ghost h-9 px-3 text-[14px]"
                        title="Lock the room"
                        aria-label="Lock the stats room"
                    >
                        <Lock className="h-4 w-4" />
                        Lock
                    </button>
                </div>
            </header>

            {/* The four dials */}
            <div className="mt-8 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard
                    label="CPU"
                    value={cpu.toFixed(1)}
                    unit="%"
                    sub={`${history.length} samples · cgroup usage`}
                >
                    <Sparkline series={[{ values: cpuSeries, className: 'text-primary-400' }]} max={100} />
                </MetricCard>

                <MetricCard
                    label="Memory"
                    value={ram.percent.toFixed(1)}
                    unit="%"
                    sub={`${ram.used_gb.toFixed(1)} / ${ram.total_gb.toFixed(1)} GB used`}
                >
                    <Sparkline series={[{ values: ramSeries, className: 'text-primary-400' }]} max={100} />
                </MetricCard>

                <MetricCard
                    label="Network"
                    value={fmtRate(net.rx_mbps)}
                    unit="Mb/s down"
                    sub={`${fmtRate(net.tx_mbps)} Mb/s up`}
                >
                    <Sparkline
                        series={[
                            { values: rxSeries, className: 'text-primary-400' },
                            { values: txSeries, className: 'text-dark-500' },
                        ]}
                    />
                </MetricCard>

                <MetricCard
                    label="Chunk cache"
                    value={fmtMb(cache.size_mb)}
                    sub={`${fmtCount(cache.chunks)} chunks · ${hitRate.toFixed(1)}% hits`}
                >
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                        <div
                            className="h-full bg-primary-500 transition-[width] duration-500"
                            style={{ width: `${cachePct}%` }}
                        />
                    </div>
                    <p className="mt-2 font-mono text-[10.5px] text-dark-500 tnum">
                        {cache.max_mb > 0
                            ? `${cachePct.toFixed(0)}% of ${fmtMb(cache.max_mb)} across ${cache.caches} ${cache.caches === 1 ? 'video' : 'videos'}`
                            : 'No chunks cached yet'}
                    </p>
                </MetricCard>
            </div>

            {/* Cache detail + host */}
            <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-[1.6fr_1fr]">
                <section className="glass-card p-5 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <p className="eyebrow">Chunk cache</p>
                            <h2 className="display mt-1 text-[22px] text-white">Backward + forward</h2>
                        </div>
                        <span className="badge badge-success">RAM</span>
                    </div>

                    <div className="mt-5 flex flex-wrap items-end justify-between gap-3">
                        <div>
                            <div className="font-mono text-[30px] leading-none text-white tnum">
                                {fmtMb(cache.size_mb)}
                                <span className="ml-1 text-[13px] text-dark-500">/ {fmtMb(cache.max_mb)}</span>
                            </div>
                            <p className="mt-1.5 font-mono text-[10.5px] text-dark-500 tnum">
                                {cache.caches} {cache.caches === 1 ? 'per-video cache' : 'per-video caches'} ·{' '}
                                {fmtMb(cache.per_video_max_mb)} each
                            </p>
                        </div>
                        <div className="text-right font-mono text-[11.5px] text-dark-500 tnum">
                            hit rate{' '}
                            <span className="text-[15px] text-white">{hitRate.toFixed(1)}%</span>
                            <span className="ml-2 text-dark-500">{fmtCount(cacheRequests)} lookups</span>
                        </div>
                    </div>

                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                        <div
                            className="h-full bg-primary-500 transition-[width] duration-500"
                            style={{ width: `${cachePct}%` }}
                        />
                    </div>

                    <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
                        <CacheStat label="Chunks" value={fmtCount(cache.chunks)} />
                        <CacheStat label="Hits" value={fmtCount(cache.hits)} />
                        <CacheStat label="Misses" value={fmtCount(cache.misses)} />
                        <CacheStat label="Evictions" value={fmtCount(cache.evictions)} />
                    </dl>

                    {cache.forward && (
                        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-white/[0.02] px-4 py-3">
                            <div>
                                <p className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-dark-500">
                                    Forward prebuffer
                                </p>
                                <p className="mt-1 font-mono text-[13px] text-dark-200 tnum">
                                    {fmtMb(cache.forward.total_prebuffer_mb)} of{' '}
                                    {fmtMb(cache.forward.total_max_mb)} across{' '}
                                    {cache.forward.stream_count}{' '}
                                    {cache.forward.stream_count === 1 ? 'stream' : 'streams'}
                                </p>
                            </div>
                            <span className="font-mono text-[11.5px] text-dark-500">
                                read-ahead in RAM
                            </span>
                        </div>
                    )}
                </section>

                <section className="glass-card p-5 sm:p-6">
                    <p className="eyebrow">Runtime</p>
                    <h2 className="display mt-1 text-[22px] text-white">The booth</h2>

                    <dl className="mt-5 space-y-4">
                        <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] pb-3">
                            <dt className="font-mono text-[11.5px] text-dark-500">App uptime</dt>
                            <dd className="font-mono text-[15px] text-dark-100 tnum">{fmtUptime(uptime)}</dd>
                        </div>
                        {systemUptime != null && (
                            <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] pb-3">
                                <dt className="font-mono text-[11.5px] text-dark-500">Machine uptime</dt>
                                <dd className="font-mono text-[15px] text-dark-100 tnum">{fmtUptime(systemUptime)}</dd>
                            </div>
                        )}
                        <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] pb-3">
                            <dt className="font-mono text-[11.5px] text-dark-500">Disk cache</dt>
                            <dd className="font-mono text-[15px] text-dark-100 tnum">
                                {fmtMb(disk.used_mb)}
                                <span className="text-dark-500"> / {fmtMb(disk.max_mb)}</span>
                            </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] pb-3">
                            <dt className="font-mono text-[11.5px] text-dark-500">Free disk</dt>
                            <dd className="font-mono text-[15px] text-dark-100 tnum">
                                {disk.total_gb > 0 ? (
                                    <>
                                        {disk.free_gb.toFixed(1)}
                                        <span className="text-dark-500"> / {disk.total_gb.toFixed(1)} GB</span>
                                    </>
                                ) : (
                                    <span className="text-dark-500">—</span>
                                )}
                            </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                            <dt className="font-mono text-[11.5px] text-dark-500">Service</dt>
                            <dd className="font-mono text-[15px] text-dark-100">{stats.name}</dd>
                        </div>
                    </dl>

                    <p className="mt-6 font-mono text-[11px] leading-relaxed text-dark-500">
                        The chunk cache is per-video RAM. Backward holds what you have already
                        watched; forward is the read-ahead buffer. Disk cache is the cold tier.
                    </p>
                </section>
            </div>

            {/* Telegram bot pool health — admin/debug only */}
            {privileged && stats.bots.length > 0 && (
                <section className="glass-card mt-3 p-5 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <p className="eyebrow">Telegram pool</p>
                            <h2 className="display mt-1 text-[22px] text-white">Bot health</h2>
                        </div>
                        <span className="badge badge-success">
                            {stats.bots.filter((b) => b.connected).length} online
                        </span>
                    </div>
                    <div className="mt-4 overflow-x-auto">
                        <table className="w-full min-w-[640px] border-collapse text-left">
                            <thead>
                                <tr className="border-b border-white/10 font-mono text-[10.5px] uppercase tracking-[0.12em] text-dark-500">
                                    <th className="py-2 pr-3 font-normal">Bot</th>
                                    <th className="py-2 pr-3 font-normal">State</th>
                                    <th className="py-2 pr-3 font-normal">Active</th>
                                    <th className="py-2 pr-3 font-normal">Success</th>
                                    <th className="py-2 pr-3 font-normal">OK / Fail</th>
                                    <th className="py-2 pr-3 font-normal">DC warm</th>
                                </tr>
                            </thead>
                            <tbody>
                                {stats.bots.map((bot) => (
                                    <tr key={bot.index} className="border-b border-white/[0.05] last:border-0">
                                        <td className="py-2 pr-3 font-mono text-[12.5px] text-dark-200">
                                            {bot.index === 0 ? 'Main' : `Helper ${bot.index}`}
                                        </td>
                                        <td className={`py-2 pr-3 font-mono text-[12px] ${bot.connected ? 'text-emerald-400' : 'text-red-400'}`}>
                                            {bot.connected ? 'online' : 'offline'}
                                            {bot.cooldown_s > 0
                                                ? ` · ${bot.cooldown_s.toFixed(0)}s cooldown`
                                                : ''}
                                        </td>
                                        <td className="py-2 pr-3 font-mono text-[12px] text-dark-300 tnum">
                                            {bot.active}
                                        </td>
                                        <td className="py-2 pr-3 font-mono text-[12px] text-dark-200 tnum">
                                            {bot.success_rate.toFixed(1)}%
                                        </td>
                                        <td className="py-2 pr-3 font-mono text-[12px] text-dark-400 tnum">
                                            {bot.successes} / {bot.failures}
                                        </td>
                                        <td className="py-2 pr-3 font-mono text-[12px] text-dark-400">
                                            {bot.dc_warm.length > 0
                                                ? bot.dc_warm.map((dc) => `DC${dc}`).join(', ')
                                                : '—'}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {/* Per-video cache — admin/debug only */}
            {privileged ? (
                <PerVideoTable rows={cache.per_video} />
            ) : (
                <section className="glass-card mt-3 flex items-start gap-3 p-5">
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                        <p className="text-[15px] text-white">Logs and per-stream cache are restricted</p>
                        <p className="mt-1 text-[14px] leading-relaxed text-dark-400">
                            Sign in as an administrator to see which videos are cached in RAM and
                            the streamer log ring.
                        </p>
                    </div>
                </section>
            )}

            {/* Logs */}
            <section className="glass-card mt-3 overflow-hidden">
                <header className="flex flex-wrap items-center gap-3 border-b border-white/10 px-5 py-4">
                    <div className="mr-auto min-w-0">
                        <p className="eyebrow">Streamer log</p>
                        <h2 className="display mt-1 text-[22px] text-white">Recent activity</h2>
                    </div>

                    {privileged && (
                        <>
                            <div className="flex items-center gap-0.5 rounded-md border border-white/10 p-0.5">
                                {LOG_LEVELS.map((level) => (
                                    <button
                                        key={level.id}
                                        onClick={() => setLogLevel(level.id)}
                                        aria-pressed={logLevel === level.id}
                                        className={`rounded px-2.5 py-1 font-mono text-[11.5px] transition-colors ${
                                            logLevel === level.id
                                                ? 'bg-dark-800 text-white'
                                                : 'text-dark-500 hover:text-dark-200'
                                        }`}
                                    >
                                        {level.label}
                                    </button>
                                ))}
                            </div>

                            <input
                                type="text"
                                value={logQuery}
                                onChange={(e) => setLogQuery(e.target.value)}
                                placeholder="Filter lines"
                                aria-label="Filter log lines"
                                className="input h-9 w-[170px] text-[13px]"
                            />

                            <button
                                onClick={() => void copyLogs()}
                                className="btn-ghost h-9 px-2.5"
                                title="Copy visible lines"
                                aria-label="Copy visible log lines"
                            >
                                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                            </button>
                        </>
                    )}
                </header>

                <div
                    ref={logRef}
                    role="log"
                    aria-label="Streamer log"
                    aria-live="off"
                    onScroll={() => {
                        const el = logRef.current;
                        if (!el) return;
                        setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
                    }}
                    className="h-[340px] overflow-y-auto bg-dark-950/40 px-5 py-3 font-mono text-[12px] leading-[1.75]"
                >
                    {!privileged ? (
                        <p className="py-10 text-center text-dark-500">
                            Admin access required to read the streamer log.
                        </p>
                    ) : filteredLogs.length === 0 ? (
                        <p className="py-10 text-center text-dark-500">
                            {logs.length === 0
                                ? 'No lines in the ring yet.'
                                : 'No lines match this filter.'}
                        </p>
                    ) : (
                        filteredLogs.map((line, i) => {
                            const level = levelOf(line);
                            const color = level === 'error'
                                ? 'text-red-600 dark:text-red-400'
                                : level === 'warn'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-dark-300';
                            return (
                                <div key={`${i}-${line.slice(0, 32)}`} className={`whitespace-pre-wrap break-words ${color}`}>
                                    {line}
                                </div>
                            );
                        })
                    )}
                </div>

                <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-5 py-2.5 font-mono text-[11.5px] text-dark-500 tnum">
                    <span>
                        {privileged
                            ? `${fmtCount(filteredLogs.length)} of ${fmtCount(logs.length)} lines · 500-line ring`
                            : 'Restricted'}
                    </span>
                    {privileged && (
                        <button
                            onClick={() => setFollow((f) => !f)}
                            className="text-dark-500 transition-colors hover:text-white"
                        >
                            {follow ? 'Following newest' : 'Scroll paused'}
                        </button>
                    )}
                </footer>
            </section>
        </div>
    );
}
