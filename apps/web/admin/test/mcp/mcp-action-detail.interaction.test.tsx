import assert from "node:assert/strict";
import test from "node:test";
import { McpActionDetailPage } from "../../src/mcp/mcp-action-detail-page";
import { actionFields } from "../../src/mcp/mcp-action-summary";
import { dom, testing } from "../support/interaction-test-setup";

const action = {
  id: "123e4567-e89b-12d3-a456-426614174000", capability: "create_product_draft", status: "pending", risk: "routine",
  integrationName: "Test integration", oauthClientId: "https://agent.example.test/mcp", target: "create_product_draft:new", requiredScopes: ["catalogue:write"],
  createdAt: "2026-12-17T10:00:00.000Z", expiresAt: "2026-12-17T10:15:00.000Z", digest: "a".repeat(64),
  arguments: { name: "Linen set", supportEmail: "private@example.test" }, expectedState: { expectedRevision: 3 },
  outcome: null, safeResult: null, safeFailureCode: null,
};

test("action detail GET is read-only and only explicit approval submits a decision", async () => {
  const originalFetch = globalThis.fetch;
  const previousCookie = Object.getOwnPropertyDescriptor(dom.window.document, "cookie");
  Object.defineProperty(dom.window.document, "cookie", { configurable: true, get: () => "__Host-auray-admin-csrf=csrf-token" });
  const requests: Array<{ method: string; path: string; body?: string }> = [];
  globalThis.fetch = async (input, init) => {
    const method = String(init?.method ?? "GET");
    requests.push({ method, path: String(input), ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    return new Response(JSON.stringify({ data: action }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpActionDetailPage actionId={action.id} />);
  try {
    await view.findByRole("heading", { name: "create product draft" });
    assert.equal(view.getByText("Linen set").textContent, "Linen set");
    assert.equal(view.queryByText("https://agent.example.test/mcp"), null, "business summary is primary and raw OAuth identifiers stay out of the action view");
    assert.match(view.getByText(/Creates an unpublished product draft/).textContent ?? "", /manual.*Auray Admin/i);
    assert.equal(view.queryByText("private@example.test"), null);
    assert.deepEqual(requests.map((request) => request.method), ["GET"]);
    testing.fireEvent.change(view.getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(view.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Approve exact request" }));
    await testing.waitFor(() => assert.ok(requests.some((request) => request.method === "POST" && request.path.endsWith("/decision"))));
    assert.equal(JSON.parse(requests.find((request) => request.method === "POST")?.body ?? "{}").decision, "approved");
  } finally {
    view.unmount();
    globalThis.fetch = originalFetch;
    if (previousCookie) Object.defineProperty(dom.window.document, "cookie", previousCookie);
    else delete (dom.window.document as unknown as { cookie?: string }).cookie;
  }
});

test("owner review shows exact public business settings and labels null values as clears", () => {
  const fields = actionFields({ ...action, capability: "update_business_settings", arguments: {
    businessName: "Auray", supportEmail: "help@example.test", supportPhone: null,
    businessAddress: "18 Market Road", whatsappUrl: null, lowStockThreshold: 8,
  } });
  assert.deepEqual(fields.slice(0, 6), [
    ["business Name", "Auray"], ["support Email", "help@example.test"], ["support Phone", "Clears existing value"],
    ["business Address", "18 Market Road"], ["whatsapp Url", "Clears existing value"], ["low Stock Threshold", "8"],
  ]);
  assert.deepEqual(actionFields({ ...action, capability: "update_product_content", arguments: { supportEmail: "private@example.test" } })[0], ["support Email", "Hidden for privacy"]);
});

test("expired decision response remains authoritative when refresh fails", async () => {
  const originalFetch = globalThis.fetch;
  const previousCookie = Object.getOwnPropertyDescriptor(dom.window.document, "cookie");
  Object.defineProperty(dom.window.document, "cookie", { configurable: true, get: () => "__Host-auray-admin-csrf=csrf-token" });
  let getCount = 0;
  globalThis.fetch = async (input, init) => {
    if ((init?.method ?? "GET") === "POST") return new Response(JSON.stringify({ data: { ...action, status: "expired" } }), { status: 200, headers: { "content-type": "application/json" } });
    getCount += 1;
    if (getCount > 1) throw new Error("refresh unavailable");
    return new Response(JSON.stringify({ data: action }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpActionDetailPage actionId={action.id} />);
  try {
    await view.findByRole("heading", { name: "create product draft" });
    testing.fireEvent.change(view.getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(view.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Approve exact request" }));
    await view.findByText("The action expired before the decision was recorded.");
    assert.ok(view.getByText("expired"));
    assert.equal(view.queryByText(/Action approved/), null);
  } finally {
    view.unmount(); globalThis.fetch = originalFetch;
    if (previousCookie) Object.defineProperty(dom.window.document, "cookie", previousCookie);
    else delete (dom.window.document as unknown as { cookie?: string }).cookie;
  }
});
