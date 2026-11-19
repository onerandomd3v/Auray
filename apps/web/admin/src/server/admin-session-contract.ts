export type OwnerSession = Readonly<{ ownerId: 1; email: string }>;

/** Nest wraps session credentials in `data`; preserve and parse that public contract consistently. */
export function parseOwnerSessionPayload(payload: unknown): OwnerSession | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const data = (payload as Record<string, unknown>).data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const owner = data as Record<string, unknown>;
  return owner.ownerId === 1 && typeof owner.email === "string" ? { ownerId: 1, email: owner.email } : null;
}
