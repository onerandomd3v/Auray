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

test("MCP management opens gated access and registration dialogs", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  const restoreCookie = installCsrfCookie();
  let serverState = { ...state };
  const registered: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (method === "PATCH" && path.endsWith("/access")) serverState = { ...serverState, ownerAccessEnabled: JSON.parse(String(init?.body)).enabled };
    if (method === "PATCH" && path.endsWith("/writes")) serverState = { ...serverState, writeGateEnabled: JSON.parse(String(init?.body)).enabled, externalWritesEnabled: JSON.parse(String(init?.body)).enabled };
    if (method === "POST" && path.endsWith("/integrations")) { const input = JSON.parse(String(init?.body)); registered.push({ id: "integration-new", clientId: input.clientId, name: input.name, applicationType: input.applicationType, redirects: input.redirectUris, registeredAt: new Date().toISOString(), revoked: false, scopes: [], consentedAt: null, lastActivityAt: null }); }
    const payload = path.endsWith("/state") ? { data: serverState } : path.endsWith("/integrations") && method === "GET" ? { data: registered } : path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    const access = await view.findByRole("button", { name: "Turn on access" });
    assert.equal(access.getAttribute("type"), "button");
    testing.fireEvent.click(access);
    const accessDialog = view.getByRole("dialog", { name: "Turn on MCP access?" });
    testing.fireEvent.change(testing.within(accessDialog).getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(testing.within(accessDialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
    testing.fireEvent.click(testing.within(accessDialog).getByRole("button", { name: "Confirm and turn on" }));
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/access") && request.method === "PATCH")));

    testing.fireEvent.click(view.getByRole("button", { name: "Connect application" }));
    const registrationDialog = view.getByRole("dialog", { name: "Connect application" });
    testing.fireEvent.change(testing.within(registrationDialog).getByLabelText(/Client ID/), { target: { value: "https://agent.example.test/client" } });
    testing.fireEvent.change(testing.within(registrationDialog).getByLabelText(/Application name/), { target: { value: "Test agent" } });
    testing.fireEvent.change(testing.within(registrationDialog).getByLabelText(/Redirect URIs/), { target: { value: "https://agent.example.test/callback" } });
    const register = testing.within(registrationDialog).getByRole("button", { name: "Connect application" });
    assert.equal(register.getAttribute("type"), "submit");
    await testing.act(async () => { testing.fireEvent.submit(register.closest("form")!); });
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/integrations") && request.method === "POST")));

    const writes = view.getByRole("button", { name: "Turn on business changes" });
    testing.fireEvent.click(writes);
    const writesDialog = view.getByRole("dialog", { name: "Turn on business changes?" });
    testing.fireEvent.change(testing.within(writesDialog).getByLabelText("Confirm owner password"), { target: { value: "fresh-owner-password" } });
    testing.fireEvent.change(testing.within(writesDialog).getByLabelText("Authenticator code"), { target: { value: "654321" } });
    testing.fireEvent.click(testing.within(writesDialog).getByRole("button", { name: "Confirm and turn on" }));
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/writes") && request.method === "PATCH" && request.body?.includes('"enabled":true'))));
  } finally {
    view.unmount();
    globalThis.fetch = originalFetch;
    restoreCookie();
  }
});

test("MCP gate failures stay in the dialog and cancellation clears credentials and errors", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  let rejectGate = true;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    if (path.endsWith("/access") && method === "PATCH" && rejectGate) {
      return new Response(JSON.stringify({ message: "gate refused" }), { status: 503, headers: { "content-type": "application/json" } });
    }
    const payload = path.endsWith("/state") ? { data: state } : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    testing.fireEvent.click(await view.findByRole("button", { name: "Turn on access" }));
    let dialog = view.getByRole("dialog", { name: "Turn on MCP access?" });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Confirm owner password"), { target: { value: "sensitive-password" } });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Confirm and turn on" })); });
    await testing.within(dialog).findByRole("alert");
    assert.match(dialog.textContent ?? "", /gate refused/i);
    testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Cancel" }));

    rejectGate = false;
    testing.fireEvent.click(view.getByRole("button", { name: "Turn on access" }));
    dialog = view.getByRole("dialog", { name: "Turn on MCP access?" });
    assert.equal((testing.within(dialog).getByLabelText("Confirm owner password") as HTMLInputElement).value, "");
    assert.equal((testing.within(dialog).getByLabelText("Authenticator code") as HTMLInputElement).value, "");
    assert.equal(testing.within(dialog).queryByRole("alert"), null, "cancellation clears the stale dialog error");
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("successful MCP mutation with failed refresh offers refresh without repeating the mutation", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  const requests: Array<{ path: string; method: string }> = [];
  const heldHistory: Array<(response: Response) => void> = [];
  let serverEnabled = false;
  let failNextStateRead = false;
  let accessWrites = 0;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method });
    if (accessWrites > 0 && method === "GET" && (path.endsWith("/activity") || path.endsWith("/actions/activity"))) {
      return new Promise<Response>((resolve) => { heldHistory.push(resolve); });
    }
    if (path.endsWith("/access") && method === "PATCH") {
      accessWrites += 1;
      serverEnabled = JSON.parse(String(init?.body))?.enabled === true;
      failNextStateRead = true;
    }
    if (path.endsWith("/state") && failNextStateRead) {
      failNextStateRead = false;
      return new Response(JSON.stringify({ message: "state temporarily unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
    }
    const payload = path.endsWith("/state") ? { data: { ...state, ownerAccessEnabled: serverEnabled } }
      : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    const enableAccess = await view.findByRole("button", { name: "Turn on access" });
    await testing.act(async () => { testing.fireEvent.click(enableAccess); });
    const dialog = view.getByRole("dialog", { name: "Turn on MCP access?" });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Confirm and turn on" })); });
    await testing.within(dialog).findByText(/gate change was accepted, but current MCP state could not be confirmed/i);
    assert.equal(testing.within(dialog).queryByRole("button", { name: "Confirm and turn on" }), null);
    await testing.waitFor(() => {
      for (const path of ["/actions", "/activity", "/actions/activity"]) {
        assert.ok(requests.filter((request) => request.method === "GET" && request.path.endsWith(path)).length >= 2, `${path} refreshes independently after the mutation`);
      }
    });
    await testing.act(async () => { testing.fireEvent.click(view.getByRole("button", { name: "Cancel" })); });
    const shutdown = view.getByRole("button", { name: "Turn off access" });
    assert.equal(shutdown.hasAttribute("disabled"), false, "uncertain state keeps the protective access shutdown available");
    await testing.act(async () => { testing.fireEvent.click(shutdown); });
    assert.ok(view.getByRole("dialog", { name: "Turn off MCP access?" }));
    await testing.act(async () => { testing.fireEvent.click(view.getByRole("button", { name: "Cancel" })); });
    const refresh = view.getAllByRole("button", { name: "Refresh settings" })[0];
    assert.equal(accessWrites, 1);
    await testing.act(async () => { testing.fireEvent.click(refresh); });
    await testing.waitFor(() => assert.equal(view.queryByRole("dialog"), null));
    assert.equal(accessWrites, 1, "refresh confirms state without resubmitting the mutation");
    assert.ok(view.getByText("Owner access on"));
  } finally { for (const release of heldHistory) release(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })); view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("pending approvals settle independently from application and approval history", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  let releaseActions: ((response: Response) => void) | undefined;
  const releaseHistory: Array<(response: Response) => void> = [];
  const action = {
    id: "123e4567-e89b-12d3-a456-426614174010", capability: "update_business_settings", status: "pending", risk: "sensitive",
    authorizationBasis: "owner_verified", integrationName: "Test agent", oauthClientId: "https://agent.example.test/client", target: "business-settings",
    requiredScopes: ["settings:write"], createdAt: "2026-12-17T10:00:00.000Z", expiresAt: new Date(Date.now() + 60_000).toISOString(), arguments: {}, expectedState: {},
  };
  globalThis.fetch = async (input) => {
    const path = String(input);
    if (path.endsWith("/actions")) return new Promise<Response>((resolve) => { releaseActions = resolve; });
    if (path.endsWith("/activity") || path.endsWith("/actions/activity")) return new Promise<Response>((resolve) => { releaseHistory.push(resolve); });
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions/activity") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await testing.waitFor(() => assert.ok(releaseActions));
    await view.findByRole("heading", { name: "Pending approvals" });
    assert.ok(view.getByText("Loading pending approvals…"));
    assert.equal(view.queryByText("No pending approvals."), null);
    releaseActions?.(new Response(JSON.stringify({ data: [action] }), { status: 200, headers: { "content-type": "application/json" } }));
    await view.findByRole("heading", { name: "update business settings" });
    assert.equal(view.queryByText("Loading pending approvals…"), null);
  } finally {
    releaseActions?.(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    for (const release of releaseHistory) release(new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    view.unmount(); globalThis.fetch = originalFetch; restoreCookie();
  }
});

test("a failed protective mutation releases loading owned by a superseded refresh", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  let stateReads = 0;
  let releaseRefresh: ((response: Response) => void) | undefined;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    if (path.endsWith("/state") && method === "GET") {
      stateReads += 1;
      if (stateReads === 1) throw new Error("state unavailable");
      if (stateReads === 2) return new Promise<Response>((resolve) => { releaseRefresh = resolve; });
    }
    if (path.endsWith("/access") && method === "PATCH") return new Response(JSON.stringify({ message: "shutdown refused" }), { status: 503, headers: { "content-type": "application/json" } });
    const payload = path.endsWith("/state") ? { data: state } : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await view.findByText("Reload the current state or use a protective control to disable MCP access or business changes.");
    await testing.act(async () => { testing.fireEvent.click(view.getAllByRole("button", { name: "Refresh settings" })[0]); });
    await testing.waitFor(() => assert.ok(releaseRefresh));
    await testing.act(async () => { testing.fireEvent.click(view.getByRole("button", { name: "Turn off access" })); });
    const dialog = view.getByRole("dialog", { name: "Turn off MCP access?" });
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Turn off" })); });
    await testing.within(dialog).findByText("shutdown refused");
    assert.equal(view.getAllByRole("button", { name: "Refresh settings" })[0].hasAttribute("disabled"), false, "the failed mutation releases the stale refresh loading state");
  } finally {
    releaseRefresh?.(new Response(JSON.stringify({ data: state }), { status: 200, headers: { "content-type": "application/json" } }));
    view.unmount(); globalThis.fetch = originalFetch; restoreCookie();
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

test("disconnect requires confirmation and permits retry after refusal", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  let rejectDisconnect = true;
  const integration = {
    id: "integration-1", clientId: "https://agent.example.test/client", name: "Test agent", applicationType: "web",
    redirects: ["https://agent.example.test/callback"], registeredAt: "2026-12-01T10:00:00.000Z", revoked: false,
    scopes: ["mcp:diagnostic", "settings:read"], consentedAt: "2026-12-01T10:01:00.000Z", lastActivityAt: null,
  };
  let currentIntegration = integration;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (method === "DELETE" && rejectDisconnect) return new Response(JSON.stringify({ message: "disconnect refused" }), { status: 503, headers: { "content-type": "application/json" } });
    if (method === "DELETE") currentIntegration = { ...currentIntegration, revoked: true };
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/integrations") && method === "GET" ? { data: [currentIntegration] }
        : path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await testing.waitFor(() => assert.match(view.container.textContent ?? "", /Test agent/));
    const disconnectButton = () => Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Disconnect application");

    const disconnectAction = disconnectButton();
    assert.ok(disconnectAction);
    await testing.act(async () => { testing.fireEvent.click(disconnectAction); });
    const dialog = view.getByRole("dialog", { name: "Disconnect application?" });
    assert.match(dialog.textContent ?? "", /blocked from future requests immediately/i);
    assert.doesNotMatch(dialog.textContent ?? "", /register it again/i);
    assert.equal(requests.some((request) => request.method === "DELETE"), false);
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Disconnect application" })); });
    await testing.waitFor(() => assert.match(dialog.textContent ?? "", /disconnect refused/i));
    rejectDisconnect = false;
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Disconnect application" })); });
    await testing.waitFor(() => assert.equal(requests.filter((request) => request.path.endsWith("/integrations/integration-1") && request.method === "DELETE").length, 2));
    await testing.waitFor(() => assert.equal(view.container.querySelector("dialog[open]"), null));
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("non-critical MCP reads do not block protective disconnect", { timeout: 10000 }, async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  const integration = {
    id: "integration-1", clientId: "https://agent.example.test/client", name: "Test agent", applicationType: "web",
    redirects: ["https://agent.example.test/callback"], registeredAt: "2026-12-01T10:00:00.000Z", revoked: false,
    scopes: ["settings:read"], consentedAt: null, lastActivityAt: null,
  };
  let integrationRevoked = false;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (method === "DELETE") { integrationRevoked = true; return new Response(JSON.stringify({ data: { ...integration, revoked: true } }), { status: 200, headers: { "content-type": "application/json" } }); }
    if (path.endsWith("/activity") || path.endsWith("/actions/activity")) throw new Error("history unavailable");
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/integrations") ? { data: [{ ...integration, revoked: integrationRevoked }] }
        : path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await testing.waitFor(() => assert.match(view.container.textContent ?? "", /Test agent/));
    const disconnectButton = Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Disconnect application");
    assert.ok(disconnectButton);
    testing.fireEvent.click(disconnectButton);
    const disconnectDialog = view.container.querySelector("dialog[open]");
    assert.ok(disconnectDialog);
    const confirmDisconnect = Array.from(disconnectDialog.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Disconnect application");
    assert.ok(confirmDisconnect);
    await testing.act(async () => { testing.fireEvent.click(confirmDisconnect); });
    await testing.waitFor(() => assert.equal(requests.filter((request) => request.method === "DELETE").length, 1));
    await testing.waitFor(() => assert.ok(requests.some((request) => request.path.endsWith("/integrations") && request.method === "GET")));
    await testing.waitFor(() => assert.equal(view.container.querySelector("dialog[open]"), null));
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("a loaded sensitive request can be rejected with owner verification without action details", { timeout: 10000 }, async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  const requests: Array<{ path: string; method: string; body?: string }> = [];
  const pending = {
    id: "123e4567-e89b-12d3-a456-426614174000", capability: "update_business_settings", status: "pending", risk: "sensitive",
    authorizationBasis: "owner_verified", integrationName: "Test agent", oauthClientId: "https://agent.example.test/client", target: "business-settings",
    requiredScopes: ["settings:write"], createdAt: "2026-12-17T10:00:00.000Z", expiresAt: new Date(Date.now() + 60_000).toISOString(),
    arguments: { businessName: "Auray", supportEmail: "help@example.test" }, expectedState: { expectedVersion: 3 },
  };
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    requests.push({ path, method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    if (path.includes(`/actions/${pending.id}`) && method === "GET") throw new Error("action details unavailable");
    if (path.endsWith("/decision")) return new Response(JSON.stringify({ data: { ...pending, status: "rejected" } }), { status: 200, headers: { "content-type": "application/json" } });
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/actions") ? { data: [pending] }
        : path.endsWith("/integrations") || path.endsWith("/activity") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await testing.waitFor(() => assert.match(view.container.textContent ?? "", /update business settings/i));
    const openReject = Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Reject request");
    assert.ok(openReject);
    await testing.act(async () => { testing.fireEvent.click(openReject); });
    const dialog = view.container.querySelector("dialog[open]") as HTMLDialogElement | null;
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /Expected expected Version/);
    await testing.act(async () => {
      testing.fireEvent.change(testing.within(dialog).getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
      testing.fireEvent.change(testing.within(dialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
      testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Reject request" }));
    });
    await testing.waitFor(() => assert.equal(view.container.querySelector("dialog[open]"), null));
    const decision = requests.find((request) => request.path.endsWith("/decision"));
    assert.equal(JSON.parse(decision?.body ?? "{}").decision, "rejected");
    assert.equal(JSON.parse(decision?.body ?? "{}").password, "owner-password");
    assert.equal(requests.some((request) => request.path.endsWith(`/actions/${pending.id}`) && request.method === "GET"), false);
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("rejection reports an authoritative non-rejected status and clears credentials", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  let decisionRecorded = false;
  const pending = {
    id: "123e4567-e89b-12d3-a456-426614174020", capability: "update_business_settings", status: "pending", risk: "sensitive",
    authorizationBasis: "owner_verified", integrationName: "Test agent", oauthClientId: "https://agent.example.test/client", target: "business-settings",
    requiredScopes: ["settings:write"], createdAt: "2026-12-17T10:00:00.000Z", expiresAt: new Date(Date.now() + 60_000).toISOString(), arguments: {}, expectedState: {},
  };
  const stillPending = { ...pending, id: "123e4567-e89b-12d3-a456-426614174021", capability: "update_product_content" };
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    if (path.endsWith("/decision") && method === "POST") {
      decisionRecorded = true;
      return new Response(JSON.stringify({ data: { ...pending, status: "approved" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/actions") ? { data: decisionRecorded ? [stillPending] : [pending, stillPending] }
        : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions/activity") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await testing.waitFor(() => assert.equal(view.getAllByRole("button", { name: "Reject request" }).length, 2));
    await testing.act(async () => { testing.fireEvent.click(view.getAllByRole("button", { name: "Reject request" })[0]); });
    const dialog = view.getByRole("dialog", { name: "Reject pending request?" });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Reject request" })); });
    await testing.waitFor(() => assert.ok(view.getByText("The request was not rejected. Current status: approved.")));
    assert.equal(view.queryByRole("dialog", { name: "Reject pending request?" }), null);
    assert.equal(view.getAllByRole("button", { name: "Reject request" }).length, 1, "the terminal approval is removed from pending actions");
    await testing.act(async () => { testing.fireEvent.click(view.getByRole("button", { name: "Reject request" })); });
    const nextDialog = view.getByRole("dialog", { name: "Reject pending request?" });
    assert.equal((testing.within(nextDialog).getByLabelText("Confirm owner password") as HTMLInputElement).value, "");
    assert.equal((testing.within(nextDialog).getByLabelText("Authenticator code") as HTMLInputElement).value, "");
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});

test("a refresh started before a confirmed access change cannot overwrite the newer state", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = installCsrfCookie();
  let enabled = false;
  let rejectAccess = true;
  let holdStateRead = false;
  const releaseStateRead: { current?: (response: Response) => void } = {};
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    const method = String(init?.method ?? "GET");
    if (path.endsWith("/access") && method === "PATCH") {
      if (rejectAccess) return new Response(JSON.stringify({ message: "retry after refresh" }), { status: 503, headers: { "content-type": "application/json" } });
      enabled = true;
    }
    if (path.endsWith("/state") && holdStateRead) {
      holdStateRead = false;
      return new Promise<Response>((resolve) => { releaseStateRead.current = resolve; });
    }
    const payload = path.endsWith("/state") ? { data: { ...state, ownerAccessEnabled: enabled } }
      : path.endsWith("/integrations") || path.endsWith("/activity") || path.endsWith("/actions") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    testing.fireEvent.click(await view.findByRole("button", { name: "Turn on access" }));
    const dialog = view.getByRole("dialog", { name: "Turn on MCP access?" });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Confirm owner password"), { target: { value: "owner-password" } });
    testing.fireEvent.change(testing.within(dialog).getByLabelText("Authenticator code"), { target: { value: "123456" } });
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Confirm and turn on" })); });
    await testing.within(dialog).findByRole("alert");
    holdStateRead = true;
    await testing.act(async () => { testing.fireEvent.click(view.getByRole("button", { name: "Refresh settings" })); });
    await testing.waitFor(() => assert.ok(releaseStateRead.current));
    rejectAccess = false;
    await testing.act(async () => { testing.fireEvent.click(testing.within(dialog).getByRole("button", { name: "Confirm and turn on" })); });
    await testing.waitFor(() => assert.equal(view.container.querySelector("dialog[open]"), null));
    assert.ok(view.getByText("Owner access on"));
    releaseStateRead.current?.(new Response(JSON.stringify({ data: { ...state, ownerAccessEnabled: false } }), { status: 200, headers: { "content-type": "application/json" } }));
    await testing.waitFor(() => assert.ok(view.container.textContent?.includes("Owner access on")));
    assert.equal(Array.from(view.container.querySelectorAll("button")).some((button) => button.textContent?.trim() === "Turn on access"), false);
  } finally {
    releaseStateRead.current?.(new Response(JSON.stringify({ data: { ...state, ownerAccessEnabled: false } }), { status: 200, headers: { "content-type": "application/json" } }));
    view.unmount(); globalThis.fetch = originalFetch; restoreCookie();
  }
});

test("MCP approval list gives a concise summary and links to full details", async () => {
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
  globalThis.fetch = async (input) => {
    const path = String(input);
    const payload = path.endsWith("/state") ? { data: state }
      : path.endsWith("/actions/activity") ? { data: [] }
        : path.endsWith("/actions") ? { data: [businessAction, privateAction] }
          : path.endsWith("/integrations") || path.endsWith("/activity") ? { data: [] } : { data: {} };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = testing.render(<McpManagementPage />);
  try {
    await view.findByRole("heading", { name: "update business settings" });
    assert.ok(view.getByRole("region", { name: /Recent activity/ }), "the activity section has a valid accessible name");
    assert.ok(view.getByText(/Changes the public business contact/));
    assert.equal(view.getAllByRole("link", { name: "Review request" }).length, 2);
    assert.equal(view.queryByText("help@example.test"), null);
    assert.equal(view.queryByText("private@example.test"), null);
  } finally { view.unmount(); globalThis.fetch = originalFetch; restoreCookie(); }
});
