import { ButtonLink, EmptyState } from "../ui";

export function NotFoundContent() {
  return (
    <div className="mx-auto max-w-page px-5 sm:px-8 lg:px-12">
      <EmptyState
        className="py-32"
        headingLevel="h1"
        title="This page has moved on"
        description="It may have been renamed, or the piece may no longer be available."
        action={
          <ButtonLink href="/shop" variant="secondary">
            Back to the shop
          </ButtonLink>
        }
      />
    </div>
  );
}
