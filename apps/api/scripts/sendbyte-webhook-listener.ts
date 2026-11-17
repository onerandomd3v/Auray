import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { createLocalSendByteWebhookServer } from "../src/providers/local-sendbyte-webhook-server.js";
import { SendByteEmailSender } from "../src/providers/sendbyte.adapter.js";

loadEnv({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../.env.local"), override: true });

const webhookSecret = process.env.SENDBYTE_WEBHOOK_SECRET;
if (!webhookSecret) {
  process.stderr.write("SENDBYTE_WEBHOOK_SECRET is required in apps/api/.env.local.\n");
  process.exitCode = 1;
} else {
  const port = Number(process.env.SENDBYTE_WEBHOOK_PORT ?? "4179");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.stderr.write("SENDBYTE_WEBHOOK_PORT must be a valid TCP port.\n");
    process.exitCode = 1;
  } else {
    const sender = new SendByteEmailSender(undefined, webhookSecret);
    const server = createLocalSendByteWebhookServer(sender);
    server.on("request", (_request, response) => {
      response.once("finish", () => {
        if (response.statusCode === 200) {
          process.stdout.write("Verified SendByte webhook delivery acknowledged.\n");
        }
      });
    });
    server.on("error", () => {
      process.stderr.write("The local SendByte webhook receiver could not start. Check whether its port is already in use.\n");
      process.exitCode = 1;
    });
    server.listen(port, "127.0.0.1", () => {
      process.stdout.write(`SendByte verification receiver listening at http://127.0.0.1:${port}/webhooks/sendbyte\n`);
      process.stdout.write("This receiver verifies and acknowledges events only; it does not process or persist them.\n");
    });
    const stop = () => server.close(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
}
