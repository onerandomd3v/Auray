import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./button";

export function Pagination({ page, busy, canPrevious, canNext, onPrevious, onNext, label = "Product pages" }: {
  page: number;
  busy: boolean;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  label?: string;
}) {
  return <nav className="flex items-center justify-center gap-4 py-6" aria-label={label}>
    <Button variant="secondary" className="px-3" disabled={!canPrevious || busy} onClick={onPrevious}>
      <ChevronLeft aria-hidden="true" size={16} /> <span>Previous</span>
    </Button>
    <span className="min-w-16 text-center text-caption text-text-muted" aria-live="polite">Page {page}</span>
    <Button variant="secondary" className="px-3" disabled={!canNext || busy} onClick={onNext}>
      <span>Next</span> <ChevronRight aria-hidden="true" size={16} />
    </Button>
  </nav>;
}
