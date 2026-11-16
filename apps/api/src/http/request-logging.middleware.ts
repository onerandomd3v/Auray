import { getOrCreateCorrelationId } from "./correlation-id.js";

interface RequestLike {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  route?: { path?: string | string[] };
  baseUrl?: string;
  aurayCorrelationId?: string;
}

interface ResponseLike {
  statusCode: number;
  setHeader(name: string, value: string): void;
  on(event: "finish", listener: () => void): void;
}

export interface RequestLogEntry {
  correlationId: string;
  method: string;
  route: string;
  status: number;
  durationMs: number;
  errorClass?: "client" | "server";
}

export function safeRoute(request: RequestLike): string {
  const routePath = request.route?.path;
  if (typeof routePath !== "string") return "<unmatched>";
  return routePath.slice(0, 256);
}

export function formatRequestLog(entry: RequestLogEntry): string {
  return JSON.stringify(entry);
}

export class RequestLoggingMiddleware {
  use(request: RequestLike, response: ResponseLike, next: () => void): void {
    const suppliedId = request.headers["x-correlation-id"];
    const correlationId = getOrCreateCorrelationId(Array.isArray(suppliedId) ? suppliedId[0] : suppliedId);
    request.aurayCorrelationId = correlationId;
    response.setHeader("X-Correlation-ID", correlationId);

    const startedAt = performance.now();
    response.on("finish", () => {
      const entry: RequestLogEntry = {
        correlationId,
        method: request.method,
        route: safeRoute(request),
        status: response.statusCode,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        ...(response.statusCode >= 500 ? { errorClass: "server" as const } : response.statusCode >= 400 ? { errorClass: "client" as const } : {}),
      };
      process.stdout.write(`${formatRequestLog(entry)}\n`);
    });
    next();
  }
}
