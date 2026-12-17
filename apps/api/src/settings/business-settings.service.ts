import {
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { isEmail } from "class-validator";
import { sql } from "drizzle-orm";
import { DATABASE, type Database } from "../database/database.module.js";
import type { AdminCredential } from "../admin-auth/admin-auth.service.js";
import { assertMcpWriteScopes, runMcpWriteTransactionEntryHook, runMcpWriteTransactionHook, type McpWriteActor } from "../mcp/mcp-write-capabilities.js";
import { DEFAULT_LOW_STOCK_THRESHOLD, MAX_LOW_STOCK_THRESHOLD, MIN_LOW_STOCK_THRESHOLD } from "./low-stock-threshold.js";

const BUSINESS_SETTINGS_ADVISORY_LOCK = 432432;
const publicFields = ["businessName", "supportEmail", "supportPhone", "whatsappUrl", "businessAddress"] as const;

export type BusinessSettingsInput = {
  expectedVersion: number | null;
  businessName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  whatsappUrl: string | null;
  businessAddress: string | null;
  lowStockThreshold: number;
};

export type BusinessSettingsPublic = Pick<BusinessSettingsInput, typeof publicFields[number]>;
export type BusinessSettingsRecord = BusinessSettingsPublic & { lowStockThreshold: number; version: number; createdAt: Date; updatedAt: Date };
type SettingsRow = Record<string, unknown>;

function invalid(code: string): never {
  throw new UnprocessableEntityException({ code });
}

function cleanText(value: unknown, maximumLength: number, fieldCode: string, emptyAsNull: boolean): string | null {
  if (value === null && emptyAsNull) return null;
  if (typeof value !== "string") return invalid(fieldCode);
  const normalized = value.trim();
  if (!normalized && emptyAsNull) return null;
  if (!normalized || Array.from(normalized).length > maximumLength || /\p{Cc}/u.test(normalized)) return invalid(fieldCode);
  return normalized;
}

function normalizeInput(input: BusinessSettingsInput): Omit<BusinessSettingsInput, "expectedVersion"> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("BUSINESS_SETTINGS_INPUT_INVALID");
  if (input.expectedVersion !== null && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) return invalid("BUSINESS_SETTINGS_VERSION_INVALID");
  if (!Number.isInteger(input.lowStockThreshold) || input.lowStockThreshold < MIN_LOW_STOCK_THRESHOLD || input.lowStockThreshold > MAX_LOW_STOCK_THRESHOLD)
    return invalid("LOW_STOCK_THRESHOLD_INVALID");

  const businessName = cleanText(input.businessName, 200, "BUSINESS_NAME_INVALID", false)!;
  const supportEmailText = cleanText(input.supportEmail, 320, "SUPPORT_EMAIL_INVALID", true);
  const emailSeparator = supportEmailText?.lastIndexOf("@") ?? -1;
  const supportEmail = supportEmailText && emailSeparator > 0
    ? supportEmailText.slice(0, emailSeparator) + "@" + supportEmailText.slice(emailSeparator + 1).toLowerCase()
    : supportEmailText;
  if (supportEmail && !isEmail(supportEmail, { allow_display_name: false, require_tld: true })) return invalid("SUPPORT_EMAIL_INVALID");

  const supportPhone = cleanText(input.supportPhone, 16, "SUPPORT_PHONE_INVALID", true);
  if (supportPhone && !/^\+[1-9]\d{7,14}$/.test(supportPhone)) return invalid("SUPPORT_PHONE_INVALID");

  const whatsappText = cleanText(input.whatsappUrl, 2048, "WHATSAPP_URL_INVALID", true);
  const whatsappUrl = whatsappText ? normalizeWhatsAppUrl(whatsappText) : null;
  const businessAddress = cleanText(input.businessAddress, 500, "BUSINESS_ADDRESS_INVALID", true);

  return { businessName, supportEmail, supportPhone, whatsappUrl, businessAddress, lowStockThreshold: input.lowStockThreshold };
}

function normalizeWhatsAppUrl(value: string): string {
  try {
    const url = new URL(value);
    const safeOrigin = url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash;
    const waMe = url.hostname === "wa.me" && /^\/[1-9]\d{7,14}$/.test(url.pathname) && !url.search;
    const apiSend = url.hostname === "api.whatsapp.com" && url.pathname === "/send" && [...url.searchParams.keys()].length === 1 &&
      /^\+[1-9]\d{7,14}$/.test(`+${url.searchParams.get("phone") ?? ""}`);
    if (!safeOrigin || (!waMe && !apiSend)) return invalid("WHATSAPP_URL_INVALID");
    return url.href;
  } catch {
    return invalid("WHATSAPP_URL_INVALID");
  }
}

function mapRecord(row: SettingsRow): BusinessSettingsRecord {
  return {
    businessName: String(row.businessName),
    supportEmail: row.supportEmail === null ? null : String(row.supportEmail),
    supportPhone: row.supportPhone === null ? null : String(row.supportPhone),
    whatsappUrl: row.whatsappUrl === null ? null : String(row.whatsappUrl),
    businessAddress: row.businessAddress === null ? null : String(row.businessAddress),
    lowStockThreshold: Number(row.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD),
    version: Number(row.version),
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(String(row.updatedAt)),
  };
}

@Injectable()
export class BusinessSettingsService {
  constructor(@Inject(DATABASE) private readonly database: Database | undefined) {}

  private db(): Database {
    if (!this.database) throw new ServiceUnavailableException({ code: "DATABASE_UNAVAILABLE" });
    return this.database;
  }

  private async queryRows(executor: Pick<Database, "execute">, query: ReturnType<typeof sql>): Promise<SettingsRow[]> {
    return (await executor.execute(query)).rows as SettingsRow[];
  }

  async ownerSettings(): Promise<BusinessSettingsRecord | null> {
    const row = (await this.queryRows(this.db(), sql`
      select business_name as "businessName", support_email as "supportEmail", support_phone as "supportPhone",
        whatsapp_url as "whatsappUrl", support_address as "businessAddress", low_stock_threshold as "lowStockThreshold", version,
        created_at as "createdAt", updated_at as "updatedAt"
      from store_settings where id=1
    `))[0];
    return row ? mapRecord(row) : null;
  }

  async publicSettings(): Promise<BusinessSettingsPublic | null> {
    const row = (await this.queryRows(this.db(), sql`
      select business_name as "businessName", support_email as "supportEmail", support_phone as "supportPhone",
        whatsapp_url as "whatsappUrl", support_address as "businessAddress"
      from store_settings where id=1 and length(btrim(business_name)) > 0
    `))[0];
    if (!row) return null;
    return {
      businessName: String(row.businessName),
      supportEmail: row.supportEmail === null ? null : String(row.supportEmail),
      supportPhone: row.supportPhone === null ? null : String(row.supportPhone),
      whatsappUrl: row.whatsappUrl === null ? null : String(row.whatsappUrl),
      businessAddress: row.businessAddress === null ? null : String(row.businessAddress),
    };
  }

  async update(input: BusinessSettingsInput, actor: AdminCredential | McpWriteActor): Promise<BusinessSettingsRecord> {
    const value = normalizeInput(input);
    const integrationActor = "kind" in actor && actor.kind === "mcp-integration" ? actor : null;
    if (integrationActor) assertMcpWriteScopes(integrationActor, "update_business_settings");
    if (integrationActor && (!integrationActor.integrationId || !integrationActor.clientId || !integrationActor.requestId)) throw new ConflictException({ code: "MCP_ACTOR_INVALID" });
    const actorAdminId = integrationActor ? null : (actor as AdminCredential).adminId;
    return this.db().transaction(async (tx) => {
      await runMcpWriteTransactionEntryHook(integrationActor ?? undefined, { kind: "drizzle", handle: tx });
      await tx.execute(sql`select pg_advisory_xact_lock(${BUSINESS_SETTINGS_ADVISORY_LOCK})`);
      const current = (await this.queryRows(tx, sql`
        select business_name as "businessName", support_email as "supportEmail", support_phone as "supportPhone",
          whatsapp_url as "whatsappUrl", support_address as "businessAddress", low_stock_threshold as "lowStockThreshold", version,
          created_at as "createdAt", updated_at as "updatedAt"
        from store_settings where id=1 for update
      `))[0];
      const currentVersion = current ? Number(current.version) : null;
      if (input.expectedVersion === null ? current !== undefined : currentVersion !== input.expectedVersion)
        throw new ConflictException({ code: "BUSINESS_SETTINGS_VERSION_CONFLICT", currentVersion });

      const saved = input.expectedVersion === null
        ? (await this.queryRows(tx, sql`
          insert into store_settings(id,business_name,support_email,support_phone,whatsapp_url,support_address,low_stock_threshold,version,updated_by)
          values(1,${value.businessName},${value.supportEmail},${value.supportPhone},${value.whatsappUrl},${value.businessAddress},${value.lowStockThreshold},1,${actorAdminId})
          returning business_name as "businessName", support_email as "supportEmail", support_phone as "supportPhone",
            whatsapp_url as "whatsappUrl", support_address as "businessAddress", low_stock_threshold as "lowStockThreshold", version,
            created_at as "createdAt", updated_at as "updatedAt"
        `))[0]
        : (await this.queryRows(tx, sql`
          update store_settings set business_name=${value.businessName}, support_email=${value.supportEmail},
            support_phone=${value.supportPhone}, whatsapp_url=${value.whatsappUrl}, support_address=${value.businessAddress}, low_stock_threshold=${value.lowStockThreshold},
            version=version+1, updated_by=${actorAdminId}, updated_at=clock_timestamp()
          where id=1 and version=${input.expectedVersion}
          returning business_name as "businessName", support_email as "supportEmail", support_phone as "supportPhone",
            whatsapp_url as "whatsappUrl", support_address as "businessAddress", low_stock_threshold as "lowStockThreshold", version,
            created_at as "createdAt", updated_at as "updatedAt"
        `))[0];
      if (!saved) throw new ConflictException({ code: "BUSINESS_SETTINGS_VERSION_CONFLICT", currentVersion });

      const changedFields = current
        ? [...publicFields.filter((field) => current[field] !== value[field]), ...(Number(current.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD) !== value.lowStockThreshold ? ["lowStockThreshold"] : [])]
        : [...publicFields, "lowStockThreshold"];
      const action = current ? "business_settings.updated" : "business_settings.created";
      await tx.execute(sql`
        insert into audit_events(actor_admin_id,action,entity_type,entity_id,details)
        values(${actorAdminId},${action},'business_settings','1',${JSON.stringify({ version: Number(saved.version), changedFields, ...(integrationActor ? { actorType: integrationActor.kind, integrationId: integrationActor.integrationId, clientId: integrationActor.clientId, requestId: integrationActor.requestId, tool: "update_business_settings", ...(integrationActor.operationIdentity ? { operationIdentity: integrationActor.operationIdentity } : {}) } : {}) })}::jsonb)
      `);
      const result = mapRecord(saved);
      await runMcpWriteTransactionHook(integrationActor ?? undefined, { kind: "drizzle", handle: tx }, result);
      return result;
    });
  }
}
