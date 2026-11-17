import { cx } from "./cx";

/** Loading placeholder. Wrap groups in an element with aria-busy="true" and a visually hidden label. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        "animate-shimmer rounded-card bg-[linear-gradient(90deg,var(--color-surface-sunken)_0%,#fbf9e4_50%,var(--color-surface-sunken)_100%)] bg-[length:200%_100%]",
        className,
      )}
    />
  );
}
