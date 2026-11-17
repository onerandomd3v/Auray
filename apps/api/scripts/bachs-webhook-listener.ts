import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config as loadEnv } from "dotenv";
import { BachsPaymentGateway } from "../src/providers/bachs.adapter.js";
import { createLocalBachsWebhookServer } from "../src/providers/local-bachs-webhook-server.js";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(scriptDirectory, "../.env.local") });
loadEnv({ path: resolve(scriptDirectory, "../../../.env.local") });

const port = Number(process.env.BACHS_LOCAL_WEBHOOK_PORT ?? "4179");

async function start(): Promise<void> {
  const webhookSecret = process.env.BACHS_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("BACHS_WEBHOOK_SECRET is required. Set the signing secret from the active Bachs CLI session in the local environment.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("BACHS_LOCAL_WEBHOOK_PORT must be a valid TCP port.");
  }

  const gateway = new BachsPaymentGateway({ webhookSecret });
  const server = createLocalBachsWebhookServer(gateway);
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolveListen);
  });
  process.stdout.write(`Local Bachs verification receiver: http://127.0.0.1:${port}/webhooks/bachs\n`);
  process.stdout.write("Verified events are reported only; this listener does not update orders or inventory.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void start().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Local Bachs receiver failed to start."}\n`);
    process.exitCode = 1;
  });
}
