import type { ReactNode } from "react";
import { cx } from "../ui/cx";

/**
 * Renders the published policy text (a small Markdown subset: headings, paragraphs, bullet and numbered
 * lists, **bold**). It builds React elements only and never injects HTML, so policy text cannot run script.
 * `headingOffset` shifts heading levels to fit the page outline (e.g. 2 makes "#" an h3).
 * Headings get stable ids (see `policyOutline`) so a contents list can link to them.
 */
export function PolicyText({
  content,
  headingOffset = 1,
  size = "compact",
  className,
}: {
  content: string;
  headingOffset?: number;
  /** "compact" inside checkout; "page" for the standalone Business Policies page. */
  size?: "compact" | "page";
  className?: string;
}) {
  const blocks: ReactNode[] = [];
  const ids = new Map<string, number>();
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + headingOffset, 6);
      const Tag = `h${level}` as "h2";
      const id = headingId(heading[2], ids);
      const major = heading[1].length <= 2;
      blocks.push(
        <Tag
          key={i}
          id={size === "page" ? id : undefined}
          className={cx(
            "scroll-mt-32 text-text",
            size === "page"
              ? major
                ? "pt-6 font-display text-title first:pt-0 md:text-display-sm"
                : "pt-2 text-body font-semibold"
              : major
                ? "font-display text-title"
                : "pt-2 text-small font-semibold",
          )}
        >
          {inline(heading[2])}
        </Tag>,
      );
      i++;
      continue;
    }
    if (LIST.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && LIST.test(lines[i])) {
        items.push(lines[i].replace(LIST, ""));
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={i} className={cx("flex flex-col gap-1.5 pl-5", ordered ? "list-decimal" : "list-disc")}>
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </List>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !LIST.test(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push(<p key={i}>{inline(para.join(" "))}</p>);
  }
  return (
    <div className={cx("flex flex-col text-text-muted", size === "page" ? "gap-4 text-body-lg font-light" : "gap-3 text-small", className)}>
      {blocks}
    </div>
  );
}

const HEADING = /^(#{1,4})\s+(.*)$/;
const LIST = /^\s*([-*]|\d+\.)\s+/;

/**
 * Section headings for an "On this page" list: the ## headings, or the # headings when there are none
 * (so a document title is not listed as a section). Ids match PolicyText's.
 */
export function policyOutline(content: string): Array<{ id: string; text: string }> {
  const ids = new Map<string, number>();
  const found: Array<{ id: string; text: string; level: number }> = [];
  for (const line of content.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = HEADING.exec(line);
    if (!heading) continue;
    const id = headingId(heading[2], ids);
    if (heading[1].length <= 2) found.push({ id, text: heading[2].replace(/\*\*/g, ""), level: heading[1].length });
  }
  const sections = found.some((h) => h.level === 2) ? found.filter((h) => h.level === 2) : found;
  return sections.map(({ id, text }) => ({ id, text }));
}

function headingId(text: string, seen: Map<string, number>): string {
  const base =
    "policy-" +
    (text
      .toLowerCase()
      .replace(/\*\*/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "section");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n ? `${base}-${n + 1}` : base;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, n) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={n} className="font-semibold text-text">
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    ),
  );
}
