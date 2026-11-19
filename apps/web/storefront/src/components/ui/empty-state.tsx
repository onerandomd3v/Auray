import type { ReactNode } from "react";
import { cx } from "./cx";
import { LogoMark } from "./logo-mark";

type EmptyStateProps = {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Use "h1" when the empty state is the whole page (404, placeholders). */
  headingLevel?: "h1" | "h2";
  className?: string;
};

/** Calm, centred message for empty lists, missing pages and finished flows. */
export function EmptyState({ title, description, action, headingLevel: Heading = "h2", className }: EmptyStateProps) {
  return (
    <div className={cx("mx-auto flex max-w-md flex-col items-center gap-5 px-6 py-24 text-center", className)}>
      <LogoMark className="h-6 w-7 text-olive" />
      <Heading className="font-display text-display-sm text-text">{title}</Heading>
      {description ? <div className="text-body text-text-muted">{description}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
