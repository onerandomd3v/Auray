import type { ReactNode } from "react";
import { cx } from "./cx";
import { statusMaps, type StatusKind, type Tone } from "./status";

const tones: Record<Tone, string> = {
  neutral: "border-border bg-surface-sunken text-text",
  success: "border-success-border bg-success-bg text-success",
  warning: "border-warning-border bg-warning-bg text-warning",
  danger: "border-danger-border bg-danger-bg text-danger",
  info: "border-info-border bg-info-bg text-info",
  brand: "border-olive bg-olive text-ivory",
};

type BadgeProps = { tone?: Tone; children: ReactNode; dot?: boolean; className?: string };

/** Small status or metadata label. Colour is never the only signal: the text carries the meaning. */
export function Badge({ tone = "neutral", children, dot = true, className }: BadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-control border px-2.5 py-1 text-label font-semibold uppercase",
        tones[tone],
        className,
      )}
    >
      {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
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
