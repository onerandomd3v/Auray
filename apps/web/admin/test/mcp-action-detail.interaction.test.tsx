import assert from "node:assert/strict";
import test from "node:test";
import { McpActionDetailPage } from "../src/mcp/mcp-action-detail-page";
import { dom, testing } from "./interaction-test-setup";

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
    assert.equal(view.getByText("https://agent.example.test/mcp").textContent, "https://agent.example.test/mcp");
    assert.match(view.getByText(/Creates an unpublished product draft/).textContent ?? "", /manual.*Auray Admin/i);
    assert.equal(view.queryByText("private@example.test"), null);
    assert.deepEqual(requests.map((request) => request.method), ["GET"]);
    testing.fireEvent.change(view.getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(view.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    testing.fireEvent.click(view.getByRole("button", { name: "Approve exact action" }));
    await testing.waitFor(() => assert.ok(requests.some((request) => request.method === "POST" && request.path.endsWith("/decision"))));
    assert.equal(JSON.parse(requests.find((request) => request.method === "POST")?.body ?? "{}").decision, "approved");
  } finally {
    view.unmount();
    globalThis.fetch = originalFetch;
    if (previousCookie) Object.defineProperty(dom.window.document, "cookie", previousCookie);
    else delete (dom.window.document as unknown as { cookie?: string }).cookie;
  }
});
