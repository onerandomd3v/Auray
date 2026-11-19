import type { ReactNode } from "react";
import { cx } from "./cx";
import { statusMaps, type StatusKind, type Tone } from "./status";

const tones: Record<Tone, string> = {
  neutral: "bg-surface-sunken text-text",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
  info: "bg-info-bg text-info",
  brand: "bg-olive text-ivory",
};

type BadgeProps = { tone?: Tone; children: ReactNode; className?: string };

/** Small pill status or metadata label. The text carries the meaning, never the colour alone. */
export function Badge({ tone = "neutral", children, className }: BadgeProps) {
  return <span className={cx("eyebrow inline-flex items-center whitespace-nowrap rounded-pill px-3 py-1.5", tones[tone], className)}>{children}</span>;
}

type StatusBadgeProps<K extends StatusKind> = { kind: K; value: keyof (typeof statusMaps)[K]; className?: string };

/** Badge for a contract status value (order, payment, fulfilment, delivery payment, availability). */
export function StatusBadge<K extends StatusKind>({ kind, value, className }: StatusBadgeProps<K>) {
  const entry = (statusMaps[kind] as Record<string, { label: string; tone: Tone }>)[value as string];
  if (!entry) return null;
  return (
    <Badge tone={entry.tone} className={className}>
      {entry.label}
    </Badge>
  );
}
