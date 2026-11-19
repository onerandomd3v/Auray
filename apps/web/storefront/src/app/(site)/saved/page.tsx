import type { Metadata } from "next";
import { ComingSoon } from "../../../components/layout/coming-soon";

export const metadata: Metadata = { title: "Saved pieces", robots: { index: false } };

// Saved pieces (bookmark). Not in the approved PRD yet: needs a scope decision before it is built.
export default function SavedPage() {
  return <ComingSoon title="Saved pieces">Pieces you save will appear here.</ComingSoon>;
}
