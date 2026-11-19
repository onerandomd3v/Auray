import type { ReactNode } from "react";
import { cx } from "../ui/cx";

type PageHeaderProps = {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  align?: "center" | "start";
  children?: ReactNode;
};

/** Page title block: small eyebrow, Poiret One title, one quiet line of description. */
export function PageHeader({ eyebrow, title, description, align = "center", children }: PageHeaderProps) {
  return (
    <div className={cx("flex flex-col gap-4 pb-14 pt-16 sm:pt-24", align === "center" ? "items-center text-center" : "items-start")}>
      {eyebrow ? <p className="eyebrow text-text-muted">{eyebrow}</p> : null}
      <h1 className="font-display text-display-sm text-text md:text-display-md">{title}</h1>
      {description ? <div className="max-w-prose text-body text-text-muted">{description}</div> : null}
      {children}
    </div>
  );
}
