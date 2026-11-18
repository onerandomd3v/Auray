import type { Category } from "./types";

export function descendantCategoryIds(categories: Category[], categoryId: string): Set<string> {
  const descendants = new Set<string>();
  const pending = [categoryId];

  while (pending.length > 0) {
    const parentId = pending.pop()!;
    for (const child of categories) {
      if (child.parentId === parentId && !descendants.has(child.id)) {
        descendants.add(child.id);
        pending.push(child.id);
      }
    }
  }

  return descendants;
}

export function wouldCreateCategoryCycle(categories: Category[], categoryId: string, parentId: string | null): boolean {
  const visited = new Set<string>();
  let currentId = parentId;

  while (currentId !== null) {
    if (currentId === categoryId || visited.has(currentId)) return true;
    visited.add(currentId);
    currentId = categories.find((category) => category.id === currentId)?.parentId ?? null;
  }

  return false;
}
