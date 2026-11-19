import type { ReactNode } from "react";

type Block =
  | { kind: "heading"; depth: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] };

/** Render a deliberately small Markdown subset as React nodes; raw HTML and links stay inert text. */
export function PolicyMarkdownPreview({ content, className = "" }: { content: string; className?: string }) {
  return <div className={`policy-prose min-w-0 break-words ${className}`}>
    {parseBlocks(content).map((block, index) => {
      if (block.kind === "heading") {
        const Tag = (block.depth <= 2 ? "h2" : block.depth === 3 ? "h3" : "h4") as "h2" | "h3" | "h4";
        return <Tag key={`heading-${index}`} className="mb-3 mt-6 font-display font-normal text-title first:mt-0">{inline(block.text)}</Tag>;
      }
      if (block.kind === "list") {
        const Tag = block.ordered ? "ol" : "ul";
        return <Tag key={`list-${index}`} className={`mb-4 pl-6 ${block.ordered ? "list-decimal" : "list-disc"}`}>
          {block.items.map((item, itemIndex) => <li key={`${index}-${itemIndex}`} className="pl-1">{inline(item)}</li>)}
        </Tag>;
      }
      return <p key={`paragraph-${index}`} className="mb-4 whitespace-pre-wrap">{inline(block.text)}</p>;
    })}
  </div>;
}

function parseBlocks(content: string): Block[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") { index += 1; continue; }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", depth: heading[1]!.length, text: heading[2]! });
      index += 1;
      continue;
    }
    const list = /^\s*(?:([-*])|(\d+)\.)\s+(.+)$/.exec(line);
    if (list) {
      const ordered = Boolean(list[2]);
      const items: string[] = [];
      while (index < lines.length) {
        const item = /^\s*(?:([-*])|(\d+)\.)\s+(.+)$/.exec(lines[index] ?? "");
        if (!item || Boolean(item[2]) !== ordered) break;
        items.push(item[3]!);
        index += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const paragraph = [line.trim()];
    index += 1;
    while (index < lines.length && (lines[index] ?? "").trim() !== "" && !/^(?:#{1,6})\s+/.test(lines[index] ?? "") && !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[index] ?? "")) {
      paragraph.push((lines[index] ?? "").trim());
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
  }
  return blocks;
}

function inline(text: string): ReactNode[] {
  const pieces = text.split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g);
  return pieces.map((piece, index) => {
    if (piece.startsWith("**") && piece.endsWith("**")) return <strong key={index}>{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("*") && piece.endsWith("*")) return <em key={index}>{piece.slice(1, -1)}</em>;
    if (piece.startsWith("`") && piece.endsWith("`")) return <code key={index} className="break-all bg-surface-sunken px-1">{piece.slice(1, -1)}</code>;
    return piece;
  });
}
