import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { PaymentGateway } from "./contracts.js";

const MAX_WEBHOOK_BYTES = 1024 * 1024;
const WEBHOOK_PATH = "/webhooks/bachs";

export function createLocalBachsWebhookServer(gateway: Pick<PaymentGateway, "verifyWebhook" | "normalizePaymentEvent">): Server {
  return createServer((request, response) => {
    void handleRequest(request, response, gateway).catch(() => {
      sendJson(response, 500, { error: "Local webhook verification failed." });
    });
  });
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  gateway: Pick<PaymentGateway, "verifyWebhook" | "normalizePaymentEvent">,
): Promise<void> {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (request.method !== "POST" || path !== WEBHOOK_PATH) {
    sendJson(response, 404, { error: "Not found." });
    request.resume();
    return;
  }

  let rawBody: Buffer;
  try {
    rawBody = await readRawBody(request);
  } catch (error) {
    sendJson(response, error instanceof PayloadTooLargeError ? 413 : 400, { error: "Invalid webhook request." });
    return;
  }

  const signature = request.headers["x-bachs-signature-v2"];
  if (!gateway.verifyWebhook(rawBody, typeof signature === "string" ? signature : undefined)) {
    sendJson(response, 401, { error: "Invalid webhook signature." });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    sendJson(response, 400, { error: "Invalid webhook payload." });
    return;
  }

  const event = gateway.normalizePaymentEvent(payload);
  if (!event.eventId || event.type === "unknown") {
    sendJson(response, 400, { error: "Invalid webhook payload." });
    return;
  }

  sendJson(response, 200, {
    received: true,
    verified: true,
    processed: false,
    eventId: event.eventId,
    type: event.type,
    status: event.status,
  });
}

async function readRawBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let tooLarge = false;
  const iterator = request.iterator({ destroyOnReturn: false });
  for (;;) {
    const { value: chunk, done } = await iterator.next();
    if (done) break;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (tooLarge) continue;
    if (totalBytes > MAX_WEBHOOK_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(buffer);
  }
  if (tooLarge) throw new PayloadTooLargeError();
  return Buffer.concat(chunks, totalBytes);
}

function sendJson(response: ServerResponse, status: number, body: Record<string, unknown>): void {
  if (response.headersSent || response.destroyed) return;
  const serialized = JSON.stringify(body);
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(serialized),
    "content-type": "application/json; charset=utf-8",
  });
  response.end(serialized);
}

class PayloadTooLargeError extends Error {}
