import {
    Files, Clock, PlayCircle, LogOut, HardDrive, X, Users, Shield, Search,
    Home, Download, Menu as MenuIcon, Sun, Moon, Check, Activity,
} from 'lucide-react';
import logo from '../assets/logo.png';
import { useAppStore } from '../lib/store';
import { useStorageStats, formatFileSize, useLogoutAll, useCurrentUser } from '../lib/api';
import { useFocusReturn } from '../lib/useFocusReturn';
import { memo, useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';

interface SidebarProps {
    isOpen: boolean;
    onClose: () => void;
}

type SectionId = 'home' | 'files' | 'recent' | 'continue_watching' | 'grab' | 'stats';

function Sidebar({ isOpen, onClose }: SidebarProps) {
    // Narrow selectors: this renders on every FileBrowser render — a
    // whole-store subscription would re-render it on every store write.
    const activeSection = useAppStore((s) => s.activeSection);
    const setActiveSection = useAppStore((s) => s.setActiveSection);
    const setShowAdminPanel = useAppStore((s) => s.setShowAdminPanel);
    const setSearchOpen = useAppStore((s) => s.setSearchOpen);
    const theme = useAppStore((s) => s.theme);
    const setTheme = useAppStore((s) => s.setTheme);
    const { data: storage } = useStorageStats();
    const { data: user } = useCurrentUser();
    const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
    const [showLogoutAllConfirm, setShowLogoutAllConfirm] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const menuCloseRef = useRef<HTMLButtonElement>(null);
    const logoutAllMutation = useLogoutAll();
    // Focus return for the logout confirmations: every other modal restores
    // focus to its opener on dismiss, these dropped keyboard users to <body>.
    const logoutOpen = showLogoutConfirm || showLogoutAllConfirm;

    // Escape dismisses the logout confirmations and the menu, like every
    // other modal in the app (document-level so FileBrowser's global handler
    // can't double-close). Guarded while the logout-all POST is in flight —
    // the mutation still completes, so closing would look like a cancel.
    useEffect(() => {
        if (!showLogoutConfirm && !showLogoutAllConfirm && !menuOpen) return;
        const handler = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            if (showLogoutAllConfirm) {
                if (!logoutAllMutation.isPending) setShowLogoutAllConfirm(false);
            } else if (showLogoutConfirm) {
                setShowLogoutConfirm(false);
            } else {
                setMenuOpen(false);
            }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [showLogoutConfirm, showLogoutAllConfirm, menuOpen, logoutAllMutation.isPending]);

    // Move focus into the menu when it opens.
    useEffect(() => {
        if (menuOpen) menuCloseRef.current?.focus();
    }, [menuOpen]);

    const handleLogout = () => {
        localStorage.removeItem('access_token');
        localStorage.removeItem('refresh_token');
        localStorage.removeItem('user');
        window.location.href = '/login';
    };

    const handleLogoutAll = async () => {
        try {
            await logoutAllMutation.mutateAsync();
            handleLogout(); // Clear local session too
        } catch (error) {
            console.error('Failed to logout all', error);
            handleLogout(); // Fallback to local logout
        }
    };

    const handleNavClick = useCallback((section: SectionId) => {
        setActiveSection(section);
        setMenuOpen(false);
        if (window.innerWidth < 768) onClose(); // Close the rail on mobile
    }, [setActiveSection, onClose]);

    const openSearch = useCallback(() => {
        setSearchOpen(true);
        setMenuOpen(false);
        if (window.innerWidth < 768) onClose();
    }, [setSearchOpen, onClose]);

    const initial = (user?.first_name || user?.username || 'A').charAt(0).toUpperCase();
    const navItems: Array<{ section: SectionId; icon: ComponentType<{ className?: string }>; label: string }> = [
        { section: 'home', icon: Home, label: 'Home' },
        { section: 'files', icon: Files, label: 'Catalogue' },
        { section: 'recent', icon: Clock, label: 'Recently added' },
        { section: 'continue_watching', icon: PlayCircle, label: 'Continue watching' },
        { section: 'grab', icon: Download, label: 'Grab' },
    ];
    // The System room exposes logs and per-video cache IDs, so the backend
    // only sends those to admins and the rail hides it for everyone else.
    if (user?.is_admin) {
        navItems.push({ section: 'stats', icon: Activity, label: 'System' });
    }

    return (
        <>
            {/* Mobile overlay */}
            <div
                className={`fixed inset-0 bg-black/60 z-40 md:hidden transition-opacity duration-300 ${
                    isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
                onClick={onClose}
                aria-hidden="true"
            />

            {/* The rail — 84px, perforated edge, one blue tick for the active room */}
            <aside
                className={`nav-rail fixed md:sticky top-0 left-0 z-50 h-dvh w-[88px] shrink-0 flex flex-col items-center pt-5 pb-[max(1rem,env(safe-area-inset-bottom))] lg:h-screen lg:pb-4
                    transition-transform duration-300 ease-out md:translate-x-0
                    ${isOpen ? 'translate-x-0' : '-translate-x-full'}`}
                aria-label="Primary"
            >
                <button
                    onClick={() => handleNavClick('home')}
                    className="mb-4 rounded-md bg-[#101114] p-1 transition-transform duration-200 hover:scale-[1.04]"
                    title="Aruvi — home"
                    aria-label="Aruvi — home"
                >
                    <img src={logo} alt="" className="h-[42px] w-[42px] object-contain" />
                </button>

                <RailButton label="Menu" onClick={() => setMenuOpen(true)} active={menuOpen}>
                    <MenuIcon className="h-[22px] w-[22px]" />
                </RailButton>

                <div className="my-2.5 h-px w-7 bg-white/10" aria-hidden="true" />

                <nav className="flex w-full flex-col items-center gap-1">
                    {navItems.map(({ section, icon: Icon, label }) => (
                        <RailButton
                            key={section}
                            label={label}
                            active={activeSection === section}
                            onClick={() => handleNavClick(section)}
                        >
                            <Icon className="h-[22px] w-[22px]" />
                        </RailButton>
                    ))}

                    <div className="my-2.5 h-px w-7 bg-white/10" aria-hidden="true" />

                    <RailButton label="Search" onClick={openSearch} active={false}>
                        <Search className="h-[22px] w-[22px]" />
                    </RailButton>

                    {user?.is_admin && (
                        <RailButton
                            label="Admin"
                            active={false}
                            onClick={() => {
                                setShowAdminPanel(true);
                                if (window.innerWidth < 768) onClose();
                            }}
                        >
                            <Shield className="h-[22px] w-[22px]" />
                        </RailButton>
                    )}
                </nav>

                <div className="flex-1" />

                <RailButton label={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} active={false}>
                    {theme === 'dark'
                        ? <Sun className="h-5 w-5" />
                        : <Moon className="h-5 w-5" />}
                </RailButton>

                <button
                    onClick={() => setMenuOpen(true)}
                    className="mt-2 grid h-11 w-11 place-items-center rounded-full border border-white/20 text-[15px] text-dark-200 transition-colors hover:border-white/40 hover:text-white lg:h-9 lg:w-9"
                    title={user?.first_name || user?.username || 'Account'}
                    aria-label="Account menu"
                >
                    {initial}
                </button>
            </aside>

            {/* The menu — labels, theme, storage, the account */}
            {menuOpen && (
                <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Menu">
                    <div
                        className="absolute inset-0 bg-black/55 animate-fade-in"
                        onClick={() => setMenuOpen(false)}
                    />
                    <div className="menu-sheet anim-sheet absolute left-0 top-0 bottom-0 w-[min(340px,92vw)] flex flex-col overflow-y-auto md:left-[88px]">
                        <div className="flex items-center justify-between px-5 pb-3 pt-6">
                            <div>
                                <p className="display text-[28px] leading-none">Aruvi</p>
                                <p className="mt-1.5 font-mono text-[12px] text-dark-500">Private film library</p>
                            </div>
                            <button
                                ref={menuCloseRef}
                                onClick={() => setMenuOpen(false)}
                                className="btn-icon"
                                aria-label="Close menu"
                            >
                                <X className="h-[18px] w-[18px]" />
                            </button>
                        </div>

                        <div className="px-3 pb-3">
                            <button
                                onClick={openSearch}
                                className="menu-row border border-white/10 bg-dark-850/60"
                            >
                                <Search className="h-[18px] w-[18px]" />
                                <span className="flex-1 text-left">Search the library</span>
                                <kbd className="rounded border border-white/10 px-1.5 py-0.5 font-mono text-[11.5px] text-dark-500">⌘K</kbd>
                            </button>
                        </div>

                        <p className="px-5 pb-1 pt-4 font-mono text-[12px] text-dark-500">Browse</p>
                        <nav className="px-3">
                            {navItems.map(({ section, icon, label }) => (
                                <NavItem
                                    key={section}
                                    icon={icon}
                                    label={label}
                                    active={activeSection === section}
                                    onClick={() => handleNavClick(section)}
                                />
                            ))}
                        </nav>

                        <p className="px-5 pb-1 pt-5 font-mono text-[12px] text-dark-500">The room</p>
                        <div className="px-5">
                            <div className="grid grid-cols-2 gap-1 rounded-md border border-white/10 p-1">
                                <button
                                    onClick={() => setTheme('dark')}
                                    className={`flex items-center justify-center gap-2 rounded px-2 py-2.5 text-[15px] transition-colors ${
                                        theme === 'dark' ? 'bg-dark-800 text-white' : 'text-dark-400 hover:text-white'
                                    }`}
                                >
                                    <Moon className="h-4 w-4" /> Dark
                                </button>
                                <button
                                    onClick={() => setTheme('light')}
                                    className={`flex items-center justify-center gap-2 rounded px-2 py-2.5 text-[15px] transition-colors ${
                                        theme === 'light' ? 'bg-dark-800 text-white' : 'text-dark-400 hover:text-white'
                                    }`}
                                >
                                    <Sun className="h-4 w-4" /> Light
                                </button>
                            </div>

                            <div className="mt-3 rounded-md border border-white/10 p-3.5">
                                <div className="flex items-center gap-2 text-[13px] text-dark-400">
                                    <HardDrive className="h-4 w-4" /> Storage
                                </div>
                                <div className="mt-1 flex items-baseline justify-between">
                                    <span className="font-mono text-[18px] text-white tnum">
                                        {storage ? formatFileSize(storage.total_size) : '—'}
                                    </span>
                                    <span className="font-mono text-[12px] text-dark-500">Telegram</span>
                                </div>
                            </div>
                        </div>

                        <div className="flex-1" />

                        <div className="px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6">
                            <div className="mb-2 flex items-center gap-3 px-2">
                                <span className="grid h-8 w-8 place-items-center rounded-full border border-white/20 font-mono text-[13px] text-dark-200">
                                    {initial}
                                </span>
                                <div className="min-w-0">
                                    <p className="truncate text-[14.5px] text-white">
                                        {user?.first_name || user?.username || 'Signed in'}
                                    </p>
                                    <p className="truncate font-mono text-[12px] text-dark-500">
                                        {user?.username ? `@${user.username}` : 'household'}
                                    </p>
                                </div>
                            </div>
                            {user?.is_admin && (
                                <button
                                    onClick={() => { setShowAdminPanel(true); setMenuOpen(false); }}
                                    className="menu-row"
                                >
                                    <Shield className="h-[18px] w-[18px]" />
                                    Admin panel
                                </button>
                            )}
                            <button
                                onClick={() => { setMenuOpen(false); setShowLogoutConfirm(true); }}
                                className="menu-row"
                            >
                                <LogOut className="h-[18px] w-[18px]" />
                                Logout
                            </button>
                            <button
                                onClick={() => { setMenuOpen(false); setShowLogoutAllConfirm(true); }}
                                className="menu-row text-dark-400 hover:text-white"
                            >
                                <Users className="h-[18px] w-[18px]" />
                                Logout everywhere
                            </button>
                            <p className="mt-4 px-2 font-mono text-[11.5px] text-dark-600">
                                Aruvi · streamed from your own storage
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Logout modal */}
            {logoutOpen ? <LogoutFocusHelper /> : null}
            {showLogoutConfirm && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 animate-fade-in">
                    <div className="glass-panel w-full max-w-sm overflow-hidden animate-scale-in">
                        <div className="p-6 text-center">
                            <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-red-500/25 bg-red-500/10">
                                <LogOut className="h-5 w-5 text-red-400" />
                            </div>
                            <h3 className="display text-[24px] text-white">End the session?</h3>
                            <p className="mt-1.5 text-[15px] leading-relaxed text-dark-400">
                                You will need a new login code from the bot.
                            </p>
                        </div>
                        <div className="flex gap-2 border-t border-white/10 p-4">
                            <button
                                onClick={() => setShowLogoutConfirm(false)}
                                className="btn-secondary flex-1"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleLogout}
                                className="min-h-11 flex-1 rounded-md bg-red-500 px-4 py-2 text-[15px] font-medium text-white transition-colors hover:bg-red-600 lg:min-h-0"
                            >
                                Logout
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Logout all modal */}
            {showLogoutAllConfirm && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 animate-fade-in">
                    <div className="glass-panel w-full max-w-sm overflow-hidden animate-scale-in">
                        <div className="p-6 text-center">
                            <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full border border-orange-500/25 bg-orange-500/10">
                                <Users className="h-5 w-5 text-orange-400" />
                            </div>
                            <h3 className="display text-[24px] text-white">Logout everywhere</h3>
                            <p className="mt-1.5 text-[15px] leading-relaxed text-dark-400">
                                This ends the session on <strong className="font-medium text-dark-200">all devices</strong>.
                            </p>
                        </div>
                        <div className="flex gap-2 border-t border-white/10 p-4">
                            <button
                                onClick={() => setShowLogoutAllConfirm(false)}
                                className="btn-secondary flex-1"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleLogoutAll}
                                className="min-h-11 flex-1 rounded-md bg-orange-500 px-4 py-2 text-[15px] font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-50 lg:min-h-0"
                                disabled={logoutAllMutation.isPending}
                            >
                                {logoutAllMutation.isPending ? 'Logging out…' : 'Logout all'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

// Helper component so the focus-return hook mounts only while a logout
// confirmation is open (hooks can't run conditionally in Sidebar itself).
function LogoutFocusHelper() {
    useFocusReturn();
    return null;
}

/** A rail icon with a hover label that slides out beside it. */
const RailButton = memo(function RailButton({ label, active, onClick, children }: {
    label: string;
    active: boolean;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            onClick={onClick}
            className={`rail-link group ${active ? 'on' : ''}`}
            title={label}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
        >
            {children}
            <span className="pointer-events-none absolute left-[64px] z-10 hidden whitespace-nowrap rounded border border-white/10 bg-dark-900 px-2.5 py-1.5 font-mono text-[12px] text-dark-200 opacity-0 shadow-lg transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100 -translate-x-1 md:block">
                {label}
            </span>
        </button>
    );
});

// Module scope: a component defined inside Sidebar's render body is a NEW
// type on every render, so React unmounts/remounts all nav buttons whenever
// anything re-renders. Props keep it reusable and memoizable.
const NavItem = memo(function NavItem({ icon: Icon, label, active, onClick }: {
    icon: ComponentType<{ className?: string }>;
    label: string;
    active: boolean;
    onClick: () => void;
}) {
    return (
        <button onClick={onClick} className={`menu-row ${active ? 'on' : ''}`}>
            <Icon className="h-[18px] w-[18px]" />
            {label}
            {active && <Check className="ml-auto h-4 w-4 text-primary-400" />}
        </button>
    );
});

export default memo(Sidebar);
