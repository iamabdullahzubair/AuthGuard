'use client';

import { useEffect, useId } from 'react';
import { AlertTriangle, LoaderCircle } from 'lucide-react';

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'danger',
  loading = false,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
  loading?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open || loading) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loading, onCancel, open]);

  if (!open) return null;
  const iconTone =
    variant === 'danger' ? 'bg-[#fff1ed] text-[#ad5143]' : 'bg-[#edf6f0] text-[#397451]';
  const confirmTone =
    variant === 'danger' ? 'bg-[#ad5143] hover:bg-[#963f33]' : 'bg-[#24392d] hover:bg-[#31523f]';

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#10231b]/50 p-4 backdrop-blur-[2px]">
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="w-full max-w-[420px] rounded-[20px] border border-[#e4ebe6] bg-white p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start gap-3">
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${iconTone}`}
          >
            <AlertTriangle size={17} />
          </span>
          <div className="min-w-0 pt-0.5">
            <h2 id={titleId} className="text-[16px] font-semibold text-[#26372f]">
              {title}
            </h2>
            <div id={descriptionId} className="mt-2 text-[11px] leading-5 text-[#748078]">
              {description}
            </div>
          </div>
        </div>
        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-[#f0d2cb] bg-[#fff6f3] px-3 py-2 text-[10px] leading-4 text-[#9b4b3c]"
          >
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2 border-t border-[#edf1ee] pt-4">
          <button
            type="button"
            className="btn-secondary h-9 px-4 text-[10px]"
            onClick={onCancel}
            disabled={loading}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`inline-flex h-9 items-center gap-2 rounded-[10px] px-4 text-[10px] font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-60 ${confirmTone}`}
            onClick={() => void onConfirm()}
            disabled={loading}
          >
            {loading && <LoaderCircle size={13} className="animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
