import assert from "node:assert/strict";
import test from "node:test";
import { McpConsentPage } from "../../src/mcp/mcp-consent-page";
import { McpManagementPage } from "../../src/mcp/mcp-management-page";
import { dom, testing } from "../support/interaction-test-setup";

const state = {
  deploymentEnabled: true, endpointConfigured: true, endpoint: "https://api.example.test/mcp", issuer: "https://api.example.test/oauth",
  ownerAccessEnabled: false, externalWritesEnabled: false, writeGateEnabled: false, writeDeploymentConfigured: true, supportedProtocolVersion: "2026-07-28", cimdEnabled: false, dcrEnabled: false,
};

function installCsrfCookie(): () => void {
  const previous = Object.getOwnPropertyDescriptor(dom.window.document, "cookie");
  Object.defineProperty(dom.window.document, "cookie", { configurable: true, get: () => "__Host-auray-admin-csrf=csrf-token" });
  return () => { if (previous) Object.defineProperty(dom.window.document, "cookie", previous); else delete (dom.window.document as unknown as { cookie?: string }).cookie; };
}

test("MCP management access and client registration buttons submit their forms", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  const restoreCookie = installCsrfCookie();
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const payload = path.endsWith("/state") ? { data: state } : path.endsWith("/integrations") && method === "GET" ? { data: [] } : path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    const access = await view.findByRole("button", { name: "Enable access" });
    assert.equal(access.getAttribute("type"), "submit");
    testing.fireEvent.change(view.container.querySelector("#mcp-password")!, { target: { value: "owner-password" } });
    testing.fireEvent.change(view.container.querySelector("#mcp-code")!, { target: { value: "123456" } });
    await testing.act(async () => { testing.fireEvent.submit(access.closest("form")!); });
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/access") && request.method === "PATCH")));

    testing.fireEvent.change(view.getByLabelText(/Client ID/), { target: { value: "https://agent.example.test/client" } });
    testing.fireEvent.change(view.getByLabelText(/Display name/), { target: { value: "Test agent" } });
    testing.fireEvent.change(view.getByLabelText(/Redirect URIs/), { target: { value: "https://agent.example.test/callback" } });
    const register = view.getByRole("button", { name: "Register client" });
    assert.equal(register.getAttribute("type"), "submit");
    await testing.act(async () => { testing.fireEvent.submit(register.closest("form")!); });
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/integrations") && request.method === "POST")));

    testing.fireEvent.change(view.container.querySelector("#mcp-write-password")!, { target: { value: "fresh-owner-password" } });
    testing.fireEvent.change(view.container.querySelector("#mcp-write-code")!, { target: { value: "654321" } });
    const writes = view.getByRole("button", { name: "Enable business writes" });
    assert.equal(writes.getAttribute("type"), "submit");
    await testing.act(async () => { testing.fireEvent.submit(writes.closest("form")!); });
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/writes") && request.method === "PATCH" && request.body?.includes('"enabled":true'))));
  } finally {
    view.unmount();
    globalThis.fetch = originalFetch;
    restoreCookie();
  }
});

test("MCP consent approve submits and deny remains a non-submitting action", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; body?: string }> = [];
  let holdDecision = false;
  const restoreCookie = installCsrfCookie();
  globalThis.fetch = async (_input, init) => {
    const method = String(init?.method ?? "GET");
    if (method === "GET") return new Response(JSON.stringify({ data: {
      interactionId: "abcdefghijklmnop", clientName: "Test agent", requestedScopes: ["mcp:diagnostic"], availableScopes: ["mcp:diagnostic"], expiresAt: new Date(Date.now() + 60_000).toISOString(),
    } }), { status: 200, headers: { "content-type": "application/json" } });
    requests.push({ method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (holdDecision) return new Promise<Response>(() => undefined);
    return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
  };
  let view = testing.render(<McpConsentPage interactionId="abcdefghijklmnop" />);
  try {
    const approve = await view.findByRole("button", { name: "Approve selected permissions" });
    const deny = view.getByRole("button", { name: "Deny" });
    assert.equal(approve.getAttribute("type"), "submit");
    assert.equal(deny.getAttribute("type"), "button");
    testing.fireEvent.change(view.getByLabelText(/Confirm owner password/), { target: { value: "owner-password" } });
    testing.fireEvent.change(view.getByLabelText(/Authenticator code/), { target: { value: "123456" } });
    holdDecision = true;
    await testing.act(async () => { testing.fireEvent.submit(approve.closest("form")!); });
    await testing.waitFor(() => assert.equal(JSON.parse(requests.at(-1)?.body ?? "{}").approve, true));
    view.unmount();
    requests.length = 0;
    view = testing.render(<McpConsentPage interactionId="abcdefghijklmnop" />);
    const denyOnly = await view.findByRole("button", { name: "Deny" });
    await testing.act(async () => { testing.fireEvent.click(denyOnly); });
    await testing.waitFor(() => assert.equal(JSON.parse(requests.at(-1)?.body ?? "{}").approve, false));
  } finally {
    view.unmount();
    globalThis.fetch = originalFetch;
    restoreCookie();
  }
});

test("MCP management approval summary shows exact proposed public setting values", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  const businessAction = {
    id: "123e4567-e89b-12d3-a456-426614174000", capability: "update_business_settings", status: "pending", risk: "sensitive",
    integrationName: "Test integration", oauthClientId: "https://agent.example.test/mcp", target: "business-settings",
    requiredScopes: ["settings:write"], createdAt: "2026-12-17T10:00:00.000Z", expiresAt: "2026-12-17T10:15:00.000Z",
    arguments: { businessName: "Auray", supportEmail: "help@example.test", supportPhone: null, businessAddress: "18 Market Road", whatsappUrl: null, lowStockThreshold: 8 },
    expectedState: { expectedVersion: 3 },
  };
  const privateAction = { ...businessAction, id: "123e4567-e89b-12d3-a456-426614174001", capability: "update_product_content", arguments: { supportEmail: "private@example.test" } };
  let decisionSubmitted = false;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path.endsWith("/decision") && init?.method === "POST") {
      decisionSubmitted = true;
      return new Response(JSON.stringify({ data: { id: businessAction.id, status: "expired" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (decisionSubmitted && path.endsWith("/state")) throw new Error("refresh unavailable");
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/actions/activity") ? { data: [] }
        : path.endsWith("/actions") ? { data: [businessAction, privateAction] }
          : path.endsWith("/integrations") || path.endsWith("/activity") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await view.findByText("help@example.test");
    assert.ok(view.getByText("18 Market Road"));
    assert.equal(view.getAllByText("Clears existing value").length, 2);
    assert.equal(view.queryByText("private@example.test"), null);
    assert.ok(view.getByText("Hidden for privacy"));
    testing.fireEvent.change(view.container.querySelector(`#mcp-action-password-${businessAction.id}`)!, { target: { value: "owner-password" } });
    testing.fireEvent.change(view.container.querySelector(`#mcp-action-code-${businessAction.id}`)!, { target: { value: "123456" } });
    testing.fireEvent.click(view.container.querySelector(`article button`)!);
    await view.findByText("The action expired before the decision was recorded.");
    assert.equal(view.container.querySelector(`#mcp-action-password-${businessAction.id}`), null, "the obsolete pending action remains removed after refresh failure");
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});
