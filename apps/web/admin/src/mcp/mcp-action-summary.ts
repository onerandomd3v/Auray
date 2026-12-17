export type PendingAction = {
  id: string;
  capability: string;
  status: string;
  risk: string;
  integrationName: string | null;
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
    if (/email|phone|address|customerName|notes?/i.test(key)) {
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
  for (const [key, value] of Object.entries(action.expectedState ?? {})) flatten(`Expected ${key}`, value);
  fields.push(["Required permissions", action.requiredScopes.join(", ")]);
  return fields;
}
