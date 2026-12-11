export class CatalogueError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 500,
  ) {
    super(message);
    this.name = "CatalogueError";
  }
}

export function isConflictError(error: unknown): boolean {
  if (error instanceof CatalogueError) return error.status === 409;
  if (typeof error !== "object" || error === null) return false;
  const value = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  return value.status === 409 || value.statusCode === 409 || value.response?.status === 409;
}

export function userMessage(error: unknown): string {
  if (error instanceof CatalogueError) {
    if (error.code === "ADMIN_INTEGRATION_UNAVAILABLE") {
      return "Catalogue changes are unavailable until the owner authentication service is connected.";
    }
    if (error.status === 409 && error.code === "SKU_CONFLICT") return "That SKU is already in use. Enter a different SKU and try again.";
    if (error.status === 409 && error.code === "VARIANT_OPTIONS_CONFLICT") return "A variant with this size and colour already exists for this product. Change the size or colour.";
    if (error.status === 409) return "This change conflicts with current catalogue data. Review the latest values and try again.";
    if (error.status === 401 || error.status === 403) return "Your owner session could not be verified. Sign in again before making changes.";
    return error.message;
  }
  return "We could not complete that request. Your entered values are still here; try again.";
}
