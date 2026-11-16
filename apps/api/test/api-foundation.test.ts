import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, Controller, Get, MethodNotAllowedException, Module, Post, Body } from "@nestjs/common";
import { IsEmail, IsInt, IsNotEmpty, IsString, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { createApiApplication } from "../src/main.js";
import { AppController } from "../src/app.controller.js";
import { DatabaseReadinessService, runReadinessQuery } from "../src/database/readiness.js";
import { formatRequestLog, safeRoute } from "../src/http/request-logging.middleware.js";
import { getOrCreateCorrelationId } from "../src/http/correlation-id.js";
import { validateEnvironment } from "../src/runtime-config.js";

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
    });
  }

  methodNotAllowed(): never {
    throw new MethodNotAllowedException();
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
Get("method-not-allowed")(FoundationController.prototype, "methodNotAllowed", Object.getOwnPropertyDescriptor(FoundationController.prototype, "methodNotAllowed")!);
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
    assert.equal(invalid.status, 400);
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
  assert.equal(unknownProperty.status, 400);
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
  assert.doesNotMatch(conflictBody, /customer data/);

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
  assert.deepEqual(validateEnvironment({}), { port: 4000 });
  assert.deepEqual(validateEnvironment({ PORT: "4400", NODE_ENV: "development" }), { port: 4400 });
  assert.throws(() => validateEnvironment({ PORT: "4abc" }), /PORT/);
  assert.throws(() => validateEnvironment({ PORT: "0" }), /PORT/);
  assert.throws(() => validateEnvironment({ NODE_ENV: "production" }), /DATABASE_URL/);
  assert.throws(() => validateEnvironment({ DATABASE_URL: "postgresql://user:secret@/" }));
  assert.deepEqual(validateEnvironment({ DATABASE_URL: "postgresql://user:secret@db.invalid/a", NODE_ENV: "production" }), {
    port: 4000,
    databaseUrl: "postgresql://user:secret@db.invalid/a",
  });
});
