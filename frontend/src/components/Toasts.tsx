import { useEffect } from 'react';
import { X, CheckCircle, AlertCircle, Info } from 'lucide-react';
import { useAppStore } from '../lib/store';

export default function Toasts() {
    const toasts = useAppStore((s) => s.toasts);
    const removeToast = useAppStore((s) => s.removeToast);

    return (
        <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col gap-2">
            {toasts.map((toast) => (
                <ToastItem key={toast.id} toast={toast} onDismiss={() => removeToast(toast.id)} />
            ))}
        </div>
    );
}

function ToastItem({ toast, onDismiss }: { toast: { id: string; message: string; type: 'success' | 'error' | 'info' }; onDismiss: () => void }) {
    useEffect(() => {
        const timer = setTimeout(() => {
            onDismiss();
        }, 5000);

        return () => clearTimeout(timer);
    }, []);

    const accent =
        toast.type === 'success'
            ? { bar: 'bg-emerald-400', text: 'text-emerald-400', Icon: CheckCircle }
            : toast.type === 'error'
                ? { bar: 'bg-red-400', text: 'text-red-400', Icon: AlertCircle }
                : { bar: 'bg-primary-500', text: 'text-primary-400', Icon: Info };

    return (
        <div className="anim-rise-sm pointer-events-auto flex max-w-md items-center gap-3 overflow-hidden rounded-md border border-white/10 bg-dark-900 py-2.5 pl-0 pr-2.5 shadow-xl sm:min-w-[300px]">
            <span className={`h-full w-[2px] self-stretch ${accent.bar}`} aria-hidden="true" />
            <accent.Icon className={`ml-1.5 h-4 w-4 shrink-0 ${accent.text}`} />
            <p className="flex-1 text-[14px] leading-snug text-white">{toast.message}</p>
            <button
                onClick={onDismiss}
                className="btn-icon"
                aria-label="Dismiss"
            >
                <X className="h-3.5 w-3.5" />
            </button>
        </div>
    );
}
