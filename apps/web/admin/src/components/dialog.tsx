import { forwardRef, useEffect, useImperativeHandle, useRef, type DialogHTMLAttributes, type ReactNode } from "react";

type DialogProps = Omit<DialogHTMLAttributes<HTMLDialogElement>, "children" | "onCancel"> & {
  open: boolean;
  labelledBy: string;
  describedBy?: string;
  cancelDisabled?: boolean;
  onCancel: () => void;
  children: ReactNode;
};

export const Dialog = forwardRef<HTMLDialogElement, DialogProps>(function Dialog({ open, labelledBy, describedBy, cancelDisabled = false, onCancel, className = "", children, ...props }, forwardedRef) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useImperativeHandle(forwardedRef, () => dialogRef.current!, []);

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    if (open && !element.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      element.showModal();
    }
    if (!open && element.open) {
      element.close();
      const returnFocus = returnFocusRef.current;
      returnFocusRef.current = null;
      if (returnFocus?.isConnected) returnFocus.focus();
    }
  }, [open]);

  return <dialog ref={dialogRef} aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy} onCancel={(event) => {
    event.preventDefault();
    if (!cancelDisabled) onCancel();
  }} className={`fixed inset-0 m-auto max-h-[min(90vh,40rem)] w-[min(35rem,calc(100vw-2rem))] max-w-none overflow-y-auto border border-border bg-surface p-6 text-text backdrop:bg-wine/30 sm:p-8 ${className}`} {...props}>{children}</dialog>;
});
