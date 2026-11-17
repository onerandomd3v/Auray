import type { ReactNode } from "react";
import { cx } from "./cx";

type AlertTone = "info" | "success" | "warning" | "danger" | "quiet";

const tones: Record<AlertTone, string> = {
  info: "bg-info-bg text-info",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
  quiet: "border-y border-border text-text",
};

type AlertProps = { tone?: AlertTone; title?: string; children?: ReactNode; action?: ReactNode; className?: string };

/**
 * Inline message. Danger alerts are announced immediately (role="alert"); the rest politely.
 * `quiet` is for standing notices such as the delivery disclosure: hairlines, no fill.
 */
export function Alert({ tone = "info", title, children, action, className }: AlertProps) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cx("flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between", tone === "quiet" ? "py-5" : "px-5 py-4", tones[tone], className)}
    >
      <div className="flex flex-col gap-1">
        {title ? <p className="text-small font-semibold">{title}</p> : null}
        {children ? <div className={cx("text-small", tone === "quiet" ? "text-text-muted" : "text-text")}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
