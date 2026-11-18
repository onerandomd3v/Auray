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
        "m-auto w-[min(30rem,calc(100vw-2rem))] bg-surface p-0 text-text shadow-overlay backdrop:bg-wine/30 backdrop:backdrop-blur-[3px] open:animate-[fade-in_400ms_var(--ease-soft)_both]",
        className,
      )}
    >
      <div className="flex flex-col gap-5 p-8 sm:p-10">
        <div className="flex items-start justify-between gap-6">
          <h2 id={titleId} className="font-display text-title text-text">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-3 -mt-2 flex size-10 shrink-0 items-center justify-center text-text transition-opacity duration-300 hover:opacity-60"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
              <path d="m3 3 10 10m0-10L3 13" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
        </div>
        {description ? <div className="text-body text-text-muted">{description}</div> : null}
        {children}
      </div>
      {footer ? <div className="flex flex-col-reverse gap-3 px-8 pb-8 sm:flex-row sm:justify-end sm:px-10 sm:pb-10">{footer}</div> : null}
    </dialog>
  );
}
