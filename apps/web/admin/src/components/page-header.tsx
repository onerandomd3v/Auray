import type { ReactNode } from "react";

export function PageHeader({ eyebrow, title, description, actions, mobileActionsInline = false, showDivider = true }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode; mobileActionsInline?: boolean; showDivider?: boolean }) {
  return <header className={`mb-4 flex items-end justify-between gap-6 ${showDivider ? "border-b border-border pb-4" : "pb-0"} max-md:items-start ${mobileActionsInline ? "max-sm:flex-row max-sm:items-start" : "max-sm:flex-col max-sm:items-stretch"}`}>
    <div className="min-w-0">
      {eyebrow && <p className="m-0 eyebrow text-text-muted">{eyebrow}</p>}
      <h1 className="mt-2 mb-0 font-display text-display-sm font-normal leading-tight md:text-display-md">{title}</h1>
      {description && <p className="mt-2 mb-0 max-w-2xl text-small text-text-muted">{description}</p>}
    </div>
    {actions && <div className={`flex shrink-0 items-center gap-3 ${mobileActionsInline ? "max-sm:w-auto" : "max-sm:w-full max-sm:flex-col max-sm:items-stretch"}`}>{actions}</div>}
  </header>;
}
