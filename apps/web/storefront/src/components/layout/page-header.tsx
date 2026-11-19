import type { ReactNode } from "react";
import { cx } from "../ui/cx";

type PageHeaderProps = {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  /** "center" for quiet pages (support, policies); "editorial" for listings: a large title left, notes right. */
  align?: "center" | "editorial";
  children?: ReactNode;
};

/** Page title block: small eyebrow, Poiret One title, one quiet line of description. */
export function PageHeader({ eyebrow, title, description, align = "center", children }: PageHeaderProps) {
  if (align === "editorial") {
    return (
      <div className="flex flex-col gap-3 pb-6 pt-8 sm:gap-6 sm:pb-10 sm:pt-20 lg:flex-row lg:items-end lg:justify-between lg:gap-16 lg:pb-14">
        <div className="flex flex-col gap-2 sm:gap-5">
          {eyebrow ? <p className="index text-text-muted">{eyebrow}</p> : null}
          <h1 className="font-display text-display-md text-text sm:text-display-lg md:text-display-xl">{title}</h1>
        </div>
        {description ? <div className="max-w-sm text-small text-text-muted sm:text-body lg:pb-2">{description}</div> : null}
        {children}
      </div>
    );
  }
  return (
    <div className={cx("flex flex-col items-center gap-4 pb-14 pt-16 text-center sm:pt-24")}>
      {eyebrow ? <p className="eyebrow text-text-muted">{eyebrow}</p> : null}
      <h1 className="font-display text-display-sm text-text md:text-display-md">{title}</h1>
      {description ? <div className="max-w-prose text-body text-text-muted">{description}</div> : null}
      {children}
    </div>
  );
}
