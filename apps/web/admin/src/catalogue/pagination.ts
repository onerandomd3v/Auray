import type { ProductQuery, ProductStatus } from "./types";

export type ProductPagination = {
  cursor: string | null;
  history: Array<string | null>;
};

export class RequestSequence {
  #sequence = 0;

  begin(): number {
    this.#sequence += 1;
    return this.#sequence;
  }

  invalidate(): void {
    this.#sequence += 1;
  }

  isCurrent(sequence: number): boolean {
    return sequence === this.#sequence;
  }
}

export function resetAfterStatusMutation(query: ProductQuery, nextStatus: ProductStatus): ProductPagination | null {
  if (query.status && query.status !== nextStatus) return { cursor: null, history: [] };
  return null;
}
