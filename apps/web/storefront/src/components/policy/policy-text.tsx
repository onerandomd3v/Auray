import type { ReactNode } from "react";
import { cx } from "../ui/cx";

/**
 * Renders the published policy text (a small Markdown subset: headings, paragraphs, bullet and numbered
 * lists, **bold**). It builds React elements only and never injects HTML, so policy text cannot run script.
 * `headingOffset` shifts heading levels to fit the page outline (e.g. 2 makes "#" an h3).
 */
export function PolicyText({ content, headingOffset = 1, className }: { content: string; headingOffset?: number; className?: string }) {
  const blocks: ReactNode[] = [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + headingOffset, 6);
      const Tag = `h${level}` as "h2";
      blocks.push(
        <Tag key={i} className={cx("text-text", level <= 2 ? "font-display text-title" : "pt-2 text-small font-semibold")}>
          {inline(heading[2])}
        </Tag>,
      );
      i++;
      continue;
    }
    const listMatch = /^\s*([-*]|\d+\.)\s+/.exec(line);
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[1]);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""));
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
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s+/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    blocks.push(<p key={i}>{inline(para.join(" "))}</p>);
  }
  return <div className={cx("flex flex-col gap-3 text-small text-text-muted", className)}>{blocks}</div>;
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
