import { BadRequestException, Controller, Get, Header, Inject, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { CustomersService } from "./customers.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Controller("admin/customers")
@UseGuards(AdminBffGuard)
export class AdminCustomersController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService, @Inject(AdminAuthService) private readonly auth: AdminAuthService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async list(@Query() query: unknown, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    return { data: await this.customers.list(parseListQuery(query)) };
  }

  @Get("correction-targets")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async correctionTargets(@Query() query: unknown, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    const parsed = parseCorrectionTargetQuery(query);
    return { data: await this.customers.correctionTargets(parsed) };
  }

  @Get(":customerId")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async detail(@Param("customerId") id: string, @Query() query: unknown, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    const page = parsePagination(query, 20);
    if (!query || typeof query !== "object" || Array.isArray(query) || Object.keys(query).some((key) => !["page", "pageSize"].includes(key))) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
    return { data: await this.customers.detail(id, page.page, page.pageSize) };
  }
}

function parseCorrectionTargetQuery(input: unknown) {
  const page = parsePagination(input, 25);
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["page", "pageSize", "q", "excludeCustomerId"].includes(key))) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
  const q = raw.q === undefined ? undefined : typeof raw.q === "string" && raw.q.trim().length <= 120 && !raw.q.includes("\0") ? raw.q.trim() : null;
  const excludeCustomerId = raw.excludeCustomerId === undefined ? undefined : typeof raw.excludeCustomerId === "string" && UUID.test(raw.excludeCustomerId) ? raw.excludeCustomerId : null;
  if (q === null || excludeCustomerId === null) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
  return { ...page, ...(q ? { q } : {}), ...(excludeCustomerId ? { excludeCustomerId } : {}) };
}

@Controller("admin/orders")
@UseGuards(AdminBffGuard)
export class CustomerAssociationController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService, @Inject(AdminAuthService) private readonly auth: AdminAuthService) {}

  @Post(":orderReference/customer-association/correction")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async correct(@Param("orderReference") orderReference: string, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request, true);
    const body = (request as AuthRequest & { body?: unknown }).body;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException({ code: "CUSTOMER_ASSOCIATION_CORRECTION_INVALID" });
    const raw = body as Record<string, unknown>;
    const allowed = new Set(["expectedCustomerId", "targetCustomerId", "action", "reasonCode"]);
    if (Object.keys(raw).some((key) => !allowed.has(key)) || typeof raw.reasonCode !== "string" ||
      !(raw.expectedCustomerId === null || typeof raw.expectedCustomerId === "string")) throw new BadRequestException({ code: "CUSTOMER_ASSOCIATION_CORRECTION_INVALID" });
    const createSeparateProfile = raw.action === "create_separate_profile";
    if ((!createSeparateProfile && raw.action !== undefined) || (createSeparateProfile && raw.targetCustomerId !== undefined) ||
      (!createSeparateProfile && typeof raw.targetCustomerId !== "string")) throw new BadRequestException({ code: "CUSTOMER_ASSOCIATION_CORRECTION_INVALID" });
    return { data: await this.customers.correctAssociation({
      orderReference, expectedCustomerId: raw.expectedCustomerId, targetCustomerId: raw.targetCustomerId as string | undefined,
      createSeparateProfile, reasonCode: raw.reasonCode, actorAdminId: actor.adminId,
    }) };
  }
}

function parseListQuery(input: unknown) {
  const page = parsePagination(input, 25);
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["page", "pageSize", "q"].includes(key))) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
  const q = raw.q === undefined ? undefined : typeof raw.q === "string" && raw.q.trim().length <= 120 ? raw.q.trim() : null;
  if (q === null) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
  return { ...page, ...(q ? { q } : {}) };
}

function parsePagination(input: unknown, fallback: number) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
  const raw = input as Record<string, unknown>;
  const read = (value: unknown, max: number, defaultValue: number) => {
    if (value === undefined) return defaultValue;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed > max) throw new BadRequestException({ code: "ADMIN_CUSTOMER_QUERY_INVALID" });
    return parsed;
  };
  return { page: read(raw.page, 10_000, 1), pageSize: read(raw.pageSize, 100, fallback) };
}
