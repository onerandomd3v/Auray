export async function authorizeOwnerContent<T>(
  content: T,
  loadSession: () => Promise<unknown>,
  deny: () => never,
  environment = process.env.NODE_ENV,
): Promise<T> {
  if (environment !== "development" && !await loadSession()) return deny();
  return content;
}
