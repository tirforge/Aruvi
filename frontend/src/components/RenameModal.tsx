/**
 * RenameModal - Modal for renaming files and folders
 */
import { useState, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../lib/store';

interface RenameModalProps {
    isOpen: boolean;
    onClose: () => void;
    onRename: (newName: string) => void | Promise<void>;
    currentName: string;
    itemType: 'file' | 'folder';
}

function errorMessage(err: any, fallback: string) {
    const detail = err?.response?.data?.detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d.msg).join(', ');
    return detail || fallback;
}

export default function RenameModal({ isOpen, onClose, onRename, currentName, itemType }: RenameModalProps) {
    const [name, setName] = useState(currentName);
    const inputRef = useRef<HTMLInputElement>(null);
    const [isPending, setIsPending] = useState(false);
    const addToast = useAppStore((s) => s.addToast);
    // This component stays mounted and toggles via isOpen, so an unmount
    // hook can't restore focus — track the open transition instead.
    const wasOpenRef = useRef(false);
    const openerRef = useRef<HTMLElement | null>(null);
    const focusTimerRef = useRef<number | null>(null);

    // NOTE: FileBrowser passes inline onClose arrows, so effects depending on
    // onClose would re-run every parent render. The two effects below depend
    // on isOpen only and read the other props via refs/at-open snapshot.
    useEffect(() => {
        if (isOpen && !wasOpenRef.current) {
            // Opening: snapshot the opener, seed the name ONCE, focus input.
            // (The old effect re-ran on every currentName change and wiped
            // mid-edit typing when renameFile/renameFolder flipped A→B.)
            wasOpenRef.current = true;
            openerRef.current = document.activeElement as HTMLElement | null;
            // Snapshot props at open; later parent re-renders must not clobber.
            setName(currentName);
            const snapName = currentName;
            const snapType = itemType;
            focusTimerRef.current = window.setTimeout(() => {
                focusTimerRef.current = null;
                if (inputRef.current) {
                    inputRef.current.focus();
                    // Select filename without extension for files
                    if (snapType === 'file') {
                        const lastDot = snapName.lastIndexOf('.');
                        if (lastDot > 0) {
                            inputRef.current.setSelectionRange(0, lastDot);
                        } else {
                            inputRef.current.select();
                        }
                    } else {
                        inputRef.current.select();
                    }
                }
            }, 50);
        }
        if (!isOpen && wasOpenRef.current) {
            // Closed: hand focus back to the invoking Rename button so
            // keyboard users don't drop to <body>.
            wasOpenRef.current = false;
            try { openerRef.current?.focus?.({ preventScroll: true }); } catch { /* noop */ }
        }
        // Clear a pending focus timer whenever the effect re-runs or the
        // component unmounts — focusing an unmounted input throws.
        return () => {
            if (focusTimerRef.current !== null) {
                clearTimeout(focusTimerRef.current);
                focusTimerRef.current = null;
            }
        };
    }, [isOpen]);

    // Escape closes the modal. Separate effect: the open-transition effect
    // above must not re-subscribe on every parent render (inline onClose).
    // Guarded while the rename POST is in flight — closing mid-mutation
    // confuses (the rename still completes + toasts, so the close looks
    // like a cancel that wasn't).
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const isPendingRef = useRef(isPending);
    isPendingRef.current = isPending;
    const safeClose = () => { if (!isPendingRef.current) onCloseRef.current(); };
    useEffect(() => {
        if (!isOpen) return;
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                safeClose();
            }
        };
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, [isOpen]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) return;
        if (trimmed === currentName) {
            onClose();
            return;
        }
        setIsPending(true);
        try {
            await onRename(trimmed);
            onClose();
        } catch (error) {
            addToast(errorMessage(error, 'Failed to rename'), 'error');
        } finally {
            setIsPending(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div
            onClick={(e) => { if (e.target === e.currentTarget) safeClose(); }}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); safeClose(); } }}
            tabIndex={-1}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-fade-in">
            <div className="glass-panel w-full max-w-md overflow-hidden animate-scale-in">
                <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
                    <div>
                        <p className="eyebrow">Edit the label</p>
                        <h2 className="display mt-1 text-[24px] text-white">
                            Rename {itemType === 'file' ? 'file' : 'folder'}
                        </h2>
                    </div>
                    <button onClick={safeClose} className="btn-icon" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="px-6 pb-6">
                        <label htmlFor="rename-input" className="mb-2 block font-mono text-[11px] text-dark-500">
                            {itemType === 'file' ? 'File name' : 'Folder name'}
                        </label>
                        <input
                            id="rename-input"
                            ref={inputRef}
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            className="input"
                            placeholder={`Enter ${itemType} name`}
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
                            disabled={!name.trim() || name.trim() === currentName || isPending}
                            className="btn-primary h-9 px-4 text-[13.5px]"
                        >
                            {isPending ? 'Renaming…' : 'Rename'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
