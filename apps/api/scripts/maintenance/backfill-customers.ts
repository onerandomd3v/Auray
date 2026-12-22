import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { loadApiLocalEnv } from "../../src/config/local-env.js";
import { createCustomerForOrder, lockAndMatchCustomer, lockCustomerIdentityContacts, normalizeCustomerIdentity, type CustomerQuery } from "../../src/customers/customer-identity.js";

loadApiLocalEnv();

type OrderRow = { id:string; name:string; email:string; phone:string; whatsapp:string|null; customerId:string|null; createdAt:Date };
const REASONS = ["exact_single_match", "no_match", "contact_conflict", "multiple_candidates", "non_matchable"] as const;
const MAX_DRY_RUN_ORDERS = 10_000;

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const options = parseArguments(process.argv.slice(2));
  if (options.dryRun && options.limit * options.batches > MAX_DRY_RUN_ORDERS) {
    throw new Error(`Dry-run is limited to ${MAX_DRY_RUN_ORDERS} simulated orders per invocation.`);
  }
  const startedAt = new Date().toISOString();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2_000, max: 2, application_name: "auray-customer-backfill" });
  const counts = Object.fromEntries(REASONS.map((reason) => [reason, 0])) as Record<(typeof REASONS)[number], number>;
  let batches = 0;
  let processed = 0;
  let lastOrderId: string | null = options.afterId ?? null;
  let simulated: Array<{ id:string; normalizedName:string|null; normalizedEmail:string|null; normalizedPhone:string|null; normalizerVersion:number }> = [];
  try {
    while (batches < options.batches) {
      let completedBatch = false;
      let batchSize = 0;
      for (let attempt = 0; attempt < 3 && !completedBatch; attempt += 1) {
        const client = await pool.connect();
        const simulatedAttempt = options.dryRun ? [...simulated] : simulated;
        const batchCounts = Object.fromEntries(REASONS.map((reason) => [reason, 0])) as Record<(typeof REASONS)[number], number>;
        try {
          await client.query("begin");
          const candidatesResult: { rows: OrderRow[] } = await client.query<OrderRow>(
            `select id,customer_id as "customerId",customer_name as name,customer_email as email,customer_phone as phone,
                    customer_whatsapp as whatsapp,created_at as "createdAt"
               from orders where customer_id is null and ($1::uuid is null or id>$1::uuid)
              order by id asc limit $2`,
            [lastOrderId, options.limit],
          );
          if (!candidatesResult.rows.length) { await client.query("rollback"); completedBatch = true; batchSize = 0; break; }
          const candidateById = new Map(candidatesResult.rows.map((order) => [order.id, order]));
          const candidateIds = candidatesResult.rows.map((order) => order.id);
          await lockCustomerIdentityContacts((statement, values = []) => client.query(statement, values), candidatesResult.rows.map((order: OrderRow) => normalizeCustomerIdentity({ name: order.name, email: order.email, phone: order.phone })));
          const ordersResult = await client.query<OrderRow>(
            `select id,customer_id as "customerId",customer_name as name,customer_email as email,customer_phone as phone,
                    customer_whatsapp as whatsapp,created_at as "createdAt"
               from orders where id=any($1::uuid[]) and customer_id is null order by id asc for update`,
            [candidateIds],
          );
          const stableOrders = ordersResult.rows.filter((order) => {
            const candidate = candidateById.get(order.id);
            return candidate !== undefined && order.name === candidate.name && order.email === candidate.email && order.phone === candidate.phone;
          });
          const matchingQuery: CustomerQuery = async (statement, values = []) => {
            const result = await client.query(statement, values);
            if (options.dryRun && statement.includes("from customers where normalized_email")) {
              const email = String(values[0]); const phone = String(values[1]);
              return { rows: [...result.rows, ...simulatedAttempt.filter((candidate) => candidate.normalizedEmail === email || candidate.normalizedPhone === phone)] };
            }
            return result;
          };
          for (const order of stableOrders) {
            const match = await lockAndMatchCustomer(matchingQuery, { name: order.name, email: order.email, phone: order.phone });
            batchCounts[match.reason] += 1;
            if (!options.dryRun) {
              const customerId = match.customerId ?? await createCustomerForOrder(
                (statement, values = []) => client.query(statement, values), order, match.identity, order.id,
              );
              await client.query("update orders set customer_id=$2 where id=$1 and customer_id is null", [order.id, customerId]);
              await client.query(
                `insert into audit_events(action,entity_type,entity_id,details) values('customer.order_associated','order',$1,$2::jsonb)`,
                [order.id, JSON.stringify({ customerId, matchingRuleVersion: match.identity.version, matchReason: match.reason })],
              );
            } else if (!match.customerId) {
              simulatedAttempt.push({ id: randomUUID(), normalizedName: match.identity.name, normalizedEmail: match.identity.email, normalizedPhone: match.identity.phone, normalizerVersion: match.identity.version });
            }
          }
          batchSize = candidatesResult.rows.length;
          if (options.dryRun) await client.query("rollback"); else await client.query("commit");
          if (options.dryRun) simulated = simulatedAttempt;
          for (const reason of REASONS) counts[reason] += batchCounts[reason];
          processed += stableOrders.length;
          lastOrderId = candidatesResult.rows.at(-1)!.id;
          batches += 1;
          completedBatch = true;
        } catch (error) {
          await client.query("rollback");
          if (!isRetryable(error) || attempt === 2) throw error;
          await new Promise((resolveRetry) => setTimeout(resolveRetry, 100 * (attempt + 1)));
        } finally { client.release(); }
      }
      if (batchSize === 0 || !completedBatch || batchSize < options.limit) break;
    }
    const remaining = await pool.query<{ count:string }>("select count(*)::text as count from orders where customer_id is null");
    process.stdout.write(`${JSON.stringify({ mode: options.dryRun ? "dry-run-simulation" : "apply", startedAt, completedAt: new Date().toISOString(), processed, batches, lastOrderId, remainingUnlinkedOrders: Number(remaining.rows[0]?.count ?? 0), counts })}\n`);
  } finally { await pool.end(); }
}

function isRetryable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string" && (["40001", "40P01", "55P03"].includes(candidate.code) || candidate.code.startsWith("08") || ["ECONNRESET", "ETIMEDOUT", "EPIPE"].includes(candidate.code));
}

export function parseArguments(args: string[]) {
  const value = (key: string) => args.filter((arg) => arg.startsWith(`${key}=`)).map((arg) => arg.slice(key.length + 1));
  const allowed = new Set(["--dry-run", "--limit", "--batches", "--after-id"]);
  if (args.some((arg) => ![...allowed].some((key) => arg === key || arg.startsWith(`${key}=`)))) throw new Error("Unknown backfill option.");
  if (args.some((arg) => ["--limit", "--batches", "--after-id"].includes(arg) || arg.startsWith("--dry-run="))) throw new Error("Backfill options that take values must use --option=value.");
  if (args.filter((arg) => arg === "--dry-run").length > 1) throw new Error("--dry-run may be specified once.");
  const numberOption = (key: string, fallback: number, maximum: number) => {
    const entries = value(key);
    if (entries.length > 1) throw new Error(`${key} may be specified once.`);
    const number = entries[0] === undefined ? fallback : Number(entries[0]);
    if (!Number.isInteger(number) || number < 1 || number > maximum) throw new Error(`${key} must be between 1 and ${maximum}.`);
    return number;
  };
  const after = value("--after-id");
  if (after.length > 1 || (after[0] !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(after[0]))) throw new Error("--after-id must be a UUID.");
  return { dryRun: args.includes("--dry-run"), limit: numberOption("--limit", 250, 1000), batches: numberOption("--batches", 1, 10000), afterId: after[0] ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(() => {
    process.stderr.write("Customer backfill failed. Check database availability and rerun the same bounded command; no raw contact values were logged.\n");
    process.exitCode = 1;
  });
}
