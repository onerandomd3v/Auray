export type CheckoutCredentials = Readonly<{ session?: string; bffKey?: string; bffKeyId?: string }>;
export type CheckoutClientIpHeaders = Readonly<Record<string, string>>;
export function canonicalCheckoutClientIp(address: string): string | undefined;
export function parseCheckoutClientIpKeyRing(encoded: string | undefined, activeKeyId: string | undefined): { activeKeyId: string; keys: ReadonlyMap<string, Buffer> } | undefined;
export function checkoutClientIpSigningPayload(input: { keyId: string; address: string; issuedAt: string; idempotencyKey: string; bffKeyId?: string; bffKey?: string; customerSession?: string }): string;
export function signCheckoutClientIp(address: string | undefined, idempotencyKey: string, credentials: CheckoutCredentials, env?: NodeJS.ProcessEnv, nowSeconds?: number): CheckoutClientIpHeaders | undefined;
export function verifyCheckoutClientIpProof(headers: Record<string, string | string[] | undefined>, idempotencyKey: string, env: NodeJS.ProcessEnv, nowSeconds?: number): { present: boolean; valid: boolean; clientAddress?: string };
