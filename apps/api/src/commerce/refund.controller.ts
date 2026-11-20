import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Query, Req, UnauthorizedException } from "@nestjs/common";
import { IsBoolean, IsString, Matches, MaxLength, ValidateIf } from "class-validator";
import type { AdminCredential, AuthRequest } from "../admin-auth/admin-auth.service.js";
import { RefundService } from "./refund.service.js";

class CreateRefundDto {
  @IsString() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  paymentAttemptId!: string;

  @IsString() @Matches(/^[1-9][0-9]{0,14}$/)
  amountKobo!: string;

  @IsString() @Matches(/^[A-Za-z0-9_-]{16,160}$/)
  idempotencyKey!: string;

  @ValidateIf((_object, value) => value !== undefined) @IsString() @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  retryOfRefundId?: string;

  @IsBoolean()
  confirmed!: boolean;

  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(500)
  reason?: string;
}

type AuthenticatedRequest = AuthRequest & { adminCredential?: AdminCredential };

@Controller("admin/refunds")
export class RefundController {
  constructor(@Inject(RefundService) private readonly refunds: RefundService) {}

  @Get("review")
  async review(@Query("cursor") cursor?: string) {
    if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 160)) throw new BadRequestException({ code: "REFUND_REVIEW_CURSOR_INVALID" });
    return { data: await this.refunds.listReviewPayments(cursor) };
  }

  @Get("review/:paymentAttemptId/history")
  async history(@Param("paymentAttemptId") paymentAttemptId: string, @Query("cursor") cursor?: string) {
    if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 80)) throw new BadRequestException({ code: "REFUND_AUDIT_CURSOR_INVALID" });
    return { data: await this.refunds.listReviewHistory(paymentAttemptId, cursor) };
  }

  @Post()
  async create(@Body() body: CreateRefundDto, @Req() request: AuthenticatedRequest) {
    const admin = request.adminCredential;
    if (!admin) throw new UnauthorizedException();
    return { data: await this.refunds.create({ ...body, adminId: admin.adminId }) };
  }

  @Get(":refundId")
  async get(@Param("refundId") refundId: string) {
    return { data: await this.refunds.get(refundId) };
  }

  @Post(":refundId/reconcile")
  async reconcile(@Param("refundId") refundId: string, @Req() request: AuthenticatedRequest) {
    const admin = request.adminCredential;
    if (!admin) throw new UnauthorizedException();
    await this.refunds.reconcile(refundId, admin.adminId);
    return { data: await this.refunds.get(refundId) };
  }
}
