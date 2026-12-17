export type PendingAction = {
  id: string;
  capability: string;
  status: string;
  risk: string;
  authorizationBasis?: "integration_scope" | "integration_delegated" | "owner_verified";
  integrationName: string | null;
  oauthClientId: string;
  target: string;
  requiredScopes: string[];
  createdAt: string;
  expiresAt: string;
  arguments: Record<string, unknown> | null;
  expectedState: Record<string, unknown>;
};

export function actionFields(action: PendingAction): Array<[string, string]> {
  const fields: Array<[string, string]> = [];
  const flatten = (key: string, value: unknown): void => {
    const label = key.replaceAll(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
    if (action.capability === "update_business_settings" && ["businessName", "supportEmail", "supportPhone", "businessAddress", "whatsappUrl", "lowStockThreshold"].includes(key)) {
      fields.push([label, value === null ? "Clears existing value" : String(value)]);
    } else if (/email|phone|address|customerName|notes?/i.test(key)) {
      fields.push([label, "Hidden for privacy"]);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => flatten(`${key} ${index + 1}`, item));
    } else if (typeof value === "object" && value !== null) {
      for (const [childKey, childValue] of Object.entries(value)) flatten(`${key} ${childKey}`, childValue);
    } else if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      fields.push([label, String(value)]);
    }
  };
  for (const [key, value] of Object.entries(action.arguments ?? {})) flatten(key, value);
  for (const [key, value] of Object.entries(action.expectedState ?? {})) {
    if (key === "proposalCurrentState") flatten("Observed at proposal", value);
    else flatten(`Expected ${key}`, value);
  }
  fields.push(["Required permissions", action.requiredScopes.join(", ")]);
  return fields;
}

export function actionConsequence(action: PendingAction): string {
  switch (action.capability) {
    case "create_product_draft": return "Creates an unpublished product draft. Product images must still be uploaded manually through Auray Admin before publication.";
    case "update_product_content": return "Changes the listed product fields. Published-product, slug, or category changes can affect storefront visibility and routing.";
    case "set_product_status": return "Changes storefront availability by publishing, archiving, or returning the product to draft. Publication still requires a ready image and valid category.";
    case "create_category": return "Adds a category to the storefront catalogue. It does not publish products or upload images.";
    case "update_category": return "Changes catalogue taxonomy and may affect product categorization or category visibility.";
    case "create_variant": return "Adds a purchasable product option and its initial price. New variant stock starts at zero.";
    case "update_variant_details": return "Changes variant metadata, price, or activation. Price and activation changes affect future purchase availability.";
    case "adjust_variant_stock": return "Sets on-hand stock to the proposed quantity. Reserved units remain unchanged, and available stock is on-hand minus reserved.";
    case "transition_fulfilment": return "Advances the fulfilment state for an eligible paid order. It does not change product payment status.";
    case "create_delivery_quote": return "Creates an off-platform delivery quote. Delivery payment is separate from product payment.";
    case "update_delivery_quote_status": return "Changes the selected delivery quote state and may affect which quote is current for the order.";
    case "record_delivery_payment": return "Records an owner-entered delivery payment event. It does not verify or change Bachs product payment.";
    case "correct_order_customer_association": return "Changes the order's customer association while preserving its historical contact and purchase snapshots.";
    case "update_business_settings": return "Changes the public business contact or storefront settings shown to customers.";
    case "initiate_refund": return "Refund initiation is blocked until the approved financial policy and provider-intent safeguards are available.";
    default: return "Review the exact proposed fields and expected state before deciding.";
  }
}
