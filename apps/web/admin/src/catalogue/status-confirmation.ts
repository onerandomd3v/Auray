import type { ProductStatus } from "./types";

export type StatusConfirmation = {
  title: string;
  description: string;
  confirmLabel: string;
  tone: "primary" | "danger";
};

export const productStatusTransitions: Record<ProductStatus, ProductStatus> = {
  draft: "published",
  published: "archived",
  archived: "draft",
};

export const productStatusActionLabels: Record<ProductStatus, string> = {
  draft: "Publish",
  published: "Archive",
  archived: "Return to draft",
};

export function statusConfirmation(status: ProductStatus, productName: string): StatusConfirmation | null {
  if (status === "published") {
    return {
      title: `Publish ${productName}?`,
      description: "This product will become visible in the storefront.",
      confirmLabel: "Publish product",
      tone: "primary",
    };
  }
  if (status === "archived") {
    return {
      title: `Archive ${productName}?`,
      description: "This product will no longer be visible in the storefront.",
      confirmLabel: "Archive product",
      tone: "danger",
    };
  }
  return null;
}
