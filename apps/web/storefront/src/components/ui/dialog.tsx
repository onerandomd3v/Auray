"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { cx } from "./cx";

type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
};

/**
 * Modal dialog on the native <dialog> element: focus is trapped and restored by the browser,
 * Esc closes it, and the page behind becomes inert. Keep dialogs for confirmations and short tasks.
 */
export function Dialog({ open, onClose, title, description, children, footer, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={titleId}
      className={cx(
        "m-auto w-[min(32rem,calc(100vw-2rem))] rounded-card border border-border bg-surface-raised p-0 text-text shadow-overlay backdrop:bg-wine/40 backdrop:backdrop-blur-[2px]",
        className,
      )}
    >
      <div className="flex flex-col gap-4 p-6 sm:p-8">
        <div className="flex items-start justify-between gap-6">
          <h2 id={titleId} className="font-display text-title text-text">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-1 flex size-10 shrink-0 items-center justify-center rounded-control text-text hover:bg-surface-sunken"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none">
              <path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        </div>
        {description ? <div className="text-body text-text-muted">{description}</div> : null}
        {children}
      </div>
      {footer ? <div className="flex flex-col-reverse gap-3 border-t border-border px-6 py-4 sm:flex-row sm:justify-end sm:px-8">{footer}</div> : null}
    </dialog>
  );
}
