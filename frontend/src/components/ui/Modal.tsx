'use client';

import { useEffect, useId } from 'react';
import { X } from 'lucide-react';

export type ModalSize = 'sm' | 'md' | 'lg';

const sizeClasses: Record<ModalSize, string> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[480px]',
  lg: 'max-w-[560px]',
};

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  iconTone = 'bg-wash text-iris',
  size = 'md',
  role = 'dialog',
  closeOnBackdrop = true,
  disableClose = false,
  showCloseButton = true,
  zIndexClass = 'z-[60]',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  iconTone?: string;
  size?: ModalSize;
  role?: 'dialog' | 'alertdialog';
  closeOnBackdrop?: boolean;
  disableClose?: boolean;
  showCloseButton?: boolean;
  zIndexClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !disableClose) onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [disableClose, onClose, open]);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center bg-midnight/45 p-4 backdrop-blur-[3px]`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && closeOnBackdrop && !disableClose) {
          onClose();
        }
      }}
    >
      <section
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? descriptionId : undefined}
        className={`surface-shadow flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-[22px] border border-[#e4ebe6] bg-white ${sizeClasses[size]}`}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-6 py-5 sm:px-7">
          <div className="flex min-w-0 items-start gap-3">
            {icon && (
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconTone}`}
              >
                {icon}
              </span>
            )}
            <div className="min-w-0 pt-0.5">
              <h2
                id={titleId}
                className="truncate text-[17px] font-semibold tracking-[-.02em] text-ink"
              >
                {title}
              </h2>
              {subtitle && (
                <p id={descriptionId} className="mt-1 text-[12px] leading-5 text-muted">
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          {showCloseButton && (
            <button
              type="button"
              onClick={onClose}
              disabled={disableClose}
              aria-label="Close"
              className="shrink-0 rounded-lg p-2 text-[#8d9991] transition hover:bg-[#f1f4f2] hover:text-ink disabled:opacity-50"
            >
              <X size={16} />
            </button>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-5 sm:px-7">{children}</div>

        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-mist/60 px-6 py-4 sm:px-7">
            {footer}
          </footer>
        )}
      </section>
    </div>
  );
}
