export function shouldConfirmUnsavedNavigation(dirty: boolean, currentHref: string, destinationHref: string): boolean {
  if (!dirty) return false;
  const current = new URL(currentHref);
  const destination = new URL(destinationHref, current);
  if (destination.origin !== current.origin) return false;
  return destination.pathname !== current.pathname || destination.search !== current.search;
}
