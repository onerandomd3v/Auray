import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { BachsPaymentGateway } from "../src/providers/bachs.adapter.js";
import { ProviderError } from "../src/providers/contracts.js";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(scriptDirectory, "../.env.local") });
loadEnv({ path: resolve(scriptDirectory, "../../../.env.local") });

async function verifyCheckout(): Promise<void> {
  const apiKey = process.env.BACHS_API_KEY;
  if (!apiKey?.startsWith("sk_sandbox_")) {
    throw new Error("A sandbox-prefixed BACHS_API_KEY is required in the repository-root .env.local.");
  }

  const verificationId = process.env.BACHS_SANDBOX_VERIFICATION_ID ?? randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(verificationId)) {
    throw new Error("BACHS_SANDBOX_VERIFICATION_ID must contain only letters, numbers, underscores, or hyphens.");
  }
  process.stdout.write(`verification_id=${verificationId}\n`);
  const gateway = new BachsPaymentGateway({ apiKey, environment: "sandbox" }, async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok) {
      process.stderr.write(`Bachs sandbox HTTP status=${response.status}.\n`);
      try {
        const payload: unknown = await response.clone().json();
        const fieldPaths = safeFieldPaths(payload);
        if (fieldPaths.length > 0) process.stderr.write(`Bachs sandbox response fields=${fieldPaths.join(",")}.\n`);
        if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
          const root = payload as Record<string, unknown>;
          if (typeof root.detail === "string") {
            const detail = root.detail.toLowerCase();
            const category = /email/.test(detail) ? "email" : /amount|price/.test(detail) ? "amount" :
              /currency/.test(detail) ? "currency" : /url|redirect/.test(detail) ? "redirect_url" :
              /reference/.test(detail) ? "reference" : /permission|scope/.test(detail) ? "permission" : "unspecified";
            process.stderr.write(`Bachs sandbox validation category=${category}.\n`);
            process.stderr.write(`Bachs sandbox validation detail=${sanitizeProviderDetail(root.detail)}\n`);
          }
          const error = typeof root.error === "object" && root.error !== null && !Array.isArray(root.error)
            ? root.error as Record<string, unknown>
            : undefined;
          const code = typeof root.error_code === "string" ? root.error_code : error?.code;
          if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) {
            process.stderr.write(`Bachs sandbox error code=${code}.\n`);
          }
          if (Array.isArray(root.errors)) {
            for (const item of root.errors) {
              if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
              const field = (item as Record<string, unknown>).field;
              if (typeof field === "string" && /^[A-Za-z0-9_.[\]-]{1,100}$/.test(field)) {
                process.stderr.write(`Bachs sandbox validation field=${field}.\n`);
              }
            }
          }
        }
      } catch {
        // Keep malformed or unrecognized provider response bodies private.
      }
    }
    return response;
  });
  const input = {
    orderReference: `AUR-COD386-${verificationId}`,
    amountKobo: 10000n,
    currency: "NGN" as const,
    customerEmail: `cod386-${verificationId}@example.com`,
    idempotencyKey: `cod386-sandbox-${verificationId}`,
    successUrl: "https://example.com/auray/sandbox-success",
    cancelUrl: "https://example.com/auray/sandbox-cancel",
    paymentMethodTypes: ["NGN_CARD" as const],
  };

  try {
    const checkout = await gateway.initiateCheckout(input);
    const checkoutUrl = new URL(checkout.checkoutUrl);
    if (checkoutUrl.protocol !== "https:") throw new Error("Bachs returned a non-HTTPS checkout URL.");

    let retryMatches: boolean | "provider-in-progress" | "inconclusive" = false;
    try {
      const retry = await gateway.initiateCheckout(input);
      retryMatches = retry.providerSessionId === checkout.providerSessionId;
    } catch (error) {
      if (error instanceof ProviderError && error.kind === "retryable") {
        retryMatches = error.code === "IDEMPOTENCY_IN_PROGRESS" ? "provider-in-progress" : "inconclusive";
      }
      else throw error;
    }

    const inquiry = await gateway.getPaymentStatus(checkout.providerSessionId);
    const checkoutUrlFile = process.env.AURAY_SANDBOX_CHECKOUT_URL_FILE;
    if (checkoutUrlFile) {
      const outputPath = resolve(checkoutUrlFile);
      const relativePath = relative(resolve(tmpdir()), outputPath);
      if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
        throw new Error("The local checkout URL file must be inside the system temporary directory.");
      }
      await writeFile(outputPath, checkout.checkoutUrl, { encoding: "utf8", flag: "wx", mode: 0o600 });
      process.stdout.write("checkout_url_saved_for_local_browser=true\n");
    }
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

function sanitizeProviderDetail(detail: string): string {
  return detail
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?:sk|whsec)_[A-Za-z0-9_-]+\b/g, "[credential]")
    .replace(/https?:\/\/\S+/g, "[url]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[identifier]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 200);
}

function safeFieldPaths(value: unknown): string[] {
  const paths: string[] = [];
  function visit(current: unknown, prefix: string, depth: number): void {
    if (depth > 3 || paths.length >= 24 || typeof current !== "object" || current === null) return;
    if (Array.isArray(current)) {
      current.slice(0, 5).forEach((item, index) => visit(item, `${prefix}[${index}]`, depth + 1));
      return;
    }
    for (const [key, child] of Object.entries(current)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,50}$/.test(key)) continue;
      const path = `${prefix}.${key}`;
      paths.push(path);
      visit(child, path, depth + 1);
    }
  }
  visit(value, "root", 0);
  return paths;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void verifyCheckout();
}
