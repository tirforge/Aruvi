import { Routes, Route, Navigate, useSearchParams, useNavigate } from 'react-router-dom';
import { useEffect, useState, useRef, useCallback, lazy, Suspense } from 'react';
import { ArrowUpRight, ShieldAlert } from 'lucide-react';
import { useCurrentUser, useLoginWithCode, useBotInfo, useGenerateLoginCode, useVerifyLoginCode, useAccessToken, API_BASE } from './lib/api';
import { getStoredLoginCode, storeLoginCode, clearStoredLoginCode, parseExpiry } from './lib/loginCode';
import FileBrowser from './components/FileBrowser';
import GlobalContextMenu from './components/GlobalContextMenu';
import PublicWatch from './components/PublicWatch';

// The player is ~66KB of source plus its engine glue and renders nothing
// until a film is opened, so keep it (and its parse cost) out of the
// initial bundle; it is fetched on first play instead.
const MediaPlayer = lazy(() => import('./components/MediaPlayer'));
import { useAppStore } from './lib/store';
import { popcornConfetti } from './lib/easterEgg';
import logo from './assets/logo.png';

function AuthCallback() {
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    const ticket = searchParams.get('ticket');
    const [status, setStatus] = useState('Processing your login link…');
    const [pending, setPending] = useState<{ access_token: string; refresh_token: string; username?: string; first_name?: string } | null>(null);

    useEffect(() => {
        if (!ticket) {
            setStatus('No login ticket in this link. Open the web link from the Aruvi bot again (/web).');
            return;
        }
        let cancelled = false;
        (async () => {
            try {
                // Single-use ticket exchange. The ticket itself is never
                // stored; only the minted pair is, and only after the
                // user confirms the account identity below (login-CSRF
                // links would otherwise silently sign the browser into
                // the attacker's account).
                const res = await fetch(`${API_BASE}/api/auth/exchange-ticket`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ticket }),
                });
                if (!res.ok) throw new Error('exchange failed');
                const data = await res.json();
                const meRes = await fetch(`${API_BASE}/api/auth/me`, {
                    headers: { Authorization: `Bearer ${data.access_token}` },
                });
                const me = meRes.ok ? await meRes.json() : null;
                if (cancelled) return;
                setPending({
                    access_token: data.access_token,
                    refresh_token: data.refresh_token,
                    username: me?.username,
                    first_name: me?.first_name,
                });
                setStatus('');
            } catch (e) {
                if (!cancelled) {
                    setStatus('This login link is invalid, expired, or already used. Send /web to the Aruvi bot for a new one.');
                }
            }
        })();
        return () => { cancelled = true; };
    }, [ticket]);

    const finish = () => {
        if (!pending) return;
        localStorage.setItem('access_token', pending.access_token);
        localStorage.setItem('refresh_token', pending.refresh_token);
        navigate('/', { replace: true });
    };

    const identity = pending?.username
        ? `@${pending.username}`
        : pending?.first_name || 'this account';

    return (
        <div className="grid min-h-dvh place-items-center bg-dark-950 p-4 lg:min-h-screen">
            <div className="anim-rise w-full max-w-md text-center">
                {pending ? (
                    <div className="glass-card p-7 text-left">
                        <p className="display text-[22px] text-white">Sign in to Aruvi</p>
                        <p className="mt-3 text-[14px] leading-relaxed text-dark-300">
                            This link signs you in as <span className="text-white">{identity}</span>.
                            Continue only if that is you.
                        </p>
                        <div className="mt-6 flex gap-3">
                            <button onClick={finish} className="btn-primary flex-1">
                                Continue
                            </button>
                            <button
                                onClick={() => navigate('/login', { replace: true })}
                                className="btn-secondary flex-1"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                ) : (
                    <>
                        <span className="mx-auto mb-5 block h-9 w-9 animate-spin rounded-full border border-primary-500/25 border-t-primary-500" />
                        <p className="display text-[26px] text-white">Signing you in</p>
                        <p className="mt-2 font-mono text-[11.5px] leading-relaxed text-dark-500">{status}</p>
                    </>
                )}
            </div>
        </div>
    );
}


// Add Key icon to imports if not already imported (it's not, need to check imports)
// Wait, I can't easily add imports here without multiple replace.
// I'll stick to simple UI for now or check imports first.
// App.tsx imports: Routes, Route, Navigate, useSearchParams, useNavigate (react-router-dom); useEffect, useState (react); useCurrentUser (./lib/api); FileBrowser
// It does NOT import lucide-react icons. I'll use text or existing SVG.

function LoginPage() {
    const { mutate: loginByCode, isPending: isVerifying } = useLoginWithCode();
    const { mutate: generateCode, isPending: isGenerating } = useGenerateLoginCode();
    const { mutate: verifyCode } = useVerifyLoginCode();
    
    const [code, setCode] = useState('');
    const [isPolling, setIsPolling] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [codeExpired, setCodeExpired] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [expiresAt, setExpiresAt] = useState(0);
    const generationRef = useRef(false);
    const resendNoticeRef = useRef(false);
    // Snapshot of the code the server-side poll loop verifies. The textbox
    // shares the `code` state, so polling `code` directly meant every
    // keystroke cancelled the long-poll and fired /auth/verify-code with a
    // half-typed code (invalid-code spam eating into 429 limits).
    const pollCodeRef = useRef('');

    // Restore saved code (survives reload) or generate exactly once per page load
    const requestNewCode = useCallback(() => {
        if (resendNoticeRef.current) {
            setNotice('New code generated — tap Open Telegram Bot again and send the new code.');
        }
        resendNoticeRef.current = false;
        setCodeExpired(false);
        setError(null);
        generationRef.current = true;
        generateCode(undefined, {
            onSuccess: (data) => {
                setCode(data.code);
                pollCodeRef.current = data.code;
                setExpiresAt(parseExpiry(data.expires_at));
                storeLoginCode(data.code, data.expires_at);
                setIsPolling(true);
            },
            onError: (err: any) => {
                setError(err.response?.data?.detail || "Failed to generate code");
            }
        });
    }, [generateCode]);

    useEffect(() => {
        const saved = getStoredLoginCode();
        if (saved) {
            setCode(saved.code);
            pollCodeRef.current = saved.code;
            setExpiresAt(parseExpiry(saved.expires_at));
            setIsPolling(true);
            return;
        }
        if (generationRef.current) return;
        requestNewCode();
    }, [requestNewCode]);

    // Polling logic — each verify request long-polls server-side for ~8s and
    // returns the instant the code is claimed, so this is a self-scheduling
    // sequential loop (never two overlapping requests), not a fixed interval.
    useEffect(() => {
        let cancelled = false;
        let timer: any;
        // Poll the generated-code snapshot, NOT the textbox state — typing
        // must never disturb the long-poll loop (see pollCodeRef).
        const pollCode = pollCodeRef.current;
        if (isPolling && pollCode) {
            const poll = () => {
                if (cancelled) return;
                if (expiresAt > 0 && Date.now() >= expiresAt) {
                    setCodeExpired(true);
                    setIsPolling(false);
                    return;
                }
                verifyCode(pollCode, {
                    onSuccess: (data) => {
                        if (cancelled) return;
                        // 202 "pending" responses carry no access_token — go again
                        if (!('access_token' in data) || !data.access_token) {
                            timer = setTimeout(poll, 1000);
                            return;
                        }
                        localStorage.setItem('access_token', data.access_token);
                        localStorage.setItem('refresh_token', data.refresh_token);
                        clearStoredLoginCode();
                        setIsPolling(false);
                        window.location.href = '/home';
                    },
                    onError: (err: any) => {
                        if (cancelled) return;
                        // Terminal verdicts (410 gone / 404): retrying can
                        // never succeed — stop polling and surface the reason
                        // instead of spinning silently forever.
                        const status = err?.response?.status;
                        if (status === 410 || status === 404) {
                            setError(err.response?.data?.detail || 'This code is no longer valid — generate a new one.');
                            setIsPolling(false);
                            clearStoredLoginCode();
                            return;
                        }
                        // Transient (network, 5xx, 429) — back off and retry
                        timer = setTimeout(poll, 2000);
                    }
                });
            };
            poll();
        }
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [isPolling, expiresAt, verifyCode]);

    const handleManualLogin = (e: React.FormEvent) => {
        e.preventDefault();
        if (!code) return;

        loginByCode(code, {
            onSuccess: (data) => {
if (!('access_token' in data)) {
                    setError(data.status === 'pending'
                        ? 'Code not confirmed yet — send /login <code> to the bot first.'
                        : 'Invalid response from server');
                    return;
                }
                localStorage.setItem('access_token', data.access_token);
                localStorage.setItem('refresh_token', data.refresh_token);
                clearStoredLoginCode();
                window.location.href = '/home';
            },
            onError: (err: any) => {
                setError(err.response?.data?.detail || "Invalid code");
            }
        });
    };

    return (
        <div className="relative grid min-h-dvh place-items-center overflow-hidden px-4 py-12 lg:min-h-screen">
            {/* A single soft beam from the booth, not a mesh of gradients */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-[440px]"
                style={{
                    background:
                        'radial-gradient(60% 100% at 50% 0%, rgb(var(--accent) / 0.10), transparent 70%)',
                }}
            />

            <div className="anim-rise relative w-full max-w-[420px]">
                <div className="ticket">
                    <div className="px-5 pb-6 pt-8 text-center sm:px-8">
                        <img
                            src={logo}
                            alt=""
                            className="mx-auto h-[38px] w-[38px] rounded-md bg-[#101114] object-contain p-0.5"
                        />
                        <h1 className="display mt-3 text-[30px] text-white">Aruvi</h1>
                        <p className="mt-1.5 font-mono text-[11.5px] text-dark-500">
                            Private film library
                        </p>
                    </div>

                    <div className="ticket-tear" />

                    <div className="px-5 pb-7 pt-6 sm:px-8">
                        <label htmlFor="login-code" className="mb-2 block font-mono text-[11.5px] text-dark-500">
                            Login code
                        </label>

                        <form onSubmit={handleManualLogin}>
                            <div className="relative">
                                <input
                                    id="login-code"
                                    type="text"
                                    placeholder="LOGIN CODE"
                                    value={code}
                                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                                    maxLength={8}
                                    autoComplete="one-time-code"
                                    spellCheck={false}
                                    className="code-input"
                                />
                                {isGenerating && (
                                    <div className="absolute inset-0 grid place-items-center rounded-md bg-dark-900/50">
                                        <span className="h-4 w-4 animate-spin rounded-full border border-primary-500/30 border-t-primary-500" />
                                    </div>
                                )}
                            </div>

                            <button
                                type="submit"
                                disabled={(code.length !== 6 && code.length !== 8) || isVerifying}
                                className="btn-primary mt-3 h-11 w-full text-[14.5px]"
                            >
                                {isVerifying ? (
                                    <>
                                        <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current/30 border-t-current" />
                                        Verifying…
                                    </>
                                ) : 'Enter'}
                            </button>

                            {error && (
                                <p className="mt-3 text-[13px] leading-relaxed text-red-400">{error}</p>
                            )}
                        </form>

                        <div className="mt-4 flex justify-center">
                            <BotLink code={code} />
                        </div>

                        <p className="mt-4 text-center font-mono text-[11px] leading-relaxed text-dark-500">
                            Send <b className="font-normal text-dark-300">/login {code || 'CODE'}</b> to the bot,
                            <br />
                            then enter the code above
                        </p>

                        <div className="mt-4 flex flex-col items-center gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    resendNoticeRef.current = !!code;
                                    requestNewCode();
                                }}
                                disabled={isGenerating}
                                className="inline-flex min-h-11 items-center px-3 font-mono text-[11px] text-dark-500 underline-offset-4 transition-colors hover:text-white hover:underline disabled:opacity-40 lg:min-h-0 lg:px-0"
                            >
                                {isGenerating ? 'Generating…' : code ? 'Resend code' : 'Generate code'}
                            </button>

                            {isPolling && (
                                <span className="inline-flex items-center gap-2 font-mono text-[11px] text-dark-400">
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary-500" />
                                    Waiting for confirmation…
                                </span>
                            )}
                        </div>

                        {codeExpired && (
                            <p className="mt-3 text-center text-[13px] text-red-400">
                                Code expired — generate a new one.
                            </p>
                        )}
                        {notice && (
                            <p className="mt-2 text-center text-[12px] leading-relaxed text-dark-500">{notice}</p>
                        )}
                    </div>

                    <div className="ticket-stub">
                        <span>Admit one</span>
                        <span>1 household · Telegram</span>
                    </div>
                </div>

                <p className="mt-5 text-center font-mono text-[11px] text-dark-600">
                    Aruvi · streamed from your own Telegram storage ·{' '}
                    <a
                        href="https://t.me/+Q2Lez_8emYgwN2Fl"
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2 hover:text-dark-400"
                    >
                        Support channel
                    </a>{' '}
                    ·{' '}
                    <a
                        href="https://www.buymeachai.in/tirforge"
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-2 hover:text-dark-400"
                    >
                        Buy me a chai
                    </a>
                </p>
            </div>
        </div>
    );
}

function BotLink({ code }: { code?: string }) {
    const { data: botInfo } = useBotInfo();
    // Allowlist both halves before they reach the href sink: Telegram
    // usernames are \w{5,32}, our login codes are [A-Z0-9]{6} legacy or
    // [A-Z0-9]{8} current (mirrors the backend schema pattern).
    // Anything else (e.g. pasted URL text) renders a dead link instead.
    const username = botInfo?.username && /^\w{5,32}$/.test(botInfo.username)
        ? botInfo.username : undefined;
    const startCode = code && /^([A-Z0-9]{6}|[A-Z0-9]{8})$/.test(code) ? code : undefined;
    let botUrl = '#';
    if (username) {
        botUrl = `https://t.me/${username}`;
        if (startCode) {
            botUrl += `?start=${startCode}`;
        }
    }

    return (
        <a
            href={botUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex min-h-11 items-center gap-1 border-b pb-0.5 text-[13.5px] transition-colors lg:min-h-0 ${
                botInfo?.username
                    ? 'border-white/20 text-dark-200 hover:border-white/50 hover:text-white'
                    : 'pointer-events-none border-transparent text-dark-600'
            }`}
        >
            <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.161c-.18 1.897-.962 6.502-1.359 8.627-.168.9-.5 1.201-.82 1.23-.697.064-1.226-.461-1.901-.903-1.056-.692-1.653-1.123-2.678-1.799-1.185-.781-.417-1.21.258-1.911.177-.184 3.247-2.977 3.307-3.23.007-.032.015-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.139-5.062 3.345-.479.329-.913.489-1.302.481-.428-.009-1.252-.242-1.865-.442-.751-.244-1.349-.374-1.297-.789.027-.216.324-.437.893-.663 3.498-1.524 5.831-2.529 6.998-3.015 3.333-1.386 4.025-1.627 4.477-1.635.099-.002.321.023.465.141.121.099.155.232.17.325.015.094.034.31.019.478z" />
            </svg>
            Open Telegram bot
            <ArrowUpRight className="h-3 w-3" />
        </a>
    );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
    const { isLoading, error, refetch } = useCurrentUser();
    // Reactive token: re-renders when another tab rotates/clears it. A bare
    // localStorage.getItem() here never re-rendered, so a logged-out tab kept
    // showing the app on a dead token until hard reload.
    const token = useAccessToken();

    if (!token) {
        return <Navigate to="/login" replace />;
    }

    if (isLoading) {
        return (
            <div className="grid min-h-dvh place-items-center bg-dark-950 lg:min-h-screen">
                <div className="text-center">
                    <span className="mx-auto mb-4 block h-9 w-9 animate-spin rounded-full border border-primary-500/25 border-t-primary-500" />
                    <p className="font-mono text-[11.5px] text-dark-500">Checking the room…</p>
                </div>
            </div>
        );
    }

    if (error) {
        // Show error instead of immediately redirecting
        return (
            <div className="grid min-h-dvh place-items-center bg-dark-950 p-4 lg:min-h-screen">
                <div className="anim-rise w-full max-w-sm text-center">
                    <span className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-md border border-red-500/25 bg-red-500/10">
                        <ShieldAlert className="h-5 w-5 text-red-400" />
                    </span>
                    <p className="display text-[24px] text-white">Couldn’t verify the token</p>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-dark-400">
                        {error instanceof Error ? error.message : 'Failed to verify token'}
                    </p>
                    <div className="mt-5 flex justify-center gap-2">
                        <button onClick={() => refetch()} className="btn-secondary h-9 px-4 text-[13px]">
                            Retry
                        </button>
                        <button
                            onClick={() => {
                                localStorage.removeItem('access_token');
                                localStorage.removeItem('refresh_token');
                                window.location.href = '/login';
                            }}
                            className="btn-primary h-9 px-4 text-[13px]"
                        >
                            Go to login
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return <>{children}</>;
}

function MovieHome() {
    const setActiveSection = useAppStore((s) => s.setActiveSection);
    useEffect(() => {
        setActiveSection('home');
    }, [setActiveSection]);
    return <FileBrowser />;
}

function App() {
  const previewFile = useAppStore((s) => s.previewFile);
  const addToast = useAppStore((s) => s.addToast);

  // Easter egg: Konami code with progressive rewards (toast → popcorn → party title).
  useEffect(() => {
    const SEQ = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
    let buf: string[] = [];
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      buf.push(e.key.length === 1 ? e.key.toLowerCase() : e.key);
      if (buf.length > SEQ.length) buf = buf.slice(-SEQ.length);
      if (buf.length === SEQ.length && SEQ.every((k, i) => buf[i] === k)) {
        buf = [];
        let count = 1;
        try {
          count = Number(localStorage.getItem('aruvi-konami-count') || '0') + 1;
          localStorage.setItem('aruvi-konami-count', String(count));
        } catch { /* storage unavailable — first-tier reward still shows */ }
        if (count === 1) {
          addToast('You found a secret! Made with love ❤️ Try it again…', 'info');
        } else {
          popcornConfetti();
          addToast(`Konami ×${count} — made with love, projected with pride 🍿❤️`, 'info');
        }
        if (count >= 3) {
          const orig = document.title;
          document.title = '❤️ Aruvi — made with love ❤️';
          window.setTimeout(() => { document.title = orig; }, 6000);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addToast]);

  // Easter egg: tab-away swap — title + favicon confess while you're gone.
  useEffect(() => {
    const origTitle = document.title;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const origHref = icon?.href;
    const heart = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">❤️</text></svg>',
    );
    const onVis = () => {
      if (document.hidden) {
        document.title = 'Come back! ❤️ — Aruvi';
        if (icon) icon.href = heart;
      } else {
        document.title = origTitle;
        if (icon && origHref) icon.href = origHref;
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Easter egg: idle wink once per session when no film is playing.
  useEffect(() => {
    let last = Date.now();
    let shown = false;
    const bump = () => { last = Date.now(); };
    const timer = window.setInterval(() => {
      if (!shown && !previewFile && Date.now() - last > 90_000) {
        shown = true;
        addToast('Still there? 🍿', 'info');
      }
    }, 15000);
    window.addEventListener('mousemove', bump, { passive: true });
    window.addEventListener('keydown', bump);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('mousemove', bump);
      window.removeEventListener('keydown', bump);
    };
  }, [previewFile, addToast]);

  return (
    <>
      <GlobalContextMenu />
      {previewFile && (
        <Suspense fallback={null}>
          <MediaPlayer key={previewFile.id} />
        </Suspense>
      )}
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/auth" element={<AuthCallback />} />
        {/* Public share landing page: no account, the hash is the key. */}
        <Route path="/w/:hash" element={<PublicWatch />} />
        <Route
          path="/home"
          element={
            <ProtectedRoute>
              <MovieHome />
            </ProtectedRoute>
          }
        />
        <Route
          path="/*"
          element={
            <ProtectedRoute>
              <FileBrowser />
            </ProtectedRoute>
          }
        />
      </Routes>
    </>
  );
}

export default App;
