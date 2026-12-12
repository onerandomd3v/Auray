import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CircleCheck, Info } from "lucide-react";

type AlertTone = "danger" | "success" | "info";
type BadgeTone = "success" | "neutral" | "warning" | "danger";

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  const classes: Record<BadgeTone, string> = {
    success: "border-success-border bg-success-bg text-success",
    neutral: "border-border-strong bg-surface-sunken text-text",
    warning: "border-warning-border bg-warning-bg text-warning",
    danger: "border-danger-border bg-danger-bg text-danger",
  };
  return <span className={`inline-flex min-h-7 items-center border px-2 eyebrow ${classes[tone]}`}>{children}</span>;
}

export function Alert({ tone = "danger", title, children, action }: { tone?: AlertTone; title: string; children?: ReactNode; action?: ReactNode }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    setVisible(true);
    if (tone !== "success") return;
    const timeout = window.setTimeout(() => setVisible(false), 5_000);
    return () => window.clearTimeout(timeout);
  }, [tone, title, children]);

  if (!visible) return null;

  const toneClasses: Record<AlertTone, string> = {
    danger: "border-danger-border bg-danger-bg text-danger",
    success: "border-success-border bg-success-bg text-success",
    info: "border-info-border bg-info-bg text-text",
  };
  const Icon = tone === "danger" ? AlertTriangle : tone === "success" ? CircleCheck : Info;
  return <section className={`my-4 flex items-start justify-between gap-4 border p-4 ${toneClasses[tone]} max-sm:flex-col`} role={tone === "danger" ? "alert" : "status"}>
    <div className="flex min-w-0 items-start gap-3">
      <Icon aria-hidden="true" className="mt-0.5 shrink-0" size={18} />
      <div><strong>{title}</strong>{children && <div className="mt-1 text-body">{children}</div>}</div>
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </section>;
}

export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <section className="grid justify-items-start gap-2 border-y border-border py-10" aria-labelledby="empty-state-title">
    <h2 id="empty-state-title" className="m-0 font-display text-title font-normal">{title}</h2>
    <div className="max-w-prose text-body text-text-muted">{children}</div>
    {action && <div className="mt-2">{action}</div>}
  </section>;
}

export function LoadingSkeleton({ label }: { label: string }) {
  return <div className="grid gap-3 py-8" role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    <div className="animate-pulse space-y-3" aria-hidden="true">
      <span className="block h-4 w-2/5 bg-surface-sunken" />
      <span className="block h-4 w-full bg-surface-sunken" />
      <span className="block h-4 w-4/5 bg-surface-sunken" />
    </div>
  </div>;
}

export const Feedback = Alert;
export const LoadingState = LoadingSkeleton;
