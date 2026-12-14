"use client";

import type { ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "./button";
import { Dialog } from "./dialog";

type ConfirmationDialogProps = {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  pending?: boolean;
  confirmDisabled?: boolean;
  tone?: "primary" | "danger";
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmationDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Continue editing",
  pending = false,
  confirmDisabled = false,
  tone = "primary",
  children,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  const titleId = `confirmation-title-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const descriptionId = `${titleId}-description`;

  return (
    <Dialog open={open} labelledBy={titleId} describedBy={descriptionId} cancelDisabled={pending} onCancel={onCancel} className="max-h-[min(90vh,32rem)] w-[min(34rem,calc(100vw-2rem))] shadow-overlay">
      <h2 id={titleId} className="font-display text-title font-normal">{title}</h2>
      <p id={descriptionId} className="mt-3 text-body leading-6 text-text-muted">{description}</p>
      {children}
      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="min-h-12 px-5 py-3" disabled={pending} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button variant={tone === "danger" ? "danger" : "primary"} className="min-h-12 px-5 py-3" disabled={pending || confirmDisabled} aria-busy={pending} onClick={onConfirm}>
          {pending && <LoaderCircle aria-hidden="true" className="animate-spin" size={16} />}
          {pending ? "Working…" : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
