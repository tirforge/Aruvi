import { useState, useRef } from 'react';
import { useAppStore } from '../lib/store';
import { Shield, Users, FileText, HardDrive, Trash2, ArrowLeft, Clock, Activity, UserCheck, UserX, Database, Phone, Globe } from 'lucide-react';
import { useAdminStats, useAdminUsers, useToggleAdmin, useDeleteUser, formatFileSize, AdminUser } from '../lib/api';

function formatDate(iso: string) {
    // Backend sends naive UTC datetimes; parse them as UTC (matching
    // loginCode.ts) or the clock readout shifts by the viewer's timezone.
    const normalized = /(Z|[+-]\d{2}:\d{2})$/i.test(iso) ? iso : iso + 'Z';
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return iso;
    // DD/MM/YYYY regardless of the viewer's locale (toLocaleDateString()
    // defaults to en-US MM/DD/YYYY, which read backwards to the owner).
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${d.getFullYear()} ` + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function errorMessage(err: any, fallback: string) {
    const detail = err?.response?.data?.detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d.msg).join(', ');
    return detail || fallback;
}

function StatCard({ icon: Icon, label, value, sub }: { icon: any; label: string; value: string; sub?: string }) {
    return (
        <div className="rounded-md border border-white/10 bg-dark-900 p-4">
            <div className="flex items-center gap-2 font-mono text-[11px] text-dark-500">
                <Icon className="h-3.5 w-3.5" />
                {label}
            </div>
            <p className="display mt-2 text-[27px] leading-none text-white tnum">{value}</p>
            {sub && <p className="mt-1 font-mono text-[11.5px] text-dark-600">{sub}</p>}
        </div>
    );
}

function UserRow({ user, onToggleAdmin, onDelete, togglePending, deletePending }: { user: AdminUser; onToggleAdmin: () => void | Promise<void>; onDelete: () => void | Promise<void>; togglePending: boolean; deletePending: boolean }) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const busyRef = useRef(false);

    const runGuarded = async (fn: () => void | Promise<void>) => {
        if (busyRef.current) return;
        busyRef.current = true;
        try {
            await fn();
        } finally {
            busyRef.current = false;
        }
    };

    return (
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] px-3 py-3 transition-colors hover:bg-white/[0.02]">
            <div className="flex min-w-0 flex-1 items-center gap-3.5">
                <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-full border font-mono text-[13px] ${
                    user.is_admin
                        ? 'border-primary-500/30 bg-primary-500/10 text-primary-400'
                        : 'border-white/15 text-dark-300'
                }`}>
                    {(user.first_name || user.username || '?')[0].toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                        <span className="truncate text-[16px] text-white">
                            {user.first_name || user.username || 'Unknown'}
                            {user.last_name ? ` ${user.last_name}` : ''}
                        </span>
                        {user.is_admin && (
                            <span className="shrink-0 rounded-[3px] border border-primary-500/25 bg-primary-500/10 px-1.5 py-0.5 font-mono text-[11px] text-primary-400">
                                admin
                            </span>
                        )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px] text-dark-500 tnum">
                        <span>@{user.username || 'no username'}</span>
                        <span className="text-dark-700">·</span>
                        <span>ID {user.telegram_id}</span>
                        <span className="text-dark-700">·</span>
                        <span className="inline-flex items-center gap-1">
                            <Phone className="h-3 w-3" />
                            {user.phone_number || 'no phone shared'}
                        </span>
                        <span className="text-dark-700">·</span>
                        <span>{formatFileSize(user.storage_bytes)}</span>
                        <span className="text-dark-700">·</span>
                        <span>{user.file_count} files</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11.5px] text-dark-600 tnum">
                        <Clock className="h-2.5 w-2.5" />
                        <span>Joined {formatDate(user.created_at)}</span>
                        <span className="text-dark-700">·</span>
                        <Activity className="h-2.5 w-2.5" />
                        <span>Last {formatDate(user.last_active)}</span>
                    </div>
                </div>
            </div>
            <div className="ml-4 flex shrink-0 items-center gap-1">
                <button
                    onClick={() => runGuarded(onToggleAdmin)}
                    disabled={togglePending || deletePending}
                    className={`btn-icon disabled:cursor-not-allowed disabled:opacity-50 ${
                        user.is_admin
                            ? 'text-orange-400 hover:text-orange-300'
                            : 'hover:text-primary-400'
                    }`}
                    title={user.is_admin ? 'Revoke admin' : 'Make admin'}
                >
                    {user.is_admin ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
                </button>
                {confirmDelete ? (
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => runGuarded(onDelete)}
                            disabled={togglePending || deletePending}
                            className="rounded bg-red-500/15 px-2.5 py-1 font-mono text-[11px] text-red-400 transition-colors hover:bg-red-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {deletePending ? 'Deleting…' : 'Confirm'}
                        </button>
                        <button
                            onClick={() => setConfirmDelete(false)}
                            disabled={togglePending || deletePending}
                            className="rounded border border-white/10 px-2.5 py-1 font-mono text-[11px] text-dark-300 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Cancel
                        </button>
                    </div>
                ) : (
                    <button
                        onClick={() => setConfirmDelete(true)}
                        disabled={togglePending || deletePending}
                        className="btn-icon hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-50"
                        title="Delete user"
                    >
                        <Trash2 className="h-4 w-4" />
                    </button>
                )}
            </div>
        </div>
    );
}

export default function AdminPanel({ onBack }: { onBack: () => void }) {
    const { data: stats, isLoading: statsLoading } = useAdminStats();
    const { data: users, isLoading: usersLoading } = useAdminUsers();
    const toggleAdmin = useToggleAdmin();
    const deleteUser = useDeleteUser();
    const addToast = useAppStore((s) => s.addToast);

    const handleToggleAdmin = async (user: AdminUser) => {
        try {
            await toggleAdmin.mutateAsync(user.id);
        } catch (error) {
            addToast(errorMessage(error, 'Failed to update admin status'), 'error');
        }
    };

    const handleDeleteUser = async (user: AdminUser) => {
        try {
            await deleteUser.mutateAsync(user.id);
        } catch (error) {
            addToast(errorMessage(error, 'Failed to delete user'), 'error');
        }
    };

    return (
        <div className="min-h-screen overflow-y-auto bg-dark-950">
            <div className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8">
                {/* Header */}
                <div className="anim-rise-sm">
                    <button
                        onClick={onBack}
                        className="btn-icon -ml-2 mb-4"
                        aria-label="Back to library"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                    <p className="eyebrow">The booth</p>
                    <h1 className="display mt-1 flex items-center gap-2.5 text-[clamp(2rem,3.4vw,2.7rem)] leading-none text-white">
                        <Shield className="h-5 w-5 text-primary-400" />
                        Admin
                    </h1>
                    <p className="mt-2 font-mono text-[11.5px] text-dark-500">
                        Users and the household’s storage
                    </p>
                </div>

                {/* Stats */}
                {statsLoading ? (
                    <div className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
                        {[1, 2, 3, 4].map(i => (
                            <div key={i} className="skeleton h-[92px] rounded-md" />
                        ))}
                    </div>
                ) : stats ? (
                    <div className="anim-rise-sm mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
                        <StatCard icon={Users} label="Total users" value={String(stats.total_users)} />
                        <StatCard icon={FileText} label="Total files" value={String(stats.total_files)} />
                        <StatCard icon={HardDrive} label="Storage used" value={formatFileSize(stats.total_storage_bytes)} />
                        <StatCard
                            icon={Globe}
                            label="Egress this month"
                            value={formatFileSize(stats.egress_month_bytes || 0)}
                            sub={
                                stats.egress_source === 'vnstat'
                                    ? `${Number(stats.egress_percent || 0).toFixed(2)}% of 10 TB · ${formatFileSize(Math.max(0, (stats.egress_budget_bytes || 0) - (stats.egress_month_bytes || 0)))} left${stats.egress_interface ? ` · ${stats.egress_interface}` : ''}`
                                    : 'vnStat not reporting'
                            }
                        />
                        <StatCard icon={Activity} label="Active today" value={String(stats.active_today)} sub="Last 24 hours" />
                    </div>
                ) : null}

                {/* Users */}
                <div className="anim-rise-sm mt-8 overflow-hidden rounded-md border border-white/10 bg-dark-900">
                    <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3">
                        <h2 className="flex items-center gap-2 text-[18px] text-white">
                            <Users className="h-4 w-4 text-dark-500" />
                            Everyone
                        </h2>
                        <span className="font-mono text-[11px] text-dark-500 tnum">
                            {users?.length ?? 0} registered
                        </span>
                    </div>
                    {usersLoading ? (
                        <div className="space-y-px">
                            {[1, 2, 3].map(i => (
                                <div key={i} className="skeleton h-[68px] rounded-none" />
                            ))}
                        </div>
                    ) : users && users.length > 0 ? (
                        <div>
                            {users.map(u => (
                                <UserRow
                                    key={u.id}
                                    user={u}
                                    onToggleAdmin={() => handleToggleAdmin(u)}
                                    onDelete={() => handleDeleteUser(u)}
                                    // Per-row pending: the old shared booleans
                                    // disabled EVERY row while one acted.
                                    // mutation.variables holds the in-flight id.
                                    togglePending={toggleAdmin.isPending && toggleAdmin.variables === u.id}
                                    deletePending={deleteUser.isPending && deleteUser.variables === u.id}
                                />
                            ))}
                        </div>
                    ) : (
                        <p className="py-10 text-center font-mono text-[11.5px] text-dark-500">No users found</p>
                    )}
                </div>

                {/* Info */}
                <div className="mt-5 flex items-start gap-3 rounded-md border border-white/[0.07] px-4 py-3">
                    <Database className="mt-0.5 h-4 w-4 shrink-0 text-dark-600" />
                    <p className="font-mono text-[11.5px] leading-relaxed text-dark-500">
                        AUTH_USERS in env vars auto-grants admin on registration. The first user to ever use the bot
                        also becomes admin automatically. Admins can promote or demote others here.
                    </p>
                </div>
            </div>
        </div>
    );
}
