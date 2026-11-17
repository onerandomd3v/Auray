import type { ReactNode } from "react";
import { cx } from "./cx";

type AlertTone = "info" | "success" | "warning" | "danger";

const tones: Record<AlertTone, string> = {
  info: "border-info-border bg-info-bg text-info before:bg-info",
  success: "border-success-border bg-success-bg text-success before:bg-success",
  warning: "border-warning-border bg-warning-bg text-warning before:bg-warning",
  danger: "border-danger-border bg-danger-bg text-danger before:bg-danger",
};

type AlertProps = { tone?: AlertTone; title?: string; children?: ReactNode; action?: ReactNode; className?: string };

/** Inline message. Danger alerts are announced immediately (role="alert"); the rest politely. */
export function Alert({ tone = "info", title, children, action, className }: AlertProps) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cx(
        "relative flex flex-col gap-3 overflow-hidden rounded-card border py-4 pl-6 pr-5 before:absolute before:inset-y-0 before:left-0 before:w-1 sm:flex-row sm:items-start sm:justify-between",
        tones[tone],
        className,
      )}
    >
      <div className="flex flex-col gap-1">
        {title ? <p className="text-body font-semibold">{title}</p> : null}
        {children ? <div className="text-small text-text">{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
