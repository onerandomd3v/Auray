import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLimitArgument, parseRecoveryArguments } from "../../scripts/jobs/reconcile-bachs-payments.js";

test("Bachs reconciliation CLI defaults only when --limit is absent", () => {
  assert.equal(parseLimitArgument([]), 50);
  assert.equal(parseLimitArgument(["--limit=7"]), 7);
  assert.equal(parseLimitArgument(["--limit", "7"]), 7);
  assert.throws(() => parseLimitArgument(["--limit"]), /requires an integer operand/);
  assert.throws(() => parseLimitArgument(["--limit", "--adopt-reference=x"]), /requires an integer operand/);
  assert.throws(() => parseLimitArgument(["--limit="]), /integer from 1 to 100/);
  assert.throws(() => parseLimitArgument(["--limit=101"]), /integer from 1 to 100/);
  assert.throws(() => parseLimitArgument(["--limit=5", "--limit", "6"]), /only once/);
});

test("Bachs manual recovery CLI actions require explicit confirmation and evidence", () => {
  assert.equal(parseRecoveryArguments([]), null);
  assert.deepEqual(parseRecoveryArguments([
    "--adopt-reference=AUR-1", "--session-id=chk_1", "--evidence-ref=req_1", "--confirm-adopt",
  ]), { action: "adopt", orderReference: "AUR-1", sessionId: "chk_1", evidenceRef: "req_1" });
  assert.deepEqual(parseRecoveryArguments([
    "--retry-reference=AUR-1", "--evidence-ref=req_1", "--confirm-no-effect",
  ]), { action: "retry", orderReference: "AUR-1", evidenceRef: "req_1" });
  assert.deepEqual(parseRecoveryArguments([
    "--close-no-session-reference=AUR-1", "--evidence-ref=req_1", "--confirm-no-session",
  ]), { action: "close-no-session", orderReference: "AUR-1", evidenceRef: "req_1" });
  assert.throws(() => parseRecoveryArguments(["--retry-reference=AUR-1", "--evidence-ref=req_1"]), /requires --retry-reference/);
  assert.throws(() => parseRecoveryArguments(["--evidence-ref=req_1"]), /requires a manual recovery action/);
  assert.throws(() => parseRecoveryArguments(["--retry-reference=AUR-1", "--close-no-session-reference=AUR-2", "--evidence-ref=req_1", "--confirm-no-effect", "--confirm-no-session"]), /Choose only one/);
});
