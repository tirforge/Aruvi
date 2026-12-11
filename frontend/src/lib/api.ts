/**
* API client and hooks for TelePlay backend.
*/
import axios from 'axios';
import { useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

// Token store shared across media/thumbnail <img> srcs.
//
// Plain <img src="...?token=..."> elements capture the token at render time.
// If the token is rotated mid-session (401-driven refresh, multi-tab), every
// render-detached <img> keeps pointing at the stale token and 401s forever —
// react-query refetches won't change a component's output if it read the token
// directly. `useAccessToken` subscribes to both the in-tab custom event (fired
// by the refresh interceptor) and the `storage` event (another tab refreshed),
// so any component that builds a tokenized URL re-renders with the fresh token.
export function useAccessToken(): string {
    return useSyncExternalStore(
        (onStoreChange) => {
            window.addEventListener('storage', onStoreChange);
            window.addEventListener('access_token_changed', onStoreChange);
            return () => {
                window.removeEventListener('storage', onStoreChange);
                window.removeEventListener('access_token_changed', onStoreChange);
            };
        },
        () => localStorage.getItem('access_token') || '',
    );
}

const setStoredAccessToken = (token: string) => {
    localStorage.setItem('access_token', token);
    window.dispatchEvent(new CustomEvent('access_token_changed'));
};

// Types
export interface User {
id: number;
telegram_id: number;
username: string | null;
first_name: string | null;
last_name: string | null;
is_admin: boolean;
created_at: string;
last_active: string;
}

export interface AdminUser extends User {
file_count: number;
folder_count: number;
storage_bytes: number;
phone_number: string | null;
}

export interface AdminStats {
total_users: number;
total_files: number;
total_folders: number;
total_storage_bytes: number;
active_today: number;
egress_month_bytes: number;
egress_month_rx_bytes: number;
egress_total_bytes: number;
egress_budget_bytes: number;
egress_percent: number;
egress_source: string;
egress_interface: string;
}

export interface Folder {
id: number;
name: string;
parent_id: number | null;
user_id: number;
created_at: string;
updated_at: string;
file_count: number;
children?: Folder[];
}

export interface TelegramFile {
id: number;
user_id: number;
folder_id: number | null;
file_id: string;
file_unique_id: string;
file_name: string;
file_size: number;
mime_type: string | null;
file_type: 'video' | 'audio' | 'document' | 'image';
duration: number | null;
width: number | null;
height: number | null;
created_at: string;
updated_at: string;
stream_url: string;
thumbnail_url: string | null;
last_pos?: number;
public_hash?: string;
public_stream_url?: string;
public_watch_url?: string;
}

export interface FileListResponse {
files: TelegramFile[];
total: number;
page: number;
per_page: number;
}

export interface BotInfo {
username: string;
name?: string;
server_version: string;
}

export interface LoginCodeResponse {
code: string;
expires_at: string;
}

export interface StorageStats {
total_size: number;
limit: number;
}

export interface AuthResponse {
access_token: string;
refresh_token: string;
user: User;
}
export interface PendingCodeResponse {
detail: string;
status: string;
}
export type CodeVerificationResponse = AuthResponse | PendingCodeResponse;

// API client — use runtime config (set by index.html) or fallback to /api.
// Exported so thumbnail/image URL builders share the same origin logic.
export const API_BASE = (window as any).__BACKEND_URL__ || '';
export const api = axios.create({
baseURL: API_BASE + '/api',
});

// Resolve a backend path or URL against the backend origin (API_BASE), so
// split frontend/backend deploys build working URLs instead of 404ing on the
// frontend origin. Absolute URLs pass through untouched (concatenating an
// origin onto them would corrupt them into `https://fehttps://be/...`).
export const backendUrl = (url: string): string => {
if (!url) return '';
// Prefix slice instead of /^https?:\/\//i: the regex has super-linear
// backtracking behavior on adversarial input, a plain prefix test cannot.
// Explicitly normalize protocol-relative `//host/path` to an absolute URL
// so its foreign origin is visible to callers (and to isTrustedBackendUrl)
// instead of silently inheriting the backend protocol via `new URL`.
const lower = url.slice(0, 8).toLowerCase();
if (lower.startsWith('http://') || lower.startsWith('https://')) return url;
if (url.startsWith('//')) return `${window.location.protocol}${url}`;
try {
return new URL(url, API_BASE || window.location.origin).href;
} catch {
const base = (API_BASE || window.location.origin).replace(/\/+$/, '');
return `${base}/${url.replace(/^\/+/, '')}`;
}
};

// Shared credential-destination policy (same rule as AuthImage's fetch
// guard): an absolute URL is safe to attach tokens/cookies to only when it
// resolves to our own backend (API_BASE) or the frontend origin. Callers
// that append access/download tokens or `window.open` a backend-derived URL
// must refuse foreign origins instead of leaking credentials outward.
export const isTrustedBackendUrl = (absoluteUrl: string): boolean => {
try {
const ownOrigins = new Set([
new URL(API_BASE || window.location.origin, window.location.origin).origin,
window.location.origin,
]);
return ownOrigins.has(new URL(absoluteUrl, window.location.origin).origin);
} catch {
return false;
}
};

// Open a stream URL in VLC. The legacy `vlc://<https-url>` form is broken on
// current VLC Android: it expands `vlc://https://host/...` into the malformed
// MRL `http://https//host/...` (verified in VLC's own log on device:
// "Media location: http://https//movie..."), so playback never starts. On
// mobile browsers use an Android intent:// URI scoped to the VLC package,
// which delivers a clean ACTION_VIEW with the https stream URL (verified
// playing on device); `browser_fallback_url` keeps Chrome on the page when
// VLC is absent. Desktop keeps the vlc:// protocol form (registered by
// desktop VLC installs) -- callers that prefer copy-to-clipboard on desktop
// keep doing so.
export const isMobileBrowser = (): boolean =>
typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export const buildVlcIntentUrl = (absoluteStreamUrl: string, fallbackUrl?: string): string => {
try {
const u = new URL(absoluteStreamUrl, window.location.origin);
const scheme = u.protocol.replace(':', '');
const target = `${u.host}${u.pathname}${u.search}`;
const fb = fallbackUrl ? `;S.browser_fallback_url=${encodeURIComponent(fallbackUrl)}` : '';
// type=video/* is load-bearing: our stream URLs have no file extension,
// and VLC's VIEW filter does not resolve an untyped https intent (verified
// on device: scoped VIEW without type -> "unable to resolve Intent").
return `intent://${target}#Intent;scheme=${scheme};package=org.videolan.vlc;type=video/*${fb};end`;
} catch {
return `vlc://${absoluteStreamUrl}`;
}
};

export const openInVlc = (absoluteStreamUrl: string, fallbackUrl?: string): void => {
if (isMobileBrowser()) {
window.location.href = buildVlcIntentUrl(absoluteStreamUrl, fallbackUrl);
} else {
// Desktop VLC usually has NO vlc:// protocol handler registered (stock
// Windows VLC leaves HKCR\vlc absent — verified on a real machine), so
// window.open alone fails silently. Copy the stream URL first: if a
// handler does exist it opens VLC, otherwise the user can paste into
// VLC Media > Open Network Stream.
if (navigator.clipboard) void navigator.clipboard.writeText(absoluteStreamUrl).catch(() => {});
window.open(`vlc://${absoluteStreamUrl}`, '_blank', 'noopener,noreferrer');
}
};

// Add auth token to requests
api.interceptors.request.use((config) => {
const token = localStorage.getItem('access_token');
if (token) {
config.headers.Authorization = `Bearer ${token}`;
}
return config;
});

// Queue for failed requests during token refresh
// The refresh POST itself gets a timeout: without it a stalled backend leaves
// `isRefreshing` true forever and every queued 401 request hangs unsettled.
const REFRESH_TIMEOUT_MS = 10000;
let isRefreshing = false;
let failedQueue: Array<{
resolve: (token: string) => void;
reject: (error: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
failedQueue.forEach((prom) => {
if (error) {
prom.reject(error);
} else {
prom.resolve(token!);
}
});

failedQueue = [];
};

// Handle 401 and 429 errors
api.interceptors.response.use(
(response) => response,
async (error) => {
const originalRequest = error.config;
// Setup/abort errors carry no request config (offline, cancelled before
// send) — without this guard the lines below throw a TypeError inside the
// interceptor, masking the real error with an unhandled rejection.
if (!originalRequest?.url) {
return Promise.reject(error);
}

if (error.response?.status === 401 && !originalRequest._retry) {
if (originalRequest.url.includes('/auth/refresh')) {
// Refresh token itself failed/expired - clear everything
localStorage.removeItem('access_token');
localStorage.removeItem('refresh_token');
localStorage.removeItem('user');
delete api.defaults.headers.common['Authorization'];
window.location.href = '/login';
return Promise.reject(error);
}

if (isRefreshing) {
  return new Promise(function (resolve, reject) {
    failedQueue.push({ resolve, reject });
  })
  .then((token) => {
    // Mark the retry so a second 401 (e.g. authz denial) can't kick off
    // another refresh and rotate the refresh token in a loop.
    originalRequest._retry = true;
    originalRequest.headers = originalRequest.headers || {};
    originalRequest.headers['Authorization'] = 'Bearer ' + token;
    return api(originalRequest);
  })
  .catch((err) => {
    return Promise.reject(err);
  });
}

originalRequest._retry = true;
isRefreshing = true;

let refreshToken: string | null = null;

try {
refreshToken = localStorage.getItem('refresh_token');
if (!refreshToken) {
throw new Error('No refresh token available');
}

const { data } = await axios.post(API_BASE + '/api/auth/refresh', {
refresh_token: refreshToken,
}, { timeout: REFRESH_TIMEOUT_MS });

const { access_token, refresh_token } = data;

setStoredAccessToken(access_token);
localStorage.setItem('refresh_token', refresh_token);

api.defaults.headers.common['Authorization'] = 'Bearer ' + access_token;
originalRequest.headers = originalRequest.headers || {};
originalRequest.headers['Authorization'] = 'Bearer ' + access_token;

processQueue(null, access_token);
return api(originalRequest);
} catch (err) {
// Multi-tab race: another tab rotated the refresh token while this
// attempt was in flight - retry once with the current storage value.
const currentRefreshToken = localStorage.getItem('refresh_token');
if (currentRefreshToken && currentRefreshToken !== refreshToken && !originalRequest._retryRefresh) {
originalRequest._retryRefresh = true;
try {
const { data } = await axios.post(API_BASE + '/api/auth/refresh', {
refresh_token: currentRefreshToken,
}, { timeout: REFRESH_TIMEOUT_MS });
const { access_token, refresh_token: rotatedToken } = data;
setStoredAccessToken(access_token);
localStorage.setItem('refresh_token', rotatedToken);
api.defaults.headers.common['Authorization'] = 'Bearer ' + access_token;
originalRequest.headers = originalRequest.headers || {};
originalRequest.headers['Authorization'] = 'Bearer ' + access_token;
processQueue(null, access_token);
return api(originalRequest);
} catch {
 // Retry also failed - fall through to the session checks below.
 }
 }

 // Another tab may have recovered the session while we were failing (it
 // rotated and stored a fresh access token). Adopt it instead of nuking a
 // valid session with a hard logout.
 const sentAuth = (originalRequest.headers?.['Authorization'] as string) || '';
 const latestAccess = localStorage.getItem('access_token');
 if (latestAccess && `Bearer ${latestAccess}` !== sentAuth) {
  originalRequest.headers = originalRequest.headers || {};
  originalRequest.headers['Authorization'] = `Bearer ${latestAccess}`;
  // Explicit: a second 401 on this retried request must not start another
  // refresh (safe today only because _retry happens to be set upstream).
  originalRequest._retry = true;
  processQueue(null, latestAccess);
  return api(originalRequest);
 }

 // Pure network failure (backend unreachable, timeout) says nothing about
 // token validity — reject retryably and stay logged in instead of wiping.
 if (!(err as any)?.response && localStorage.getItem('refresh_token')) {
 processQueue(err, null);
 return Promise.reject(err);
 }

 processQueue(err, null);
delete api.defaults.headers.common['Authorization'];
localStorage.removeItem('access_token');
localStorage.removeItem('refresh_token');
localStorage.removeItem('user');
window.location.href = '/login';
return Promise.reject(err);
} finally {
isRefreshing = false;
}
} else if (error.response?.status === 429) {
console.log('[API] 429 Too Many Requests - rate limited');
error.message = 'Too many requests. Please wait a moment and try again.';
}

return Promise.reject(error);
}
);

// ============== Auth Hooks ==============

export const useCurrentUser = () => {
return useQuery({
queryKey: ['currentUser'],
queryFn: async () => {
const { data } = await api.get<User>('/auth/me');
return data;
},
// Retry only retryable failures. Blind `retry: 2` refired /auth/me on
// 401/403 (racing the refresh interceptor) and on 429 (tripling the
// rate-limit burn) — those can never succeed by repeating.
retry: (failureCount, error: any) => {
const status = error?.response?.status;
if (status === 429) return failureCount < 3;
if (!error?.response) return failureCount < 2; // network blip
return (status >= 500 && failureCount < 2);
},
retryDelay: 1000,
});
};

export const useLoginWithCode = () => {
return useMutation({
mutationFn: async (code: string) => {
const { data } = await api.post<CodeVerificationResponse>('/auth/code', { code });
return data;
},
});
};

export const useLogoutAll = () => {
return useMutation({
mutationFn: async () => {
await api.post('/auth/logout-all');
},
});
};

export const useBotInfo = () => {
return useQuery({
queryKey: ['botInfo'],
queryFn: async () => {
const { data } = await api.get<BotInfo>('/auth/bot/info');
return data;
},
staleTime: Infinity, // Bot info doesn't change during session
});
};

// Pre-roll on hover/click: the backend fetches the first/last chunks into the
// disk cache, so pressing play is a disk read instead of a cold Telegram fetch.
// One request per file per session; a failure re-arms the next hover.
const warmedFileIds = new Set<number>();
export const warmFile = (fileId: number): void => {
if (warmedFileIds.has(fileId)) return;
warmedFileIds.add(fileId);
void api.post(`/stream/${fileId}/warm`).catch(() => {
warmedFileIds.delete(fileId);
});
};

export const useGenerateLoginCode = () => {
return useMutation({
mutationFn: async () => {
const { data } = await api.post<LoginCodeResponse>('/auth/generate-code');
return data;
},
});
};

export const useVerifyLoginCode = () => {
return useMutation({
mutationFn: async (code: string) => {
// Long-poll: the server holds the request up to 8s and returns the
// instant the code is claimed in Telegram — login completes ~300ms
// after tapping Start in the bot instead of within a 2s poll tick.
const { data } = await api.post<CodeVerificationResponse>('/auth/verify-code', { code, wait: 8 });
return data;
},
});
};

// ============== Files Hooks ==============

export const getFileDownloadToken = async (fileId: number): Promise<string> => {
    const { data } = await api.post<{ token: string }>(`/files/${fileId}/download-token`);
    return data.token;
};

// ============== Subtitles ==============

export interface SubtitleCandidate {
    provider: string;
    id: string;
    download_id?: number;
    name: string;
    language: string;
    language_name: string;
    score: number;
    format: string;
    matches: string[];
}

export interface SubtitleSearchResponse {
    file_id: number;
    language: string;
    warnings?: string[];
    providers: string[];
    guessed: {
        type: 'movie' | 'episode';
        title: string;
        season?: number | null;
        episode?: number | number[] | null;
        year?: number | null;
    };
    subtitles: SubtitleCandidate[];
}

export const searchInternetSubtitles = async (fileId: number, language = 'en'): Promise<SubtitleSearchResponse> => {
    const { data } = await api.get<SubtitleSearchResponse>('/subtitles/search', { params: { file_id: fileId, language } });
    return data;
};

export const fetchSubtitleContent = async (
    fileId: number,
    provider: string,
    subtitleId: string,
    downloadId?: number,
    language = 'en',
): Promise<{ provider: string; layer_id: string; format: string; text: string }> => {
    const { data } = await api.get<{ provider: string; layer_id: string; format: string; text: string }>(
        '/subtitles/content',
        { params: { file_id: fileId, provider, subtitle_id: subtitleId, download_id: downloadId, language } },
    );
    return data;
};export const useFiles = (folderId?: number | null, fileType?: string, search?: string, page = 1, enabled = true) => {
return useQuery({
queryKey: ['files', folderId, fileType, search, page],
enabled,
queryFn: async () => {
const params: Record<string, any> = {};
if (folderId != null) params.folder_id = folderId;
if (fileType) params.file_type = fileType;
if (search) params.search = search;
params.page = page;
params.per_page = 50; // Load 50 files per page
const { data } = await api.get<FileListResponse>('/files', { params });
return data;
},
staleTime: 30000, // Keep data fresh for 30s to avoid over-fetching
});
};

export const useFile = (fileId: number) => {
return useQuery({
queryKey: ['file', fileId],
queryFn: async () => {
const { data } = await api.get<TelegramFile>(`/files/${fileId}`);
return data;
},
enabled: !!fileId,
staleTime: 30000,
refetchOnWindowFocus: false,
});
};

export const useUpdateFile = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ id, folder_id, ...data }: { id: number; file_name?: string; folder_id?: number | null }) => {
// Backend treats null as "not provided"; 0 means root folder.
const payload = { ...data, ...(folder_id !== undefined ? { folder_id: folder_id ?? 0 } : {}) };
const { data: result } = await api.patch<TelegramFile>(`/files/${id}`, payload);
return result;
},
onSuccess: () => {
// Invalidate both files and folders to ensure UI updates for moves
queryClient.invalidateQueries({ queryKey: ['files'] });
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
},
});
};

export const useDeleteFile = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (id: number) => {
await api.delete(`/files/${id}`);
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['files'] });
},
});
};

export const useDeleteFiles = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (ids: number[]) => {
await api.post('/files/batch-delete', ids);
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['files'] });
queryClient.invalidateQueries({ queryKey: ['folders'] }); // Files might be inside folders affecting counts
queryClient.invalidateQueries({ queryKey: ['storage'] });
},
});
};

export const useMoveFiles = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ ids, folderId }: { ids: number[]; folderId: number | null }) => {
await api.post('/files/batch-move', { ids, folder_id: folderId });
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['files'] });
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
},
});
};

export const useRecentFiles = (limit = 20, enabled = true) => {
return useQuery<FileListResponse>({
queryKey: ['files', 'recent', limit],
queryFn: async () => {
const { data } = await api.get<FileListResponse>('/files/recent', { params: { limit } });
return data;
},
enabled,
});
};

export const useContinueWatching = (limit = 20, enabled = true) => {
return useQuery<FileListResponse>({
queryKey: ['files', 'continue-watching', limit],
queryFn: async () => {
const { data } = await api.get<FileListResponse>('/files/continue-watching', { params: { limit } });
return data;
},
enabled,
});
};

export const useStorageStats = () => {
return useQuery<StorageStats>({
queryKey: ['storage'],
queryFn: async () => {
const { data } = await api.get<StorageStats>('/files/storage');
return data;
},
staleTime: 60000,
});
};

// ============== System stats ==============
// Shape of GET /api/stats (also served at /stats). Metrics are readable by
// any signed-in user; `logs` and `cache.per_video` come back empty unless the
// caller is an admin or sent the debug token (`privileged` says which).

export interface StatsHistoryPoint {
cpu: number;
ram: number;
rx: number;
tx: number;
}

export interface StatsBot {
index: number;
connected: boolean;
active: number;
success_rate: number;
successes: number;
failures: number;
cooldown_s: number;
dc_warm: number[];
last_error: string | null;
}

export interface StatsCacheVideo {
message_id: number;
chat_id: number;
chunks: number;
size_mb: number;
max_mb: number;
hits: number;
misses: number;
evictions: number;
forward_mb: number;
forward_max_mb: number;
}

export interface StatsCache {
chunks: number;
size_mb: number;
max_mb: number;
hits: number;
misses: number;
evictions: number;
caches: number;
per_video_max_mb: number;
per_video: StatsCacheVideo[];
forward: {
total_prebuffer_mb: number;
total_max_mb: number;
stream_count: number;
} | null;
}

export interface SystemStats {
name: string;
cpu: number;
ram: { total_gb: number; used_gb: number; percent: number };
net: { rx_mbps: number; tx_mbps: number };
cache: StatsCache;
disk: {
used_mb: number;
max_mb: number;
free_gb: number;
total_gb: number;
available_gb: number;
};
uptime_seconds: number;
system_uptime_seconds: number | null;
history: StatsHistoryPoint[];
logs: string[];
bots: StatsBot[];
privileged: boolean;
}

// A 403 (not an admin) will not fix itself by polling; a network blip or
// 5xx will, so keep the gauge live through those and stop only on 403/503.
const permanentStatsError = (error: unknown): boolean => {
const status = (error as { response?: { status?: number } } | null)?.response?.status;
return status === 403 || status === 503;
};

export const useStats = (enabled: boolean, paused: boolean) => {
return useQuery<SystemStats>({
// Admin JWT is the only lock (sent by the api interceptor): signing in
// as an administrator opens the booth directly, no second password.
queryKey: ['stats'],
queryFn: async () => {
const { data } = await api.get<SystemStats>('/stats');
return data;
},
enabled,
// The Stats room is a live gauge: poll while it is open, stop when paused
// or when permanently rejected (403 not-an-admin), so a locked room
// cannot hammer the endpoint.
refetchInterval: (query) => {
if (paused || permanentStatsError(query.state.error)) return false;
return 2000;
},
refetchOnWindowFocus: false,
staleTime: 0,
retry: (failureCount, error) => {
if (permanentStatsError(error)) return false;
return failureCount < 2;
},
});
};

/** 90% of the runtime counts as finished; two hours is the no-runtime fallback. */
const WATCH_COMPLETE_RATIO = 0.9;
const WATCH_COMPLETE_SECONDS = 2 * 60 * 60;

// ============== Watch-progress offline queue ==============
//
// A power cut or a dropped connection used to lose whatever hadn't reached
// the server yet — the last periodic post may have failed, and nothing
// retried it. Every save is now written to localStorage BEFORE the network
// call (write-ahead, newest per file wins) and removed only after the
// server accepts it. On failure the entry survives reload/power loss and is
// flushed on the next launch, `online` event, or tab-visible. Each entry
// carries the client_ts it was generated with so the server can reject the
// flush if a NEWER save (e.g. from another device/tab) already landed.
export interface PendingProgress {
position: number;
duration?: number;
clientTs: number;
}

const PENDING_PROGRESS_KEY = 'aruvi-pending-progress-v1';
type PendingProgressMap = Record<string, PendingProgress>;

const readPendingProgress = (): PendingProgressMap => {
try {
const raw = localStorage.getItem(PENDING_PROGRESS_KEY);
if (!raw) return {};
const parsed = JSON.parse(raw) as unknown;
return parsed && typeof parsed === 'object' ? (parsed as PendingProgressMap) : {};
} catch {
return {};
}
};

const writePendingProgress = (map: PendingProgressMap): void => {
try {
if (Object.keys(map).length === 0) localStorage.removeItem(PENDING_PROGRESS_KEY);
else localStorage.setItem(PENDING_PROGRESS_KEY, JSON.stringify(map));
} catch {
// Storage blocked/full — the network save still proceeds; only the
// offline-recovery guarantee is lost.
}
};

export const queuePendingProgress = (fileId: number, position: number, duration?: number): PendingProgress => {
const entry: PendingProgress = {
position,
...(duration ? { duration } : {}),
clientTs: Date.now(),
};
const map = readPendingProgress();
map[String(fileId)] = entry;
writePendingProgress(map);
return entry;
};

export const clearPendingProgress = (fileId: number, clientTs?: number): void => {
const map = readPendingProgress();
const existing = map[String(fileId)];
if (!existing) return;
// A newer save replaced this entry while the older one was in flight —
// clearing now would drop the unsent newer position.
if (clientTs !== undefined && existing.clientTs !== clientTs) return;
delete map[String(fileId)];
writePendingProgress(map);
};

let flushingPendingProgress = false;
export const flushPendingProgress = async (): Promise<void> => {
if (flushingPendingProgress || typeof window === 'undefined') return;
if (!localStorage.getItem('access_token')) return; // logged out: flushing would bounce to /login via the 401 interceptor
flushingPendingProgress = true;
try {
const entries = Object.entries(readPendingProgress())
.filter(([, e]) => typeof e?.position === 'number' && typeof e?.clientTs === 'number')
.sort((a, b) => a[1].clientTs - b[1].clientTs);
for (const [fileIdStr, entry] of entries) {
const fileId = Number(fileIdStr);
if (!Number.isFinite(fileId)) {
clearPendingProgress(NaN, entry.clientTs);
continue;
}
try {
await api.post(`/files/${fileId}/progress`, {
position: entry.position,
duration: entry.duration,
client_ts: entry.clientTs,
}, { timeout: 15000 });
clearPendingProgress(fileId, entry.clientTs);
} catch (err: any) {
if (err?.response?.status === 404) {
// File deleted while offline — the queued entry can never land.
clearPendingProgress(fileId, entry.clientTs);
continue;
}
// Still offline (or auth refresh in flight): keep the queue intact
// and wait for the next online/visible/launch flush.
break;
}
}
} finally {
flushingPendingProgress = false;
}
};

if (typeof window !== 'undefined') {
window.addEventListener('online', () => { void flushPendingProgress(); });
document.addEventListener('visibilitychange', () => {
if (document.visibilityState === 'visible') void flushPendingProgress();
});
// Next-launch flush: a queued entry that survived a power cut reloads
// with the page.
window.setTimeout(() => { void flushPendingProgress(); }, 3000);
}

export const useUpdateProgress = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ fileId, position, duration }: { fileId: number; position: number; duration?: number }) => {
// Write-ahead: persist locally first so a disconnect/power cut during
// the request (or a failed request) keeps the position queued for the
// next flush instead of dropping it (mutations do not retry by
// default, and the player discards the returned promise).
const pending = queuePendingProgress(fileId, position, duration);
await api.post(`/files/${fileId}/progress`, { position, duration, client_ts: pending.clientTs }, { timeout: 15000 });
clearPendingProgress(fileId, pending.clientTs);
},
// Brief blips (wifi roam, server restart) recover in place; longer
// outages fall back to the persisted queue above.
retry: 2,
retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 5000),
onSuccess: (_data, { fileId, position, duration }) => {
// Update caches in place instead of invalidating: progress is posted every
// ~10s during playback, so a refetch of every continue-watching card on
// each beat would hammer the backend. Mutate the cached resume point and
// reorder the continue-watching list (backend sorts by updated_at DESC) so
// percentages move live while the user watches. A finished movie
// (past 90% of its runtime → backend flips completed=True) is removed from
// continue-watching exactly as the query filter would.
queryClient.setQueryData<TelegramFile>(['file', fileId], (old) => {
if (!old) return old;
return { ...old, last_pos: position, ...(duration ? { duration } : {}) };
});
const finished = duration && duration > 0
? position >= duration * WATCH_COMPLETE_RATIO
: position >= WATCH_COMPLETE_SECONDS;
const updated = { last_pos: position, ...(duration ? { duration } : {}) } as const;
queryClient.setQueriesData<FileListResponse>({ queryKey: ['files', 'continue-watching'] }, (old) => {
if (!old) return old;
const { files: original } = old;
if (!original?.length) return old;
if (finished) {
const files = original.filter((f) => f.id !== fileId);
return files.length === original.length ? old : { ...old, files };
}
const others = original.filter((f) => f.id !== fileId);
const existing = original.find((f) => f.id === fileId);
if (!existing) return old; // file isn't in continue-watching — nothing to reorder
return { ...old, files: [{ ...existing, ...updated }, ...others] };
});
// The main file grid and the "recently added" list also render progress
// bars from last_pos — patch those entries in place too (order unchanged).
queryClient.setQueriesData<FileListResponse>({ queryKey: ['files'] }, (old) => {
if (!old?.files?.length) return old;
if (!old.files.some((f) => f.id === fileId)) return old;
return { ...old, files: old.files.map((f) => (f.id === fileId ? { ...f, ...updated } : f)) };
});
},
});
};

// ============== Folders Hooks ==============

export const useMoveFolders = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ ids, folderId }: { ids: number[]; folderId: number | null }) => {
await api.post('/folders/batch-move', { ids, folder_id: folderId });
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
},
});
};

export const useFolders = (parentId?: number | null, enabled = true) => {
return useQuery({
queryKey: ['folders', parentId],
queryFn: async () => {
const params: Record<string, any> = {};
if (parentId != null) params.parent_id = parentId;
const { data } = await api.get<Folder[]>('/folders', { params });
return data;
},
staleTime: 60000, // Folders change less often
enabled,
});
};

export const useFolderTree = () => {
return useQuery({
queryKey: ['folderTree'],
queryFn: async () => {
const { data } = await api.get<Folder[]>('/folders/tree');
return data;
},
staleTime: 60000,
});
};

export const useCreateFolder = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (data: { name: string; parent_id?: number | null }) => {
const { data: result } = await api.post<Folder>('/folders', data);
return result;
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
},
});
};

export const useUpdateFolder = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ id, ...data }: { id: number; name?: string; parent_id?: number | null }) => {
const { data: result } = await api.patch<Folder>(`/folders/${id}`, data);
return result;
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
},
});
};

export const useDeleteFolder = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async ({ id, moveFilesTo }: { id: number; moveFilesTo?: number | null }) => {
const params = moveFilesTo !== undefined ? { move_files_to: moveFilesTo } : {};
await api.delete(`/folders/${id}`, { params });
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
queryClient.invalidateQueries({ queryKey: ['files'] });
},
});
};

export const useDeleteFolders = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (ids: number[]) => {
await api.post('/folders/batch-delete', ids);
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['folders'] });
queryClient.invalidateQueries({ queryKey: ['folderTree'] });
queryClient.invalidateQueries({ queryKey: ['files'] });
queryClient.invalidateQueries({ queryKey: ['storage'] });
},
});
};


// ============== Grab / Movie Search ==============

export interface GrabSearchResult {
label: string;
row: number;
col: number;
msg_id: number;
file_name: string;
file_size: number;
group_username?: string;
chat_id?: number;
}

export interface GrabSearchResponse {
results: GrabSearchResult[];
group_chat_id?: number;
}

export interface GrabSelectResponse {
name: string;
size: number;
stream_url: string;
id: number;
file_id: string;
file_unique_id: string;
}

export const useGrabSearch = () => {
return useMutation({
mutationFn: async (query: string) => {
const { data } = await api.post<GrabSearchResponse>('/grab/search', { query });
return data;
},
});
};

export const useGrabSelect = () => {
return useMutation({
mutationFn: async (params: { query: string; row: number; col: number; msg_id?: number; chat_id?: number; group_username?: string; file_name?: string }) => {
const { data } = await api.post<GrabSelectResponse>('/grab/select', params);
return data;
},
});
};

// ============== Admin Hooks ==============

export const useAdminStats = () => {
return useQuery({
queryKey: ['admin', 'stats'],
queryFn: async () => {
const { data } = await api.get<AdminStats>('/admin/stats');
return data;
},
staleTime: 30000,
});
};

export const useAdminUsers = () => {
return useQuery({
queryKey: ['admin', 'users'],
queryFn: async () => {
const { data } = await api.get<AdminUser[]>('/admin/users');
return data;
},
staleTime: 15000,
});
};

export const useToggleAdmin = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (userId: number) => {
const { data } = await api.post(`/admin/users/${userId}/toggle-admin`);
return data;
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
},
});
};

export const useDeleteUser = () => {
const queryClient = useQueryClient();
return useMutation({
mutationFn: async (userId: number) => {
await api.delete(`/admin/users/${userId}`);
},
onSuccess: () => {
queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
},
});
};

// ============== Utilities ==============

export const formatFileSize = (bytes: number | string): string => {
const value = typeof bytes === 'string' ? Number(bytes) : bytes;
if (!Number.isFinite(value) || value < 0) return '—';
const units = ['B', 'KB', 'MB', 'GB', 'TB'];
let size = value;
let unitIndex = 0;
while (size >= 1024 && unitIndex < units.length - 1) {
size /= 1024;
unitIndex++;
}
return `${size.toFixed(1)} ${units[unitIndex]}`;
};

export const formatDuration = (seconds: number | null): string => {
// Nullish (cleared/unset) is "no value"; NaN/non-finite is corrupt data;
// negatives are invalid; but zero is a real position (0:00), not absence —
// the old falsy check rendered it as '' and the minimized bar showed a bare
// separator.
if (seconds === null || typeof seconds === 'undefined') return '';
if (typeof seconds !== 'number' || Number.isNaN(seconds)) return '—';
if (!Number.isFinite(seconds)) return '—';
if (seconds < 0) return '';
if (seconds === 0) return '0:00';
const hours = Math.floor(seconds / 3600);
const minutes = Math.floor((seconds % 3600) / 60);
const secs = Math.floor(seconds % 60);
if (hours > 0) {
return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
return `${minutes}:${secs.toString().padStart(2, '0')}`;
};

export const getFileIcon = (fileType: string): string => {
switch (fileType) {
case 'video': return '🎬';
case 'audio': return '🎵';
case 'image': return '🖼️';
case 'document': return '📄';
default: return '📎';
}
};
