/**
 * NewFolderModal - modal for creating a new folder
 */
import { useState, useEffect, useRef } from 'react';
import { X, FolderPlus } from 'lucide-react';
import { useCreateFolder } from '../lib/api';
import { useAppStore } from '../lib/store';
import { useFocusReturn } from '../lib/useFocusReturn';

interface NewFolderModalProps {
    parentId: number | null;
    onClose: () => void;
}

function errorMessage(err: any, fallback: string) {
    const detail = err?.response?.data?.detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d.msg).join(', ');
    return detail || fallback;
}

export default function NewFolderModal({ parentId, onClose }: NewFolderModalProps) {
    const [name, setName] = useState('');
    const createFolder = useCreateFolder();
    const addToast = useAppStore((s) => s.addToast);
    // Return focus to the opener (New Folder button) on close.
    useFocusReturn();

    // Guarded close: creating is fast, but backdrop/Escape/X/Cancel during
    // the POST must not fake a cancel (the create still completes + toasts).
    // Own Escape listener (not FileBrowser's) so the guard can't be bypassed.
    const pendingRef = useRef(createFolder.isPending);
    pendingRef.current = createFolder.isPending;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const safeClose = () => { if (!pendingRef.current) onCloseRef.current(); };
    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                safeClose();
            }
        };
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) return;

        try {
            await createFolder.mutateAsync({
                name: name.trim(),
                parent_id: parentId,
            });
            onClose();
        } catch (error) {
            addToast(errorMessage(error, 'Failed to create folder'), 'error');
        }
    };

    return (
        <div
            onClick={(e) => { if (e.target === e.currentTarget) safeClose(); }}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); safeClose(); } }}
            tabIndex={-1}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-fade-in">
            <div className="glass-panel w-full max-w-md overflow-hidden animate-scale-in">
                <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
                    <div>
                        <p className="eyebrow">The archive</p>
                        <h2 className="display mt-1 flex items-center gap-2 text-[24px] text-white">
                            <FolderPlus className="h-4.5 w-4.5 text-primary-400" />
                            New folder
                        </h2>
                    </div>
                    <button onClick={safeClose} className="btn-icon" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="px-6 pb-6">
                        <label htmlFor="folder-name" className="mb-2 block font-mono text-[11px] text-dark-500">
                            Folder name
                        </label>
                        <input
                            id="folder-name"
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Satyajit Ray"
                            autoFocus
                            className="input"
                        />
                    </div>

                    <div className="flex justify-end gap-2 border-t border-white/10 px-6 py-4">
                        <button
                            type="button"
                            onClick={safeClose}
                            className="btn-secondary h-9 px-4 text-[13.5px]"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={!name.trim() || createFolder.isPending}
                            className="btn-primary h-9 px-4 text-[13.5px]"
                        >
                            {createFolder.isPending ? 'Creating…' : 'Create folder'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
