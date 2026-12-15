import { Controller, Get, Header, Inject, Query, Req, UnprocessableEntityException, UseGuards } from "@nestjs/common";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { AnalyticsService } from "./analytics.service.js";
import { parseReportingPeriod } from "./reporting-period.js";

type AnalyticsRequest = AuthRequest & { originalUrl?: string };

@Controller("admin/analytics")
@UseGuards(AdminBffGuard)
export class AnalyticsController {
  constructor(
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get("overview")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async overview(@Query() _query: unknown, @Req() request: AnalyticsRequest) {
    await this.authorizeOwner(request);
    const asOf = new Date();
    const params = strictQuery(request, ["period", "from", "to"]);
    const period = parseReportingPeriod(params, asOf);
    return { data: await this.analytics.getOverview(period, asOf) };
  }

  @Get("trends")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async trends(@Query() _query: unknown, @Req() request: AnalyticsRequest) {
    await this.authorizeOwner(request);
    const asOf = new Date();
    const params = strictQuery(request, ["period", "from", "to", "grain"]);
    const period = parseReportingPeriod(params, asOf);
    return { data: await this.analytics.getTrends(period, params.grain, asOf) };
  }

  @Get("products")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async products(@Query() _query: unknown, @Req() request: AnalyticsRequest) {
    await this.authorizeOwner(request);
    const asOf = new Date();
    const params = strictQuery(request, ["period", "from", "to", "sort", "limit"]);
    const period = parseReportingPeriod(params, asOf);
    const sort = params.sort ?? "revenue";
    if (sort !== "revenue" && sort !== "units") throw invalid();
    return { data: await this.analytics.getProducts(period, sort, parseLimit(params.limit), asOf) };
  }

  @Get("inventory")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async inventory(@Query() _query: unknown, @Req() request: AnalyticsRequest) {
    await this.authorizeOwner(request);
    const asOf = new Date();
    const params = strictQuery(request, ["limit"]);
    return { data: await this.analytics.getInventory(parseLimit(params.limit), asOf) };
  }

  @Get("recent-orders")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async recentOrders(@Query() _query: unknown, @Req() request: AnalyticsRequest) {
    await this.authorizeOwner(request);
    const asOf = new Date();
    const params = strictQuery(request, ["limit"]);
    return { data: await this.analytics.getRecentOrders(parseLimit(params.limit), asOf) };
  }

  private async authorizeOwner(request: AnalyticsRequest): Promise<void> {
    await this.auth.authenticate(request, false);
  }
}

function strictQuery(request: { originalUrl?: string }, allowed: readonly string[]): Record<string, string> {
  const params = new URL(request.originalUrl ?? "", "http://localhost").searchParams;
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of params) {
    if (!allowed.includes(key) || Object.hasOwn(result, key)) throw invalid();
    result[key] = value;
  }
  return result;
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return 10;
  if (!/^[1-9]\d?$/.test(value)) throw invalid();
  const limit = Number(value);
  if (limit < 1 || limit > 10) throw invalid();
  return limit;
}
function invalid(): UnprocessableEntityException { return new UnprocessableEntityException({ code: "VALIDATION_FAILED", message: "The analytics query is invalid." }); }
