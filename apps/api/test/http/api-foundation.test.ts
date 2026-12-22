import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { ConflictException, Controller, Get, MethodNotAllowedException, Module, Post, Body } from "@nestjs/common";
import { IsEmail, IsInt, IsNotEmpty, IsString, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { createApiApplication } from "../../src/main.js";
import { AppController } from "../../src/app.controller.js";
import { attachDatabasePoolErrorHandler, classifyDatabasePoolError, DatabaseReadinessService, runReadinessQuery } from "../../src/database/readiness.js";
import { formatRequestLog, safeRoute } from "../../src/http/request-logging.middleware.js";
import { getOrCreateCorrelationId } from "../../src/http/correlation-id.js";
import { validateEnvironment } from "../../src/runtime-config.js";

class NestedLineDto {
  label!: string;
}

class ExampleDto {
  email!: string;
  quantity!: number;
  lines!: NestedLineDto[];
}

class FoundationController {
  create(body: ExampleDto): ExampleDto {
    return body;
  }

  fail(): never {
    throw new Error("sensitive database URL postgresql://private-user:secret@db.example.invalid/auray");
  }

  conflict(): never {
    throw new ConflictException({
      code: "POLICY_VERSION_STALE",
      detail: "sensitive customer data",
      currentPolicy: { versionId: "350e8400-e29b-41d4-a716-446655440006", version: 4 },
      currentVersion: 5,
      fieldErrors: [
        { path: "items[0].variantId", code: "OUT_OF_STOCK", message: "not echoed" },
        { path: "items[9999999].variantId", code: "BAD_INDEX", message: "not echoed" },
        { path: "items[0]/private-token", code: "UNSAFE_PATH", message: "not echoed" },
      ],
    });
  }

  fulfilmentConflict(): never {
    throw new ConflictException({ code: "ORDER_VERSION_CONFLICT", currentVersion: "2026-11-19T10:00:00.123456Z" });
  }

  methodNotAllowed(): never {
    throw new MethodNotAllowedException();
  }

  parserTooLarge(): never {
    throw Object.assign(new Error("sensitive parser detail"), { status: 413, type: "entity.too.large" });
  }

  parserUnsupported(): never {
    throw Object.assign(new Error("sensitive parser detail"), { status: 415, type: "encoding.unsupported" });
  }
}

IsString()(NestedLineDto.prototype, "label");
IsNotEmpty()(NestedLineDto.prototype, "label");
IsEmail()(ExampleDto.prototype, "email");
IsInt()(ExampleDto.prototype, "quantity");
ValidateNested({ each: true })(ExampleDto.prototype, "lines");
Type(() => NestedLineDto)(ExampleDto.prototype, "lines");
const createDescriptor = Object.getOwnPropertyDescriptor(FoundationController.prototype, "create")!;
Post("example")(FoundationController.prototype, "create", createDescriptor);
Body()(FoundationController.prototype, "create", 0);
Reflect.defineMetadata("design:paramtypes", [ExampleDto], FoundationController.prototype, "create");
Get("failure")(FoundationController.prototype, "fail", Object.getOwnPropertyDescriptor(FoundationController.prototype, "fail")!);
Get("conflict")(FoundationController.prototype, "conflict", Object.getOwnPropertyDescriptor(FoundationController.prototype, "conflict")!);
Get("fulfilment-conflict")(FoundationController.prototype, "fulfilmentConflict", Object.getOwnPropertyDescriptor(FoundationController.prototype, "fulfilmentConflict")!);
Get("method-not-allowed")(FoundationController.prototype, "methodNotAllowed", Object.getOwnPropertyDescriptor(FoundationController.prototype, "methodNotAllowed")!);
Get("parser-too-large")(FoundationController.prototype, "parserTooLarge", Object.getOwnPropertyDescriptor(FoundationController.prototype, "parserTooLarge")!);
Get("parser-unsupported")(FoundationController.prototype, "parserUnsupported", Object.getOwnPropertyDescriptor(FoundationController.prototype, "parserUnsupported")!);
Controller()(FoundationController);

const databaseHealth = { ready: false };
class FoundationTestModule {}
Module({
  controllers: [AppController, FoundationController],
  providers: [{ provide: DatabaseReadinessService, useValue: { isReady: async () => databaseHealth.ready } }],
})(FoundationTestModule);

test("HTTP foundation validates DTOs, formats exceptions, preserves /health, and exposes bounded readiness", async (context) => {
  const app = await createApiApplication(FoundationTestModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => app.close());
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", service: "api" });

  const ready = await fetch(`${base}/ready`);
  assert.equal(ready.status, 503);
  const readyBody = await ready.text();
  assert.deepEqual(JSON.parse(readyBody), { status: "unavailable", service: "api" });
  assert.doesNotMatch(readyBody, /postgres|database|host/i);
  databaseHealth.ready = true;
  const readyWhenDatabaseAvailable = await fetch(`${base}/ready`);
  assert.equal(readyWhenDatabaseAvailable.status, 200);
  assert.deepEqual(await readyWhenDatabaseAvailable.json(), { status: "ok", service: "api" });
  databaseHealth.ready = false;

  const valid = await fetch(`${base}/example`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-correlation-id": "350e8400-e29b-41d4-a716-446655440005" },
    body: JSON.stringify({ email: "buyer@example.invalid", quantity: 2, lines: [{ label: "shirt" }] }),
  });
  assert.equal(valid.status, 201);
  assert.equal(valid.headers.get("x-correlation-id"), "350e8400-e29b-41d4-a716-446655440005");

  for (const body of [
    { quantity: 2, lines: [{ label: "shirt" }] },
    { email: "not-email", quantity: "2", lines: [{ label: "shirt" }] },
    { email: "buyer@example.invalid", quantity: 2, lines: [{ label: "" }] },
    { email: "buyer@example.invalid", quantity: 2, lines: [{ label: "shirt", extra: true }] },
    { email: "buyer@example.invalid", quantity: 2, lines: [{ label: "shirt" }], unexpected: true },
  ]) {
    const invalid = await fetch(`${base}/example`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(invalid.status, 422);
    const problem = await invalid.json() as { code: string; correlationId: string; fieldErrors: unknown[] };
    assert.equal(problem.code, "VALIDATION_FAILED");
    assert.match(invalid.headers.get("content-type") ?? "", /^application\/problem\+json/);
    assert.match(problem.correlationId, /^[0-9a-f-]{36}$/i);
    assert.ok(problem.fieldErrors.length > 0);
    assert.equal(invalid.headers.get("x-correlation-id"), problem.correlationId);
  }

  const unknownSecretName = "guest-order-bearer-secret-should-not-echo";
  const unknownProperty = await fetch(`${base}/example`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "buyer@example.invalid", quantity: 2, lines: [{ label: "shirt" }], [unknownSecretName]: true }),
  });
  const unknownPropertyBody = await unknownProperty.text();
  assert.equal(unknownProperty.status, 422);
  assert.match(unknownPropertyBody, /UNKNOWN_PROPERTY/);
  assert.match(unknownPropertyBody, /"path":"body"/);
  assert.doesNotMatch(unknownPropertyBody, new RegExp(unknownSecretName));

  const malformed = await fetch(`${base}/example`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json() as { code: string }).code, "MALFORMED_JSON");

  for (const [path, status, code] of [
    ["parser-too-large", 413, "PAYLOAD_TOO_LARGE"],
    ["parser-unsupported", 415, "UNSUPPORTED_MEDIA_TYPE"],
  ] as const) {
    const parserFailure = await fetch(`${base}/${path}`);
    assert.equal(parserFailure.status, status);
    const parserBody = await parserFailure.text();
    assert.match(parserBody, new RegExp(`\\"code\\":\\"${code}\\"`));
    assert.doesNotMatch(parserBody, /sensitive parser detail|stack|secret/i);
  }

  const unknown = await fetch(`${base}/unknown?email=private@example.invalid`);
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json() as { code: string }).code, "NOT_FOUND");

  const unsupportedMethod = await fetch(`${base}/example`, { method: "PATCH" });
  assert.equal(unsupportedMethod.status, 404);
  assert.equal((await unsupportedMethod.json() as { code: string }).code, "NOT_FOUND");

  const methodNotAllowed = await fetch(`${base}/method-not-allowed`);
  assert.equal(methodNotAllowed.status, 405);
  assert.equal((await methodNotAllowed.json() as { code: string }).code, "METHOD_NOT_ALLOWED");

  const conflict = await fetch(`${base}/conflict`);
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.text();
  assert.match(conflictBody, /POLICY_VERSION_STALE/);
  assert.match(conflictBody, /"currentPolicy":\{"versionId":"350e8400-e29b-41d4-a716-446655440006","version":4\}/);
  assert.match(conflictBody, /"currentVersion":5/);
  assert.match(conflictBody, /"path":"items\[0\]\.variantId","code":"OUT_OF_STOCK"/);
  assert.doesNotMatch(conflictBody, /9999999|private-token|UNSAFE_PATH/);
  assert.doesNotMatch(conflictBody, /customer data/);

  const fulfilmentConflict = await fetch(`${base}/fulfilment-conflict`);
  assert.equal(fulfilmentConflict.status, 409);
  assert.deepEqual(await fulfilmentConflict.json(), {
    type: "about:blank",
    title: "Conflict",
    status: 409,
    code: "ORDER_VERSION_CONFLICT",
    correlationId: (await fulfilmentConflict.headers.get("x-correlation-id")) ?? undefined,
    currentVersion: "2026-11-19T10:00:00.123456Z",
  });

  const internal = await fetch(`${base}/failure`);
  assert.equal(internal.status, 500);
  const internalBody = await internal.text();
  assert.match(internalBody, /INTERNAL_ERROR/);
  assert.doesNotMatch(internalBody, /sensitive|database URL|private-user|stack/i);
});

test("PostgreSQL readiness handles healthy, missing, failed, and slow pools", async () => {
  const healthy = new DatabaseReadinessService({ query: async () => ({ rows: [{ result: 1 }] }), end: async () => undefined } as never);
  const failed = new DatabaseReadinessService({ query: async () => { throw new Error("connection secret"); }, end: async () => undefined } as never);
  const missing = new DatabaseReadinessService(undefined);
  assert.equal(await healthy.isReady(), true);
  assert.equal(await failed.isReady(), false);
  assert.equal(await missing.isReady(), false);
  assert.equal(await runReadinessQuery(() => new Promise(() => undefined), 10), false);
});

test("background PostgreSQL pool errors are handled and classified without logging details", () => {
  const events = new EventEmitter();
  const reports: string[] = [];
  attachDatabasePoolErrorHandler(events as never, (errorClass) => reports.push(errorClass));
  assert.doesNotThrow(() => events.emit("error", Object.assign(new Error("postgresql://user:private-password@db.invalid/auray"), { code: "ECONNRESET" })));
  assert.deepEqual(reports, ["connection"]);
  assert.equal(classifyDatabasePoolError(Object.assign(new Error("query failure"), { code: "23505" })), "database");
  assert.equal(classifyDatabasePoolError(new Error("sensitive details")), "unknown");
});

test("request IDs accept valid UUIDs and replace invalid values", () => {
  const supplied = "350e8400-e29b-41d4-a716-446655440005";
  assert.equal(getOrCreateCorrelationId(supplied), supplied);
  assert.match(getOrCreateCorrelationId("user@example.invalid"), /^[0-9a-f-]{36}$/i);
});

test("structured request logs include safe route metadata and omit headers, query, and arbitrary paths", () => {
  assert.equal(safeRoute({ method: "GET", headers: {}, route: { path: "/orders/:id" }, baseUrl: "/private/actual-id" }), "/orders/:id");
  assert.equal(safeRoute({ method: "GET", headers: {}, baseUrl: "", route: undefined }), "<unmatched>");
  const line = formatRequestLog({ correlationId: "350e8400-e29b-41d4-a716-446655440005", method: "GET", route: "/orders/:id", status: 404, durationMs: 2, errorClass: "client" });
  assert.match(line, /correlationId/);
  assert.doesNotMatch(line, /Authorization|Cookie|token|email|query/);
});

test("environment configuration validates port and production database URL without printing values", () => {
  assert.deepEqual(validateEnvironment({}), { port: 4000, mcpEnabled: false });
  assert.deepEqual(validateEnvironment({ PORT: "4400", NODE_ENV: "development" }), { port: 4400, mcpEnabled: false });
  assert.throws(() => validateEnvironment({ PORT: "4abc" }), /PORT/);
  assert.throws(() => validateEnvironment({ PORT: "0" }), /PORT/);
  assert.throws(() => validateEnvironment({ NODE_ENV: "production" }), /DATABASE_URL/);
  assert.throws(() => validateEnvironment({ DATABASE_URL: "postgresql://user:secret@/" }));
  const testKeyring = JSON.stringify({ current: Buffer.alloc(32, 7).toString("base64url") });
  const checkoutIpKeyring = JSON.stringify({ current: Buffer.alloc(32, 8).toString("base64url") });
  assert.throws(() => validateEnvironment({ DATABASE_URL: "postgresql://user:secret@db.invalid/a", NODE_ENV: "production" }), /ADMIN_BFF_KEYS/);
  assert.deepEqual(validateEnvironment({
    DATABASE_URL: "postgresql://user:secret@db.invalid/a",
    NODE_ENV: "production",
    ADMIN_BFF_KEYS: testKeyring,
    ADMIN_AUTH_ENCRYPTION_KEYS: testKeyring,
    ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID: "current",
    ADMIN_AUTH_ORIGIN: "https://admin.example.invalid",
    CHECKOUT_CLIENT_IP_HMAC_KEYS: checkoutIpKeyring,
    CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID: "current",
  }), {
    port: 4000,
    databaseUrl: "postgresql://user:secret@db.invalid/a",
    mcpEnabled: false,
  });
});
