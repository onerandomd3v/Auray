import assert from "node:assert/strict";
import test from "node:test";
import { lockAndMatchCustomer, lockCustomerIdentityContacts, normalizeCustomerIdentity, type CustomerQuery } from "../../src/customers/customer-identity.js";
import { parseArguments } from "../../scripts/maintenance/backfill-customers.js";

test("customer normalizer applies NFKC, Unicode whitespace and full case folding without email alias stripping", () => {
  const identity = normalizeCustomerIdentity({ name: "  Ｓtraße   KELVIN K ", email: " Shop+tag@Example.COM ", phone: "+234 803 123 4567" });
  assert.equal(identity.name, "strasse kelvin k");
  assert.equal(identity.email, "shop+tag@example.com");
  assert.equal(identity.phone, "+2348031234567");
  assert.notEqual(identity.email, normalizeCustomerIdentity({ name: "x", email: "shop@example.com", phone: "+2348031234567" }).email);
});

test("national phone normalization requires explicit region and never assumes Nigeria", () => {
  assert.equal(normalizeCustomerIdentity({ name: "A", email: "a@example.test", phone: "0803 123 4567" }).phone, null);
  assert.equal(normalizeCustomerIdentity({ name: "A", email: "a@example.test", phone: "0803 123 4567", phoneRegion: "NG" }).phone, "+2348031234567");
  assert.equal(normalizeCustomerIdentity({ name: "A", email: "a@example.test", phone: "+44 20 7031 3000" }).phone, "+442070313000");
});

test("customer matching only reuses one exact triple with no other email or phone candidate", async () => {
  const identity = normalizeCustomerIdentity({ name: "Ada Lovelace", email: "ada@example.test", phone: "+12025550100" });
  const queries: string[] = [];
  const query: CustomerQuery = async (statement) => {
    queries.push(statement);
    if (statement.includes("from customers where normalized_email")) return { rows: [{ id: "00000000-0000-4000-8000-000000000001", normalizedName: identity.name, normalizedEmail: identity.email, normalizedPhone: identity.phone, normalizerVersion: 1 }] };
    return { rows: [] };
  };
  const result = await lockAndMatchCustomer(query, { name: "Ada Lovelace", email: "ada@example.test", phone: "+12025550100" });
  assert.equal(result.customerId, "00000000-0000-4000-8000-000000000001");
  assert.equal(result.reason, "exact_single_match");
  assert.ok(queries[0]?.includes("pg_advisory_xact_lock"));
  assert.ok(queries[0]?.includes("order by lock_key"));
});

test("partial, duplicate and missing-key identities remain separate", async () => {
  const email = "ada@example.test";
  const phone = "+12025550100";
  const exact = { id: "one", normalizedName: "ada lovelace", normalizedEmail: email, normalizedPhone: phone, normalizerVersion: 1 };
  const queryFor = (rows: Array<Record<string, unknown>>): CustomerQuery => async (statement) => ({ rows: statement.includes("from customers where normalized_email") ? rows : [] });
  const input = { name: "Ada Lovelace", email, phone };
  assert.equal((await lockAndMatchCustomer(queryFor([{ ...exact, id: "1" }, { ...exact, id: "2" }]), input)).reason, "multiple_candidates");
  assert.equal((await lockAndMatchCustomer(queryFor([{ ...exact, normalizedPhone: "+12025550101" }]), input)).reason, "contact_conflict");
  assert.equal((await lockAndMatchCustomer(queryFor([{ ...exact, normalizerVersion: 2 }]), input)).reason, "contact_conflict", "profiles indexed under a different normalizer version are never reused");
  assert.equal((await lockAndMatchCustomer(queryFor([]), { ...input, phone: "unparseable national" })).reason, "non_matchable");
});

test("backfill contact locks are acquired in the common sorted set and dry run is bounded", async () => {
  let statement = "";
  let contacts: string[] = [];
  await lockCustomerIdentityContacts(async (query, values = []) => { statement = query; contacts = values[0] as string[]; return { rows: [] }; }, [
    normalizeCustomerIdentity({ name: "A", email: "a@example.test", phone: "+12025550100" }),
    normalizeCustomerIdentity({ name: "B", email: "b@example.test", phone: "not a phone" }),
  ]);
  assert.match(statement, /order by lock_key/);
  assert.equal(contacts.some((contact) => contact.endsWith("email:b@example.test")), true,
    "a partial profile still locks its available email before insertion");
  assert.equal(contacts.some((contact) => contact.endsWith("phone:not a phone")), false,
    "non-matchable phones do not create meaningless lock keys");
  assert.deepEqual(parseArguments(["--dry-run", "--limit=25", "--batches=2"]), { dryRun: true, limit: 25, batches: 2, afterId: null });
  assert.throws(() => parseArguments(["--limit=1001"]));
  assert.throws(() => parseArguments(["--dry-run", "--dry-run"]));
});
