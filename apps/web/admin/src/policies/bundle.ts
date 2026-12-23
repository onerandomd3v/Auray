export const policyDocuments = [
  { slug: "terms-and-conditions", title: "Terms and Conditions", description: "How orders, payments and use of the Auray store work." },
  { slug: "returns-and-refund", title: "Returns and Refund Policy", description: "Returns, exchanges, cancellations and refunds." },
  { slug: "shipping-and-delivery", title: "Shipping and Delivery Policy", description: "Delivery destinations, estimates and arrangements." },
  { slug: "privacy", title: "Privacy Policy", description: "How Auray handles personal information." },
  { slug: "cookies", title: "Cookie Policy", description: "How the store uses cookies and browser storage." },
] as const;

export type PolicyDocumentSlug = typeof policyDocuments[number]["slug"];
export type PolicyDocument = { slug: PolicyDocumentSlug; content: string };
export type PolicyBundle = { format: "auray-policy-bundle/v1"; documents: PolicyDocument[] };

export function createEmptyPolicyBundle(): PolicyBundle {
  return { format: "auray-policy-bundle/v1", documents: policyDocuments.map(({ slug }) => ({ slug, content: "" })) };
}

/** Parses editor structure while allowing blank documents during an in-progress draft. */
export function parsePolicyBundleDraft(content: string): PolicyBundle | null {
  let value: unknown;
  try { value = JSON.parse(content); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.format !== "auray-policy-bundle/v1" || !Array.isArray(raw.documents) || raw.documents.length !== policyDocuments.length) return null;
  const allowed = new Set<string>(policyDocuments.map(({ slug }) => slug));
  const seen = new Set<string>();
  const documents: PolicyDocument[] = [];
  for (const candidate of raw.documents) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const entry = candidate as Record<string, unknown>;
    if (typeof entry.slug !== "string" || !allowed.has(entry.slug) || seen.has(entry.slug) || typeof entry.content !== "string") return null;
    seen.add(entry.slug);
    documents.push({ slug: entry.slug as PolicyDocumentSlug, content: entry.content });
  }
  return seen.size === policyDocuments.length ? { format: "auray-policy-bundle/v1", documents } : null;
}

export function serializePolicyBundleDraft(bundle: PolicyBundle): string {
  return JSON.stringify(bundle);
}

export function validatePolicyBundleDraft(content: string): string | null {
  const bundle = parsePolicyBundleDraft(content);
  if (!bundle) return "Start a new five-document policy bundle before saving or publishing this legacy single-document draft.";
  const blank = bundle.documents.find((document) => !document.content.trim());
  if (blank) return `Complete the ${policyDocuments.find(({ slug }) => slug === blank.slug)?.title ?? "policy"} before saving or publishing.`;
  if (bundle.documents.some((document) => document.content.includes("\0"))) return "Remove unsupported null characters from policy text.";
  return null;
}
