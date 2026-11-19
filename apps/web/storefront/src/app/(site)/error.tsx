"use client";

import { Alert, Button } from "../../components/ui";

/** Recoverable error boundary for public pages. Never shows stack traces or internal details. */
export default function SiteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
      <Alert
        tone="danger"
        title="Something went wrong"
        action={
          <Button size="sm" variant="secondary" onClick={reset}>
            Try again
          </Button>
        }
      >
        We couldn&apos;t load this page just now. Please try again.
        {error.digest ? <span className="mt-2 block text-caption text-text-muted">Reference: {error.digest}</span> : null}
      </Alert>
    </div>
  );
}
