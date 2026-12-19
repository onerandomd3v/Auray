export type CustomerCheckoutCredentials = Readonly<{
  session: string;
  bffKey: string;
  bffKeyId: string;
}>;

/** Customer credentials are accepted only when the matching request-bound IP proof exists. */
export function customerCredentialsForCheckout(
  credentials: CustomerCheckoutCredentials | undefined,
  clientIpProof: Record<string, string> | undefined,
): CustomerCheckoutCredentials | undefined {
  return clientIpProof ? credentials : undefined;
}
