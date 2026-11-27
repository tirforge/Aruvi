/**
 * DeleteConfirmModal - confirmation dialog for deleting files/folders
 */
import { useState, useRef, useEffect } from 'react';
import { X, Trash2 } from 'lucide-react';
import { useFocusReturn } from '../lib/useFocusReturn';

interface DeleteConfirmModalProps {
    type: 'file' | 'folder' | 'multiple';
    name?: string;
    count?: number;
    onConfirm: () => void | Promise<void>;
    onClose: () => void;
}

export default function DeleteConfirmModal({ type, name, count = 1, onConfirm, onClose }: DeleteConfirmModalProps) {
    const [isPending, setIsPending] = useState(false);
    const inFlightRef = useRef(false);
    // Return focus to the opener (Delete menu item) on close. Safe when the
    // deleted item's card is already gone — focus() on it just no-ops.
    useFocusReturn();

    // Guarded close while the delete POST is in flight (same rationale as
    // RenameModal's safeClose). Own Escape listener so FileBrowser's
    // unguarded global handler can't bypass the guard.
    const pendingRef = useRef(isPending);
    pendingRef.current = isPending;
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

    const handleConfirm = async () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        setIsPending(true);
        try {
            await onConfirm();
        } finally {
            inFlightRef.current = false;
            setIsPending(false);
        }
    };
    const title = count > 1 ? `Delete ${count} items` : `Delete ${type}`;
    const message = count > 1 
        ? `Are you sure you want to delete these ${count} items?`
        : <>Are you sure you want to delete <span className="font-medium text-white">“{name}”</span>?</>;

    return (
        <div
            onClick={(e) => { if (e.target === e.currentTarget) safeClose(); }}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); safeClose(); } }}
            tabIndex={-1}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-fade-in">
            <div className="glass-panel w-full max-w-sm overflow-hidden animate-scale-in">
                <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
                    <div>
                        <p className="eyebrow">Permanent</p>
                        <h2 className="display mt-1 flex items-center gap-2 text-[24px] text-white">
                            <Trash2 className="h-4.5 w-4.5 text-red-400" />
                            {title}
                        </h2>
                    </div>
                    <button onClick={safeClose} className="btn-icon" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <div className="px-6 pb-6">
                    <p className="text-[14.5px] leading-relaxed text-dark-300">{message}</p>
                    <p className="mt-2 font-mono text-[11.5px] text-red-400">
                        This cannot be undone.
                    </p>
                </div>

                <div className="flex justify-end gap-2 border-t border-white/10 px-6 py-4">
                    <button
                        onClick={safeClose}
                        className="btn-secondary h-9 px-4 text-[13.5px]"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleConfirm}
                        disabled={isPending}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-red-500 px-4 text-[13.5px] font-medium text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        {isPending ? (
                            <>
                                <span className="h-3.5 w-3.5 animate-spin rounded-full border border-white/30 border-t-white" />
                                Deleting…
                            </>
                        ) : 'Delete'}
                    </button>
                </div>
            </div>
        </div>
    );
}
