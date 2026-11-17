import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLimitArgument } from "../scripts/reconcile-bachs-payments.js";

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
