import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { BachsPaymentGateway } from "../src/providers/bachs.adapter.js";
import { ProviderError } from "../src/providers/contracts.js";

loadEnv({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env.local") });

async function verifyCheckout(): Promise<void> {
  const apiKey = process.env.BACHS_API_KEY;
  if (!apiKey?.startsWith("sk_sandbox_")) {
    throw new Error("A sandbox-prefixed BACHS_API_KEY is required in the repository-root .env.local.");
  }

  const verificationId = randomUUID();
  const gateway = new BachsPaymentGateway({ apiKey, environment: "sandbox" });
  const input = {
    orderReference: `AUR-COD386-${verificationId}`,
    amountKobo: 1000n,
    currency: "NGN" as const,
    customerEmail: `cod386-${verificationId}@example.invalid`,
    idempotencyKey: `cod386-sandbox-${verificationId}`,
    successUrl: "https://example.com/auray/sandbox-success",
    cancelUrl: "https://example.com/auray/sandbox-cancel",
  };

  try {
    const checkout = await gateway.initiateCheckout(input);
    const checkoutUrl = new URL(checkout.checkoutUrl);
    if (checkoutUrl.protocol !== "https:") throw new Error("Bachs returned a non-HTTPS checkout URL.");

    let retryMatches: boolean | "provider-in-progress" = false;
    try {
      const retry = await gateway.initiateCheckout(input);
      retryMatches = retry.providerSessionId === checkout.providerSessionId;
    } catch (error) {
      if (error instanceof ProviderError && error.kind === "retryable") retryMatches = "provider-in-progress";
      else throw error;
    }

    const inquiry = await gateway.getPaymentStatus(checkout.providerSessionId);
    process.stdout.write(`checkout_session_id=${checkout.providerSessionId}\n`);
    process.stdout.write(`checkout_url_scheme=${checkoutUrl.protocol}\n`);
    process.stdout.write(`checkout_url_host=${checkoutUrl.host}\n`);
    process.stdout.write(`checkout_expires_at=${checkout.expiresAt?.toISOString() ?? "not_returned"}\n`);
    process.stdout.write(`checkout_status=${checkout.status}\n`);
    process.stdout.write(`retry_same_session=${retryMatches}\n`);
    process.stdout.write(`inquiry_status=${inquiry.status}\n`);
    process.stdout.write(`inquiry_session_matches=${inquiry.providerSessionId === checkout.providerSessionId}\n`);
    process.stdout.write("payment_settled=false\n");
  } catch (error) {
    if (error instanceof ProviderError) {
      process.stderr.write(`Bachs sandbox verification failed (${error.kind}).\n`);
    } else if (error instanceof Error && error.message === "Bachs returned a non-HTTPS checkout URL.") {
      process.stderr.write(`${error.message}\n`);
    } else {
      process.stderr.write("Bachs sandbox verification failed; response details were suppressed.\n");
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void verifyCheckout();
}
