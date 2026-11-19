import type { ReactNode } from "react";
import { ButtonLink, EmptyState } from "../ui";

/** Placeholder body for routes whose screens are built in later issues. */
export function ComingSoon({ title, children }: { title: string; eyebrow?: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-page px-5 sm:px-8 lg:px-12">
      <EmptyState
        className="py-32"
        headingLevel="h1"
        title={title}
        description={children ?? "This page isn't ready yet. You can still browse the collection."}
        action={
          <ButtonLink href="/shop" variant="secondary">
            Shop the collection
          </ButtonLink>
        }
      />
    </div>
  );
}
