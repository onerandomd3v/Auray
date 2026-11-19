import type { ReactNode } from "react";

export function DataTable({ caption, children }: { caption: string; children: ReactNode }) {
  return <div className="w-full overflow-visible">
    <table className="w-full border-collapse text-left">
      <caption className="sr-only">{caption}</caption>
      {children}
    </table>
  </div>;
}
