/**
 * GrabSearch — search auto-filter groups and grab movies to play.
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { Search, Film, Download, ExternalLink, Copy, Check, Loader2, X, Zap, Play } from 'lucide-react';
import { useGrabSearch, useGrabSelect, buildVlcIntentUrl, isMobileBrowser, formatFileSize, GrabSearchResult, GrabSelectResponse } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';

import { useAppStore } from '../lib/store';
import { useFocusReturn } from '../lib/useFocusReturn';

const MIME_BY_EXT: Record<string, string> = {
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp4: 'video/mp4',
};

// Module scope: needed by both GrabSearch and the GrabbedModal child.
// Mobile browsers get the intent:// form (vlc://https:// is mangled by
// current VLC Android — see lib/api.ts openInVlc).
const getVlcUrl = (url: string) => {
  return isMobileBrowser() ? buildVlcIntentUrl(url) : 'vlc://' + url;
};

export default function GrabSearch() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GrabSearchResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [grabbed, setGrabbed] = useState<GrabSelectResponse | null>(null);
  const [grabbingIds, setGrabbingIds] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const addToast = useAppStore((s) => s.addToast);
const setPreviewFile = useAppStore((s) => s.setPreviewFile);
  const queryClient = useQueryClient();

  // Bumped on every search/clear so stale in-flight responses are dropped.
  const searchSeqRef = useRef(0);
  // Pairs the displayed results with the query + chat that produced them.
  const lastSearchRef = useRef<{ query: string; chatId?: number } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  // Synchronous in-flight guard. `grabbingIds` state lags a render behind,
  // so a rapid double-click slipped past the `.has()` check and fired the
  // select mutation twice — the ref is checked/updated in the same tick.
  const grabbingRef = useRef<Set<string>>(new Set());

  const searchMutation = useGrabSearch();
  const selectMutation = useGrabSelect();

  // Reset copied state whenever the modal opens/closes (Escape close lives
  // in GrabbedModal, which also returns focus to the opener on unmount).
  useEffect(() => {
    setCopied(false);
  }, [grabbed]);

  // Clear the copy-check timer on unmount.
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const errorMessage = (err: any, fallback: string) => {
    const detail = err?.response?.data?.detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d.msg).join(', ');
    return detail || fallback;
  };

  const handleSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    if (q.length < 2) {
      addToast('Type at least 2 characters', 'info');
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearched(true);
    setResults([]);
    setGrabbed(null);
    try {
      const data = await searchMutation.mutateAsync(q);
      if (seq !== searchSeqRef.current) return;
      setResults(data.results);
      lastSearchRef.current = { query: q, chatId: data.group_chat_id };
      if (data.results.length === 0) {
        addToast('No results found', 'info');
      }
    } catch (err: any) {
      if (seq !== searchSeqRef.current) return;
      setSearched(false);
      addToast(errorMessage(err, 'Search failed'), 'error');
    }
  }, [query, searchMutation, addToast]);

  const handleSelect = useCallback(async (item: GrabSearchResult) => {
    const itemId = `${item.group_username || ''}-${item.msg_id}-${item.row}-${item.col}`;
    if (grabbingRef.current.has(itemId)) return;
    grabbingRef.current.add(itemId);
    const last = lastSearchRef.current;
    if (!last) { grabbingRef.current.delete(itemId); return; }
    setGrabbingIds((prev) => new Set(prev).add(itemId));
    try {
      const result = await selectMutation.mutateAsync({
        query: last.query,
        row: item.row,
        col: item.col,
        msg_id: item.msg_id,
        chat_id: item.chat_id ?? last.chatId,
        group_username: item.group_username,
        file_name: item.file_name,
      });
      setGrabbed(result);
      // Refresh file list so the new file shows up. Folder counts are a
      // separate ['folders'] query (60s staleTime) — without invalidating it
      // the grabbed film's folder kept showing the old file_count.
      queryClient.invalidateQueries({ queryKey: ['files'] });
      queryClient.invalidateQueries({ queryKey: ['folders'] });
            queryClient.invalidateQueries({ queryKey: ['storage'] });
      addToast('Movie grabbed!', 'success');
    } catch (err: any) {
      addToast(errorMessage(err, 'Failed to grab'), 'error');
    } finally {
      grabbingRef.current.delete(itemId);
      setGrabbingIds((prev) => {
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    }
  }, [selectMutation, queryClient, addToast]);

  const handleCopyUrl = useCallback(async () => {
    if (!grabbed) return;
    try {
      await navigator.clipboard.writeText(grabbed.stream_url);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
      addToast('URL copied!', 'success');
    } catch {
      addToast('Failed to copy', 'error');
    }
  }, [grabbed, addToast]);

  const handleWatchNow = useCallback(() => {
    if (!grabbed) return;
    const streamUrl = grabbed.stream_url;
    const ext = grabbed.name.split('.').pop()?.toLowerCase() ?? '';
    setPreviewFile({
      id: grabbed.id,
      user_id: 0,
      folder_id: null,
      file_id: grabbed.file_id,
      file_unique_id: grabbed.file_unique_id,
      file_name: grabbed.name,
      file_size: grabbed.size,
      mime_type: MIME_BY_EXT[ext] ?? 'video/mp4',
      file_type: 'video',
      duration: null,
      width: null,
      height: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      stream_url: streamUrl,
      thumbnail_url: null,
    });
    setGrabbed(null);
  }, [grabbed, setPreviewFile]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !searchMutation.isPending) handleSearch();
  };

  const isGrabbing = (item: GrabSearchResult) => {
    return grabbingIds.has(`${item.group_username || ''}-${item.msg_id}-${item.row}-${item.col}`);
  };

  // Highlight the matched query inside result titles (projectduck-style smart search).
  // Regex with 'i' flag matches against the original text, so the slice offsets are
  // always correct even for case mappings that change length (e.g. İ → i̇).
  const highlightMatch = (text: string, q: string) => {
    const needle = q.trim();
    if (!needle) return text;
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const m = re.exec(text);
    if (!m) return text;
    return (
      <>
        {text.slice(0, m.index)}
        <span className="text-primary-300">{m[0]}</span>
        {text.slice(m.index + m[0].length)}
      </>
    );
  };

  const handleClear = () => {
    searchSeqRef.current++;
    lastSearchRef.current = null;
    setQuery('');
    setResults([]);
    setSearched(false);
  };

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      <div className="anim-rise-sm">
        <p className="eyebrow">The booth</p>
        <h1 className="display mt-1 text-[clamp(1.85rem,3.4vw,2.7rem)] leading-none text-white">
          Grab a film
        </h1>
        <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-dark-400">
          Search the connected Telegram groups and add a match to the library.
        </p>
      </div>

      {/* Search */}
      <div className="relative mt-7 max-w-3xl">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-dark-500" />
        <input
          type="text"
          placeholder="A title, a year, a director…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
          className="input-search h-12 pr-32 text-[16px]"
        />
        {query && (
          <button
            onClick={handleClear}
            className="absolute right-[92px] top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded text-dark-500 transition-colors hover:text-white sm:h-auto sm:w-auto sm:p-1"
            title="Clear search"
            aria-label="Clear search"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          onClick={handleSearch}
          disabled={!query.trim() || searchMutation.isPending}
          className="btn-primary absolute right-1 top-1/2 h-11 -translate-y-1/2 px-4 text-[13.5px] sm:right-1.5 sm:h-9"
        >
          {searchMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            'Search'
          )}
        </button>
      </div>

      {/* Loading */}
      {searchMutation.isPending && (
        <div className="mt-8 max-w-3xl border-t border-white/[0.06]">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-4 border-b border-white/[0.06] px-1 py-3">
              <div className="skeleton h-3 w-5" />
              <div className="skeleton h-9 w-9" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="skeleton h-3.5 w-2/3" />
                <div className="skeleton h-2.5 w-1/4" />
              </div>
              <div className="skeleton h-8 w-20" />
            </div>
          ))}
        </div>
      )}

      {/* Initial hint */}
      {!searchMutation.isPending && !searched && results.length === 0 && (
        <div className="mt-10 max-w-3xl">
          <div className="flex items-start gap-4 rounded-md border border-white/[0.08] px-5 py-6">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-white/10 bg-dark-900">
              <Film className="h-4.5 w-4.5 text-dark-500" />
            </span>
            <div>
              <h3 className="display text-[21px] text-white">Find something to watch</h3>
              <p className="mt-1 max-w-md text-[13.5px] leading-relaxed text-dark-400">
                Results come from the Telegram groups this bot can read. Grab a match and it
                lands in the library, ready to stream.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Empty state */}
      {!searchMutation.isPending && searched && results.length === 0 && (
        <div className="mt-10 max-w-3xl">
          <div className="flex items-start gap-4 rounded-md border border-white/[0.08] px-5 py-6">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-white/10 bg-dark-900">
              <Search className="h-4 w-4 text-dark-500" />
            </span>
            <div>
              <h3 className="display text-[21px] text-white">No results for “{query.trim()}”</h3>
              <p className="mt-1 text-[13.5px] text-dark-400">
                Try a shorter title, or check the spelling.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Results */}
      {results.length > 0 && (
        <div className="mt-8 max-w-3xl">
          <div className="mb-2 flex items-center justify-between gap-4">
            <span className="font-mono text-[11px] text-dark-500 tnum">
              {results.length} result{results.length === 1 ? '' : 's'}
            </span>
            <span className="font-mono text-[11.5px] text-dark-600">Click a row to grab it</span>
          </div>

          <div className="border-t border-white/[0.08]">
            {results.map((item, index) => {
              const grabbing = isGrabbing(item);
              return (
                <div
                  key={`${item.group_username || ''}-${item.msg_id}-${item.row}-${item.col}`}
                  className={`group flex cursor-pointer items-center gap-4 border-b border-white/[0.07] px-1 py-3 transition-colors hover:bg-white/[0.025] ${
                    grabbing ? 'pointer-events-none opacity-60' : ''
                  }`}
                  onClick={() => !grabbing && handleSelect(item)}
                >
                  <span className="w-5 shrink-0 font-mono text-[11px] text-dark-600 tnum">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[4px] border border-white/10 bg-dark-850">
                    {grabbing ? (
                      <Loader2 className="h-4 w-4 animate-spin text-primary-400" />
                    ) : (
                      <Film className="h-4 w-4 text-dark-500 transition-colors group-hover:text-primary-400" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-[17px] leading-tight text-dark-200 transition-colors group-hover:text-white">
                      {highlightMatch(item.file_name, query)}
                    </p>
                    <p className="mt-0.5 flex items-center gap-2 truncate font-mono text-[11.5px] text-dark-500 tnum">
                      {item.label && <span className="truncate">{item.label}</span>}
                      {item.label && <span className="shrink-0 text-dark-700">·</span>}
                      <span className="shrink-0">
                        {item.file_size > 0 ? formatFileSize(item.file_size) : 'Unknown size'}
                      </span>
                    </p>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); if (!grabbing) handleSelect(item); }}
                    disabled={grabbing}
                    className="btn-primary h-8 shrink-0 px-3 text-[13px]"
                  >
                    {grabbing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    Grab
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Watch Now Modal (own component so useFocusReturn restores focus to
          the Grab button on close — like every other modal in the app) */}
      {grabbed && (
        <GrabbedModal
          result={grabbed}
          copied={copied}
          onClose={() => setGrabbed(null)}
          onCopyUrl={handleCopyUrl}
          onWatchNow={handleWatchNow}
        />
      )}
    </div>
  );
}

function GrabbedModal({ result: grabbed, copied, onClose, onCopyUrl, onWatchNow }: Readonly<{
  result: GrabSelectResponse;
  copied: boolean;
  onClose: () => void;
  onCopyUrl: () => void;
  onWatchNow: () => void;
}>) {
  // Return focus to the opener (Grab button) on close. Safe when the result
  // list re-rendered underneath — focus() on a detached node just no-ops.
  useFocusReturn();
  // Close on Escape. Document-level (not window): keydown bubbles
  // target → … → document → window, so stopping propagation here keeps
  // FileBrowser's window-level handler from ALSO firing and clearing the
  // file selection behind the modal. stopPropagation alone is not enough —
  // same-node listeners still run — so stopImmediatePropagation too.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        const stopImmediate = (e as unknown as { stopImmediatePropagation?: () => void }).stopImmediatePropagation;
        if (typeof stopImmediate === 'function') stopImmediate.call(e);
        onClose();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);
  return (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 animate-fade-in"
          onClick={onClose}
        >
          <div
            className="glass-panel w-full max-w-lg overflow-hidden animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
              <div>
                <p className="eyebrow">In the library</p>
                <h3 className="display mt-1 flex items-center gap-2 text-[25px] text-white">
                  <Zap className="h-4.5 w-4.5 text-emerald-400" />
                  Ready to watch
                </h3>
              </div>
              <button
                onClick={onClose}
                className="btn-icon"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="px-6 pb-6">
              <p className="truncate font-display text-[18px] text-white">{grabbed.name}</p>
              <p className="mt-1 font-mono text-[11px] text-dark-500 tnum">
                {grabbed.size > 0 ? formatFileSize(grabbed.size) : 'Unknown size'}
              </p>

              <div className="mt-4 rounded-md border border-white/10 bg-dark-900 p-3">
                <p className="mb-1.5 font-mono text-[11.5px] uppercase tracking-[0.12em] text-dark-500">
                  Stream URL
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate font-mono text-[11.5px] text-primary-300">
                    {grabbed.stream_url}
                  </code>
                  <button
                    onClick={onCopyUrl}
                    className="btn-icon"
                    title="Copy URL"
                    aria-label="Copy stream URL"
                  >
                    {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex gap-2 border-t border-white/10 px-6 py-4">
              <button
                onClick={onWatchNow}
                className="btn-primary h-10 flex-1 text-[14px]"
              >
                <Play className="h-3.5 w-3.5" fill="currentColor" />
                Watch now
              </button>
              <a
                href={getVlcUrl(grabbed.stream_url)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary h-10 flex-1 text-[14px]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Watch in VLC
              </a>
            </div>
          </div>
        </div>
  );
}