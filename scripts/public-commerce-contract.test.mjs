import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const spec = JSON.parse(readFileSync("docs/api/public-commerce.openapi.json", "utf8"));
const fixtures = JSON.parse(readFileSync("docs/fixtures/public-commerce.json", "utf8"));

function resolvePointer(pointer) {
  assert.ok(pointer.startsWith("#/"), `only local JSON pointers are allowed: ${pointer}`);
  return pointer.slice(2).split("/").map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((value, key) => {
      assert.ok(value && Object.hasOwn(value, key), `unresolved OpenAPI ref: ${pointer}`);
      return value[key];
    }, spec);
}

function collectRefs(value, refs = []) {
  if (Array.isArray(value)) value.forEach((item) => collectRefs(item, refs));
  else if (value && typeof value === "object") {
    if (typeof value.$ref === "string") refs.push(value.$ref);
    Object.values(value).forEach((item) => collectRefs(item, refs));
  }
  return refs;
}

function operation(path, method) {
  return spec.paths[path]?.[method];
}

function assertSchema(value, schema, context) {
  if (schema.$ref) return assertSchema(value, resolvePointer(schema.$ref), context);
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((candidate) => {
      try { assertSchema(value, candidate, context); return true; } catch { return false; }
    });
    assert.equal(matches.length, 1, `${context} must match exactly one oneOf schema`);
    return;
  }
  if (schema.const !== undefined) assert.equal(value, schema.const, `${context} const`);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${context} enum`);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (schema.type) {
    const typeMatches = types.some((type) => type === "null" ? value === null : type === "array" ? Array.isArray(value) :
      type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value) :
        type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" : typeof value === type);
    assert.ok(typeMatches, `${context} expected ${types.join(" | ")}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined) assert.ok(value >= schema.minimum, `${context} minimum`);
    if (schema.maximum !== undefined) assert.ok(value <= schema.maximum, `${context} maximum`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined) assert.ok(value.length >= schema.minLength, `${context} minLength`);
    if (schema.maxLength !== undefined) assert.ok(value.length <= schema.maxLength, `${context} maxLength`);
    if (schema.pattern) assert.match(value, new RegExp(schema.pattern), `${context} pattern`);
    if (schema.format === "uuid") assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, `${context} uuid`);
    if (schema.format === "email") assert.match(value, /^[^\s@]+@[^\s@]+\.[^\s@]+$/, `${context} email`);
    if (schema.format === "date-time") {
      assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/, `${context} date-time`);
      assert.ok(Number.isFinite(Date.parse(value)), `${context} date-time parse`);
    }
    if (schema.format === "uri") assert.doesNotThrow(() => new URL(value), `${context} uri`);
    if (schema.format === "uri-reference") {
      if (value !== "about:blank") assert.doesNotThrow(() => new URL(value, "https://example.invalid"), `${context} uri-reference`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined) assert.ok(value.length >= schema.minItems, `${context} minItems`);
    if (schema.maxItems !== undefined) assert.ok(value.length <= schema.maxItems, `${context} maxItems`);
    if (schema.items) value.forEach((item, index) => assertSchema(item, schema.items, `${context}[${index}]`));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) assert.ok(Object.hasOwn(value, key), `${context}.${key} is required`);
    if (schema.minProperties !== undefined) assert.ok(Object.keys(value).length >= schema.minProperties, `${context} minProperties`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) assert.ok(Object.hasOwn(schema.properties ?? {}, key), `${context}.${key} is not declared`);
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) assertSchema(value[key], childSchema, `${context}.${key}`);
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) assertSchema(child, schema.additionalProperties, `${context}.${key}`);
      }
    }
  }
}

function examplesFor(content) {
  return Object.values(content?.examples ?? {}).map((example) => example.$ref ? resolvePointer(example.$ref) : example);
}

test("OpenAPI is 3.1, all local references resolve, and operation IDs are unique", () => {
  assert.equal(spec.openapi, "3.1.0");
  for (const ref of collectRefs(spec)) resolvePointer(ref);
  const ids = Object.values(spec.paths).flatMap((path) => Object.values(path))
    .filter((entry) => entry && typeof entry === "object" && entry.operationId)
    .map((entry) => entry.operationId);
  assert.equal(new Set(ids).size, ids.length);
});

test("customer order operations document the complete BFF transport and claim throttling contract", () => {
  const readOperations = [operation("/customer/orders", "get"), operation("/customer/orders/{orderReference}", "get")];
  const claimOperation = operation("/customer/orders/{orderReference}/claim", "post");
  for (const customerOperation of [...readOperations, claimOperation]) {
    assert.ok(customerOperation.security.some((entry) => entry.CustomerBffTransport && entry.CustomerSession),
      "customer order access requires the BFF transport credential and customer session");
    const parameters = customerOperation.parameters.map((parameter) => parameter.$ref ? resolvePointer(parameter.$ref) : parameter);
    for (const name of ["X-Customer-BFF-Key-Id", "X-Auray-Client-IP", "X-Auray-Client-IP-Signature"]) {
      assert.ok(parameters.some((parameter) => parameter.name === name && parameter.in === "header" && parameter.required), `${name} must be documented as required`);
    }
  }
  const claimParameters = claimOperation.parameters.map((parameter) => parameter.$ref ? resolvePointer(parameter.$ref) : parameter);
  assert.ok(claimParameters.some((parameter) => parameter.name === "Origin" && parameter.in === "header" && parameter.required),
    "claim requires the configured Storefront Origin");
  assert.ok(claimOperation.responses["429"].headers["Retry-After"], "claim throttling returns Retry-After");
});

test("path operations declare valid Response Objects and supported status keys", () => {
  const responseFields = new Set(["description", "headers", "content", "links", "$ref", "summary"]);
  for (const [path, pathItem] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(pathItem)) {
      if (!op || typeof op !== "object" || !op.operationId) continue;
      assert.ok(op.responses && Object.keys(op.responses).length > 0, `${method.toUpperCase()} ${path} must declare responses`);
      for (const [status, responseOrRef] of Object.entries(op.responses)) {
        assert.ok(status === "default" || /^([1-5][0-9]{2})$/.test(status), `${method.toUpperCase()} ${path} has invalid response status ${status}`);
        const response = responseOrRef.$ref ? responseOrRef : responseOrRef;
        const allowed = response.$ref ? new Set(["$ref", "summary", "description"]) : responseFields;
        for (const key of Object.keys(response)) assert.ok(allowed.has(key), `${method.toUpperCase()} ${path} ${status} has unsupported Response Object field ${key}`);
      }
    }
  }
});

test("all OpenAPI request and response examples conform to their declared schemas", () => {
  for (const [path, pathItem] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(pathItem)) {
      if (!op || typeof op !== "object" || !op.operationId) continue;
      const requestContent = op.requestBody?.content?.["application/json"];
      for (const example of examplesFor(requestContent)) {
        assertSchema(example.value, requestContent.schema, `${method.toUpperCase()} ${path} request example`);
      }
      for (const [status, responseRef] of Object.entries(op.responses ?? {})) {
        const response = responseRef.$ref ? resolvePointer(responseRef.$ref) : responseRef;
        const media = status === "default" ? undefined : response.content?.["application/json"] ?? response.content?.["application/problem+json"];
        if (!media?.schema) continue;
        for (const example of examplesFor(media)) {
          assertSchema(example.value, media.schema, `${method.toUpperCase()} ${path} ${status} example`);
        }
      }
    }
  }
});

test("standalone fixture bundle mirrors and validates the OpenAPI examples", () => {
  const cases = [
    [fixtures.catalogue.categoryPage, "CategoryPage", "CategoryPage"],
    [fixtures.catalogue.productPage, "ProductPage", "ProductPage"],
    [fixtures.catalogue.emptyPage, "EmptyProductPage", "ProductPage"],
    [fixtures.catalogue.productDetail, "ProductDetail", "ProductEnvelope"],
    [fixtures.policy.current, "CurrentPolicy", "PolicyEnvelope"],
    [fixtures.policy.staleError, "PolicyStale", "Problem"],
    [fixtures.checkout.previewRequest, "CartRequest", "CartRequest"],
    [fixtures.checkout.preview, "Preview", "PreviewEnvelope"],
    [fixtures.checkout.request, "CheckoutRequest", "CheckoutRequest"],
    [fixtures.checkout.created, "CheckoutCreated", "CheckoutCreatedEnvelope"],
    [fixtures.checkout.replay, "CheckoutReplay", "CheckoutReplayEnvelope"],
    [fixtures.checkout.availabilityChanged, "AvailabilityChanged", "Problem"],
    [fixtures.checkout.validationError, "ValidationError", "Problem"],
    [fixtures.checkout.inProgressError, "CheckoutInProgress", "Problem"],
    [fixtures.guestOrders.paymentPending, "GuestOrderPending", "GuestOrderEnvelope"],
    [fixtures.guestOrders.paidButOfflineDeliveryUnpaid, "GuestOrderPaid", "GuestOrderEnvelope"],
    [fixtures.guestOrders.paymentFailed, "GuestOrderPaymentFailed", "GuestOrderEnvelope"],
    [fixtures.guestOrders.privateNotFound, "PrivateNotFound", "Problem"],
  ];
  for (const [fixture, exampleName, schemaName] of cases) {
    assert.deepEqual(fixture, spec.components.examples[exampleName].value, `${exampleName} fixture must mirror its OpenAPI example`);
    assertSchema(fixture, { $ref: `#/components/schemas/${schemaName}` }, `${exampleName} fixture`);
  }
});

test("public routes cover browse, checkout, scoped payment, webhook ingress, and private read", () => {
  assert.deepEqual(spec.security, [{ GuestOrderToken: [] }]);
  for (const [path, method] of [
    ["/catalog/categories", "get"], ["/catalog/products", "get"], ["/catalog/products/{slug}", "get"],
    ["/checkouts/preview", "post"], ["/policies/current", "get"], ["/checkouts", "post"], ["/webhooks/bachs", "post"],
  ]) {
    const op = operation(path, method);
    assert.ok(op?.operationId, `${method.toUpperCase()} ${path}`);
    assert.deepEqual(op.security, [{}], `${method.toUpperCase()} ${path} is explicitly public`);
  }
  const privateOrder = operation("/guest/orders/{orderReference}", "get");
  assert.ok(privateOrder?.operationId);
  assert.deepEqual(privateOrder.security, [{ GuestOrderToken: [] }]);
  const payment = operation("/guest/orders/{orderReference}/payment", "post");
  assert.ok(payment?.operationId);
  assert.deepEqual(payment.security, [{ PaymentInitiationToken: [] }]);
  assert.notDeepEqual(payment.security, privateOrder.security, "payment initiation requires a separate scoped bearer");
});

test("checkout accepts no client-controlled money, inventory, payment, or provider state", () => {
  const request = spec.components.schemas.CheckoutRequest;
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(Object.keys(request.properties).sort(), ["acceptedPolicyVersionId", "customer", "items", "policyAccepted"].sort());
  assert.equal(request.properties.policyAccepted.const, true);
  const cartLine = spec.components.schemas.CartLine.properties;
  assert.deepEqual(Object.keys(cartLine).sort(), ["quantity", "variantId"]);
  assert.match(operation("/checkouts", "post").description, /Creates an unpaid product order/);
  assert.match(operation("/guest/orders\/{orderReference}\/payment", "post").description, /does not advertise unverified international methods/);
});

test("checkout WhatsApp schema accepts supported national input with an explicit phone region", () => {
  const details = spec.components.schemas.GuestDetails;
  const whatsapp = details.properties.whatsapp;
  const phoneRegion = details.properties.phoneRegion;
  assertSchema("0803 123 4567", whatsapp, "GuestDetails.whatsapp");
  assertSchema("NG", phoneRegion, "GuestDetails.phoneRegion");
  assert.equal(whatsapp.minLength, 5);
  assert.equal(whatsapp.maxLength, 40);
  assert.match(whatsapp.description, /stores a normalized E\.164 value/);
});

test("checkout token is one-time; idempotent replay contains only order reference and recovery", () => {
  const checkout = operation("/checkouts", "post");
  assert.ok(checkout.parameters.some((parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey"));
  assert.ok(checkout.responses["201"]);
  assert.ok(checkout.responses["200"]);
  assert.ok(checkout.responses["409"]);
  assert.equal(checkout.responses["201"].headers["Cache-Control"].schema.const, "no-store");
  assert.equal(checkout.responses["201"].headers["Referrer-Policy"].schema.const, "no-referrer");
  assert.match(spec.components.schemas.CheckoutData.properties.guestAccessToken.description, /fragment/);
  assert.match(checkout.description, /\/receipt\/<orderReference>#guestAccessToken=/);
  assert.match(spec.components.schemas.CheckoutData.properties.orderReference.description, /does not authorize access/);
  assert.match(checkout.description, /never appears in a URL path or query/);
  assert.match(spec.components.schemas.CheckoutData.properties.paymentInitiationToken.description, /24-hour/);
  assert.ok(spec.components.securitySchemes.PaymentInitiationToken);
  const replay = spec.components.schemas.CheckoutReplayEnvelope.properties.data;
  assert.equal(spec.components.schemas.CheckoutReplayEnvelope.additionalProperties, false);
  assert.deepEqual(Object.keys(replay.properties).sort(), ["orderReference", "recovery"]);
  assert.equal(replay.additionalProperties, false);
  assert.equal(replay.properties.recovery.properties.method.const, "support");
  assert.equal(operation("/checkouts", "post").responses["409"].$ref, "#/components/responses/Conflict");
  assert.deepEqual(Object.keys(fixtures.checkout.replay.data).sort(), ["orderReference", "recovery"]);
  const leakedReplayFixture = { ...fixtures.checkout.replay, guestAccessToken: "fixture-only-must-not-be-returned" };
  assert.throws(() => assertSchema(leakedReplayFixture, { $ref: "#/components/schemas/CheckoutReplayEnvelope" }, "replay with leaked token"));
  assert.equal(fixtures.checkout.inProgressError.code, "CHECKOUT_ALREADY_IN_PROGRESS");
});

test("private order access is read-only, bearer-protected, uniform 404 and no-store", () => {
  const get = operation("/guest/orders/{orderReference}", "get");
  assert.equal(get.security[0].GuestOrderToken.length, 0);
  assert.ok(get.responses["404"].$ref.includes("PrivateNotFound"));
  assert.ok(get.responses["200"].headers["Cache-Control"]);
  assert.ok(get.responses["200"].headers["Referrer-Policy"]);
  const rateLimit = resolvePointer(get.responses["429"].$ref);
  assert.equal(rateLimit.headers["Cache-Control"].schema.const, "no-store");
  assert.equal(rateLimit.headers["Referrer-Policy"].schema.const, "no-referrer");
  for (const status of ["404", "500"]) {
    const response = resolvePointer(get.responses[status].$ref);
    assert.equal(response.headers["Cache-Control"].schema.const, "no-store");
    assert.equal(response.headers["Referrer-Policy"].schema.const, "no-referrer");
  }
  assert.equal(fixtures.guestOrders.privateNotFound.code, "GUEST_ORDER_NOT_FOUND");
});

test("payment, offline delivery payment, fulfilment and order states remain distinct", () => {
  const order = spec.components.schemas.GuestOrder.properties;
  assert.deepEqual(order.productPayment.$ref, "#/components/schemas/PaymentStatus");
  assert.ok(order.deliveryPayment.oneOf);
  assert.deepEqual(order.fulfilmentStatus.enum, ["unfulfilled", "processing", "dispatched", "delivered", "returned"]);
  assert.ok(order.orderStatus.enum.includes("paid"));
  assert.ok(order.productPayment.$ref !== "#/components/schemas/OrderStatus");
  assert.equal(fixtures.guestOrders.paymentFailed.data.productPayment.status, "failed");
  assert.equal(fixtures.guestOrders.paidButOfflineDeliveryUnpaid.data.productPayment.status, "succeeded");
  assert.equal(fixtures.guestOrders.paidButOfflineDeliveryUnpaid.data.deliveryPayment.status, "unpaid");
  assert.equal(fixtures.guestOrders.paidButOfflineDeliveryUnpaid.data.fulfilmentStatus, "processing");
});

test("fixtures use safe integer NGN kobo and contain no private operational fields", () => {
  const serialized = JSON.stringify(fixtures);
  assert.match(fixtures.notice, /Synthetic/);
  assert.doesNotMatch(serialized, /providerReference|webhook|conversionBasis|passwordHash|providerPayload|internalId/);
  assert.doesNotMatch(JSON.stringify(fixtures.guestOrders), /email|phone|deliveryAddress|provider/);
  assert.doesNotMatch(JSON.stringify(spec), /availableQuantity|onHand|reserved|paymentAttemptId|providerReference/);
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    if (Object.hasOwn(value, "amountKobo")) {
      assert.ok(Number.isSafeInteger(value.amountKobo));
      assert.ok(value.amountKobo >= 0);
      assert.equal(value.currency, "NGN");
    }
    Object.values(value).forEach(visit);
  };
  visit(fixtures);
});

test("API responses consistently document correlation IDs and private cache controls", () => {
  assert.ok(spec.components.parameters.CorrelationId);
  assert.ok(spec.components.headers.CorrelationId);
  const privateResponse = operation("/guest/orders/{orderReference}", "get").responses["200"];
  assert.ok(privateResponse.headers["Cache-Control"]);
});

test("catalogue ordering is explicit and deterministic", () => {
  const products = operation("/catalog/products", "get");
  const sort = products.parameters.find((parameter) => parameter.name === "sort");
  assert.deepEqual(sort.schema.enum, ["relevance", "newest", "price_asc", "price_desc", "name_asc"]);
  assert.match(sort.description, /newest/);
  assert.match(operation("/catalog/categories", "get").description, /slug ascending/);
});
