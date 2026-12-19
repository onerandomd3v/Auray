import "reflect-metadata";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { INestApplication, Type } from "@nestjs/common";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { ApiExceptionFilter } from "./http/api-exception.filter.js";
import { RequestLoggingMiddleware } from "./http/request-logging.middleware.js";
import { loadMcpRouteConfiguration, validateEnvironment } from "./runtime-config.js";
import { loadApiLocalEnv } from "./config/local-env.js";
import { McpService, type McpHttpApp } from "./mcp/mcp.service.js";

loadApiLocalEnv();

export async function createApiApplication(module: Type<unknown> = AppModule): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(module, { logger: ["error", "warn"], rawBody: true });
  const mcpRoutes = loadMcpRouteConfiguration(process.env);
  app.use((request: { path?: string; originalUrl?: string }, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    const requestPath = (request.path ?? request.originalUrl?.split("?", 1)[0] ?? "").toLowerCase();
    if (["/v1/customer/", "/customer/"].some((prefix) => requestPath.startsWith(prefix))) {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Pragma", "no-cache");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    }
    next();
  });
  // A 100,000-character policy draft can expand to 600 KB when JSON escapes controls.
  // Keep the larger bound on draft saves only; Nest retains rawBody for signed webhooks.
  app.useBodyParser("json", {
    limit: "640kb",
    type: (request: IncomingMessage) => request.method === "PUT" &&
      /^\/(?:v1\/)?admin\/policies\/draft(?:\?|$)/.test(request.url ?? "") &&
      request.headers["content-type"]?.startsWith("application/json") === true,
  });
  const skipStreamRoutes = (request: IncomingMessage): boolean => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const isMcp = mcpRoutes?.jsonParserExclusions.some((route) => pathname === route || pathname.startsWith(`${route}/`)) === true;
    return !isMcp && request.headers["content-type"]?.startsWith("application/json") === true;
  };
  app.useBodyParser("json", { type: skipStreamRoutes });
  app.use((request: { path?: string; originalUrl?: string }, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    const requestPath = request.path ?? request.originalUrl?.split("?", 1)[0] ?? "";
    if (requestPath.startsWith("/v1/admin/") || requestPath.startsWith("/admin/")) {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Referrer-Policy", "no-referrer");
    }
    next();
  });
  const requestLogging = new RequestLoggingMiddleware();
  app.use(requestLogging.use.bind(requestLogging));
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors) => ApiExceptionFilter.validationException(errors),
  }));
  app.useGlobalFilters(new ApiExceptionFilter());
  if (module === AppModule) {
    const exclude = ["health", "ready", ...(mcpRoutes ? ["mcp", "mcp/(.*)", mcpRoutes.resourceMetadataPath.slice(1), mcpRoutes.issuerPath.slice(1), `${mcpRoutes.issuerPath.slice(1)}/(.*)`, mcpRoutes.issuerMetadataPath.slice(1)] : [])];
    app.setGlobalPrefix("v1", { exclude });
    app.get(McpService).mount(app.getHttpAdapter().getInstance() as unknown as McpHttpApp);
  }
  app.enableShutdownHooks();
  return app;
}

async function bootstrap(): Promise<void> {
  const { port } = validateEnvironment(process.env);
  const app = await createApiApplication();
  // Localhost commonly resolves to ::1 on Windows; keep the existing IPv4 bind in production.
  const host = process.env.NODE_ENV === "production" ? "0.0.0.0" : "::";
  await app.listen(port, host);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void bootstrap().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "API startup failed.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
