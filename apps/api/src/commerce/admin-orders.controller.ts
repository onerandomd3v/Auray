import { BadRequestException, Controller, Get, Inject, Param, Post, Query, Req, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { AdminOrdersService, fulfilmentQueueStates } from "./admin-orders.service.js";

const orderStates = ["pending", "confirmed", "completed", "on_hold", "cancelled"];
const paymentStates = ["pending", "paid", "partially_refunded", "refund_pending", "refunded", "failed", "cancelled", "disputed", "underpaid", "on_hold"];

@Controller("admin/orders")
@UseGuards(AdminBffGuard)
export class AdminOrdersController {
  constructor(
    @Inject(AdminOrdersService) private readonly orders: AdminOrdersService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get()
  async list(@Query() query: unknown, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    return { data: await this.orders.list(parseQuery(query)) };
  }

  @Get("fulfilment-queue")
  async fulfilmentQueue(@Query() query: unknown, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    return { data: await this.orders.fulfilmentQueue(parseFulfilmentQuery(query)) };
  }

  @Get(":orderReference")
  async detail(@Param("orderReference") reference: string, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    return { data: await this.orders.get(reference) };
  }

  @Post(":orderReference/guest-access/reissue")
  async reissueGuestAccess(@Param("orderReference") _reference: string, @Req() request: AuthRequest): Promise<never> {
    await this.auth.authenticate(request, true);
    // Support-verification and secure-handoff policies require owner approval. Keep this route
    // fail-closed even for authenticated owners until both policies are approved and implemented.
    throw new ServiceUnavailableException({ code: "GUEST_ORDER_RECOVERY_DISABLED" });
  }
}

export function parseFulfilmentQuery(input: unknown) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((key) => !["status", "page", "pageSize"].includes(key))) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  const status = raw.status === undefined ? "unfulfilled" : raw.status;
  if (typeof status !== "string" || !(fulfilmentQueueStates as readonly string[]).includes(status)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  return { status: status as typeof fulfilmentQueueStates[number], page: readInteger(raw.page, 1, 1_000_000, 1), pageSize: readInteger(raw.pageSize, 1, 100, 20) };
}

export function parseQuery(input: unknown) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  const raw = input as Record<string, unknown>;
  const allowed = new Set(["page", "pageSize", "q", "orderStatus", "productPaymentStatus"]);
  if (Object.keys(raw).some((key) => !allowed.has(key))) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  const page = readInteger(raw.page, 1, 1_000_000, 1);
  const pageSize = readInteger(raw.pageSize, 1, 100, 3);
  const q = raw.q === undefined ? undefined : typeof raw.q === "string" && raw.q.length <= 120 ? raw.q.trim() : null;
  const orderStatus = optionalValue(raw.orderStatus, orderStates);
  const productPaymentStatus = optionalValue(raw.productPaymentStatus, paymentStates);
  if (q === null || orderStatus === null || productPaymentStatus === null) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  return { page, pageSize, ...(q ? { q } : {}), ...(orderStatus ? { orderStatus } : {}), ...(productPaymentStatus ? { productPaymentStatus } : {}) };
}

function readInteger(value: unknown, minimum: number, maximum: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw new BadRequestException({ code: "ADMIN_ORDER_QUERY_INVALID" });
  return number;
}
function optionalValue<T extends string>(value: unknown, allowed: readonly T[]): T | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "string" && allowed.includes(value as T) ? value as T : null;
}
