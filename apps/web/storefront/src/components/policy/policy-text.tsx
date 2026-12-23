import type { ReactNode } from "react";
import { cx } from "../ui/cx";

/**
 * Renders published policy Markdown headings, paragraphs, lists, tables and **bold** text as React elements.
 * It never injects HTML, so policy text cannot run script.
 * `headingOffset` shifts heading levels to fit the page outline (e.g. 2 makes "#" an h3).
 * Headings get stable ids (see `policyOutline`) so a contents list can link to them.
 */
export function PolicyText({
  content,
  headingOffset = 1,
  size = "compact",
  className,
  skipDocumentTitle = false,
}: {
  content: string;
  headingOffset?: number;
  /** "compact" inside checkout; "page" for a standalone policy document. */
  size?: "compact" | "page";
  className?: string;
  skipDocumentTitle?: boolean;
}) {
  const blocks: ReactNode[] = [];
  const ids = new Map<string, number>();
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let skippedTitle = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      if (skipDocumentTitle && !skippedTitle && heading[1].length === 1) {
        skippedTitle = true;
        i++;
        continue;
      }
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
    if (i + 1 < lines.length && isTableDivider(lines[i + 1] ?? "")) {
      const headers = tableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|")) {
        rows.push(tableCells(lines[i] ?? ""));
        i++;
      }
      blocks.push(
        <div key={`table-${i}`} className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-small">
            <thead><tr>{headers.map((cell, index) => <th key={index} scope="col" className="border-b border-border px-3 py-2 font-semibold text-text">{inline(cell)}</th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{headers.map((_, columnIndex) => <td key={columnIndex} className="border-b border-border px-3 py-2 align-top">{inline(row[columnIndex] ?? "")}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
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
    while (i < lines.length && lines[i].trim() && !HEADING.test(lines[i]) && !LIST.test(lines[i]) && !(i + 1 < lines.length && isTableDivider(lines[i + 1] ?? ""))) {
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

function isTableDivider(line: string): boolean {
  const cells = tableCells(line);
  return cells.length > 1 && cells.every(isDividerCell);
}

function isDividerCell(cell: string): boolean {
  let start = cell.startsWith(":") ? 1 : 0;
  const end = cell.length - (cell.endsWith(":") ? 1 : 0);
  if (end - start < 3) return false;
  while (start < end) {
    if (cell[start] !== "-") return false;
    start += 1;
  }
  return true;
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|https:\/\/[^\s|]+)/g).map((part, n) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={n} className="font-semibold text-text">{part.slice(2, -2)}</strong>;
    if (part.startsWith("https://")) {
      const suffix = /[.,!?;:]+$/.exec(part)?.[0] ?? "";
      const url = suffix ? part.slice(0, -suffix.length) : part;
      return url.length > "https://".length
        ? <span key={n}><a href={url} target="_blank" rel="noreferrer" className="link-static break-all text-text">{url}</a>{suffix}</span>
        : part;
    }
    return part;
  });
}
