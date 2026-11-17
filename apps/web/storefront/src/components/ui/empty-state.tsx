import type { ReactNode } from "react";
import { cx } from "./cx";
import { LogoMark } from "./logo-mark";

type EmptyStateProps = { title: string; description?: ReactNode; action?: ReactNode; className?: string };

/** Calm, centred message for empty lists, missing pages and finished flows. */
export function EmptyState({ title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cx("mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-16 text-center", className)}>
      <LogoMark className="h-8 w-9 text-olive" />
      <h2 className="font-display text-display-sm text-text">{title}</h2>
      {description ? <div className="text-body text-text-muted">{description}</div> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
