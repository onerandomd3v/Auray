import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Module } from "@nestjs/common";
import { AppModule } from "../../src/app.module.js";
import { AdminCatalogueController } from "../../src/catalogue/catalogue.controller.js";
import { CatalogueService } from "../../src/catalogue/catalogue.service.js";
import { CatalogueOwnerGuard, CATALOGUE_OWNER_AUTHORIZER } from "../../src/catalogue/owner-auth.js";
import { createApiApplication } from "../../src/main.js";
import { AdminBffGuard } from "../../src/admin-auth/admin-bff.guard.js";
import { ProductMediaService } from "../../src/catalogue/product-media.service.js";

const writeCalls: string[] = [];

@Module({
  controllers: [AdminCatalogueController],
  providers: [
    {
      provide: CatalogueService,
      useValue: {
        adminProductStatus: (...args: unknown[]) => { writeCalls.push("adminProductStatus"); return args; },
        adminCategoryCreate: (...args: unknown[]) => { writeCalls.push("adminCategoryCreate"); return args; },
      },
    },
    CatalogueOwnerGuard,
    AdminBffGuard,
    { provide: ProductMediaService, useValue: {} },
    { provide: CATALOGUE_OWNER_AUTHORIZER, useValue: { authorize: async () => ({ ownerId: 1 }) } },
  ],
})
class CatalogueDtoValidationTestModule {}

test("product deletion attributes the initial fence to the verified catalogue owner", async () => {
  const calls: unknown[][] = [];
  const catalogue = {
    prepareProductDeletion: async (...args: unknown[]) => { calls.push(["prepare", ...args]); },
    finishProductDeletion: async (...args: unknown[]) => { calls.push(["finish", ...args]); },
  };
  const media = { deleteForProduct: async (...args: unknown[]) => { calls.push(["media", ...args]); } };
  const request = {};
  const ownerGuard = new CatalogueOwnerGuard({ authorize: async () => ({ ownerId: 1 }) } as never);
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as never;
  assert.equal(await ownerGuard.canActivate(context), true);

  const controller = new AdminCatalogueController(catalogue as never, media as never);
  await controller.deleteProduct("00000000-0000-4000-8000-000000000001", request);

  assert.deepEqual(calls, [
    ["prepare", "00000000-0000-4000-8000-000000000001", 1],
    ["media", "00000000-0000-4000-8000-000000000001"],
    ["finish", "00000000-0000-4000-8000-000000000001", 1],
  ]);
});

test("malformed public catalogue list parameters are rejected before database access", async () => {
  const catalogue = new CatalogueService(undefined);
  await assert.rejects(catalogue.productsPublic({ limit: "zero" }), (error: unknown) =>
    typeof error === "object" && error !== null && "getStatus" in error && (error as {getStatus():number}).getStatus() === 400);
});

test("admin DTO constraints and unknown-field rejection run with explicit expected types", async (context) => {
  const oldBffKeys = process.env.ADMIN_BFF_KEYS;
  process.env.ADMIN_BFF_KEYS = JSON.stringify({ current: Buffer.alloc(32, 4).toString("base64url") });
  context.after(() => { if (oldBffKeys === undefined) delete process.env.ADMIN_BFF_KEYS; else process.env.ADMIN_BFF_KEYS = oldBffKeys; });
  writeCalls.length = 0;
  const app = await createApiApplication(CatalogueDtoValidationTestModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => app.close());
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  const malformedStatus = await fetch(`${base}/admin/catalog/products/00000000-0000-4000-8000-000000000001/status`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-auray-bff-key-id": "current", "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS!).current },
    body: JSON.stringify({ status: 7 }),
  });
  assert.equal(malformedStatus.status, 422);
  assert.equal((await malformedStatus.json() as { code: string }).code, "VALIDATION_FAILED");

  const unknownField = await fetch(`${base}/admin/catalog/categories`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-auray-bff-key-id": "current", "x-auray-bff-key": JSON.parse(process.env.ADMIN_BFF_KEYS!).current },
    body: JSON.stringify({ name: "Valid name", slug: "valid-name", unexpected: true }),
  });
  assert.equal(unknownField.status, 422);
  assert.equal((await unknownField.json() as { code: string }).code, "VALIDATION_FAILED");
  assert.deepEqual(writeCalls, [], "invalid DTOs must be rejected before any service write method is called");
});

test("AppModule keeps health routes and denies every catalogue management path by default", async (context) => {
  const oldBffKeys = process.env.ADMIN_BFF_KEYS;
  delete process.env.ADMIN_BFF_KEYS;
  context.after(() => { if (oldBffKeys === undefined) delete process.env.ADMIN_BFF_KEYS; else process.env.ADMIN_BFF_KEYS = oldBffKeys; });
  const app = await createApiApplication(AppModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => app.close());
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const prefixedHealth = await fetch(`${base}/v1/health`);
  assert.equal(prefixedHealth.status, 404);
  const malformed = await fetch(`${base}/v1/catalog/products?limit=zero`);
  assert.equal(malformed.status, 400);

  const protectedPaths = [
    ["GET", "/v1/admin/auth/session"],
    ["POST", "/v1/admin/auth/login"],
    ["GET", "/v1/admin/catalog/categories"],
    ["POST", "/v1/admin/catalog/categories"],
    ["GET", "/v1/admin/catalog/categories/00000000-0000-4000-8000-000000000000"],
    ["PUT", "/v1/admin/catalog/categories/00000000-0000-4000-8000-000000000000"],
    ["GET", "/v1/admin/catalog/products"],
    ["POST", "/v1/admin/catalog/products"],
    ["GET", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000"],
    ["PUT", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000"],
    ["PATCH", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000/status"],
    ["DELETE", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000"],
    ["GET", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000/variants"],
    ["GET", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000/media"],
    ["POST", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000/media"],
    ["PUT", "/v1/admin/catalog/media/00000000-0000-4000-8000-000000000000"],
    ["DELETE", "/v1/admin/catalog/media/00000000-0000-4000-8000-000000000000"],
    ["POST", "/v1/admin/catalog/products/00000000-0000-4000-8000-000000000000/variants"],
    ["GET", "/v1/admin/catalog/variants/00000000-0000-4000-8000-000000000000"],
    ["PUT", "/v1/admin/catalog/variants/00000000-0000-4000-8000-000000000000"],
  ] as const;
  for (const [method, path] of protectedPaths) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-admin-id": "1",
        "x-owner": "true",
        "x-csrf-token": "forged",
      },
      body: method === "GET" ? undefined : JSON.stringify({ id: "1", isOwner: true, status: "published" }),
    });
    assert.equal(response.status, 401, `${method} ${path} must fail closed`);
    const problem = await response.json() as { code: string };
    assert.equal(problem.code, "UNAUTHORIZED");
  }

  for (const path of ["/v1/catalog/products?limit=zero","/v1/catalog/categories?unexpected=1"]) {
    assert.equal((await fetch(`${base}${path}`)).status,400);
  }

});
