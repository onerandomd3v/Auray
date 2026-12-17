import assert from "node:assert/strict";
import test from "node:test";
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { McpWriteExecutionCoordinator } from "../src/mcp/mcp-write-execution-coordinator.js";
import type { McpIntegrationContext } from "../src/mcp/mcp-analytics-tools.js";
import type { McpActionRow } from "../src/mcp/mcp-persistence.service.js";

const actionId = "00000000-0000-4000-8000-000000000001";
const integrationId = "00000000-0000-4000-8000-000000000002";
const clientId = "https://agent.example.test/mcp";
const context: McpIntegrationContext = {
  integrationId,
  clientId,
  scopes: ["catalogue:write"],
  requestId: "request_12345678",
};

function action(overrides: Partial<McpActionRow> = {}): McpActionRow {
  return {
    id: actionId,
    owner_admin_id: 1,
    integration_id: integrationId,
    oauth_client_id: clientId,
    capability: "update_product_content",
    schema_version: 1,
    normalized_arguments: { id: "00000000-0000-4000-8000-000000000003", expectedRevision: 4, patch: { description: "Revised" } },
    request_digest: "",
    idempotency_key: "test-idempotency-key-01",
    operation_target: "update_product_content:00000000-0000-4000-8000-000000000003",
    expected_state: { expectedRevision: 4 },
    required_scopes: ["catalogue:write"],
    grant_version: 1,
    owner_access_generation: 1,
    write_gate_generation: 1,
    risk: "sensitive",
    status: "approved",
    approval_owner_admin_id: 1,
    approved_at: new Date("2026-01-01T00:00:00.000Z"),
    verification_evidence: { method: "fresh_password_totp", verifiedAt: "2026-01-01T00:00:00.000Z" },
    expires_at: new Date("2027-01-01T00:00:00.000Z"),
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as McpActionRow;
}

test("sensitive submission persists a proposal and does not call the domain mutation", async () => {
  const proposal = action({ status: "pending", approval_owner_admin_id: null, approved_at: null, verification_evidence: null });
  let mutationCount = 0;
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    createActionProposal: async () => ({ action: proposal, replayed: false }),
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    proposalState: async () => ({}),
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "update_product_content";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    const result = await coordinator.submit(context, "update_product_content", proposal.normalized_arguments, "test-idempotency-key-01");
    assert.equal(result.status, "pending");
    assert.equal(result.risk, "sensitive");
    assert.equal(result.approvalUrl, `/mcp/approvals/${actionId}`);
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("stock proposal stores observed quantities and rejects stale proposal revisions", async () => {
  let proposalInput: Record<string, unknown> | undefined;
  let mutationCount = 0;
  const proposal = action({
    status: "pending",
    capability: "adjust_variant_stock",
    normalized_arguments: { id: "00000000-0000-4000-8000-000000000003", expectedStockRevision: 6, onHand: 10, reason: "Counted" },
    required_scopes: ["inventory:adjust", "inventory:read"],
    expected_state: { expectedStockRevision: 6, proposalCurrentState: { onHand: 8, reserved: 3, available: 5, revision: 6 } },
    approval_owner_admin_id: null,
    approved_at: null,
    verification_evidence: null,
  });
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionAuthorizationSnapshot: async () => ({ ownerAdminId: 1, grantVersion: 1, ownerAccessGeneration: 1, writeGateGeneration: 1 }),
    createActionProposal: async (input: Record<string, unknown>) => { proposalInput = input; return { action: proposal, replayed: false }; },
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    proposalState: async () => ({ onHand: 8, reserved: 3, available: 5, revision: 6 }),
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "adjust_variant_stock";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    const stockContext = { ...context, scopes: ["inventory:adjust", "inventory:read"] };
    const result = await coordinator.submit(stockContext, "adjust_variant_stock", proposal.normalized_arguments, "test-stock-idempotency-01");
    assert.equal(result.status, "pending");
    assert.deepEqual((proposalInput?.expectedState as Record<string, unknown>).proposalCurrentState, { onHand: 8, reserved: 3, available: 5, revision: 6 });
    assert.equal(mutationCount, 0);
    await assert.rejects(
      coordinator.submit(stockContext, "adjust_variant_stock", { ...proposal.normalized_arguments, expectedStockRevision: 5 }, "test-stock-idempotency-02"),
      (error: unknown) => error instanceof ConflictException,
    );
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});

test("approved execution rechecks the deployment capability allowlist", async () => {
  let actionLookupCount = 0;
  let mutationCount = 0;
  const persistence = {
    writeGateState: async () => ({ enabled: true }),
    actionForExecution: async () => { actionLookupCount += 1; return action(); },
  };
  const adapters = {
    classifyRisk: async () => "sensitive",
    execute: async () => { mutationCount += 1; return { outcome: "committed", risk: "sensitive", result: {} }; },
  };
  const priorGate = process.env.MCP_EXTERNAL_WRITES_ENABLED;
  const priorAllowlist = process.env.MCP_WRITE_CAPABILITIES;
  process.env.MCP_EXTERNAL_WRITES_ENABLED = "true";
  process.env.MCP_WRITE_CAPABILITIES = "";
  try {
    const coordinator = new McpWriteExecutionCoordinator(persistence as never, adapters as never);
    await assert.rejects(coordinator.executeApprovedAction(context, actionId), ServiceUnavailableException);
    assert.equal(actionLookupCount, 1);
    assert.equal(mutationCount, 0);
  } finally {
    if (priorGate === undefined) delete process.env.MCP_EXTERNAL_WRITES_ENABLED; else process.env.MCP_EXTERNAL_WRITES_ENABLED = priorGate;
    if (priorAllowlist === undefined) delete process.env.MCP_WRITE_CAPABILITIES; else process.env.MCP_WRITE_CAPABILITIES = priorAllowlist;
  }
});
