import { BadRequestException, Body, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Req, UseGuards, ValidationPipe, type Type } from "@nestjs/common";
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from "class-validator";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { ApiExceptionFilter } from "../http/api-exception.filter.js";
import { FulfilmentService, type FulfilmentStatus } from "./fulfilment.service.js";

class FulfilmentUpdateDto {
  @IsString() @IsIn(["processing", "dispatched", "delivered", "returned"]) status!: string;
  @IsOptional() @IsString() @MaxLength(40) @Matches(/^\d{4}-\d\d-\d\dT/) expectedVersion?: string;
}
class DeliveryQuoteDto {
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) amountKobo!: number;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
}
class QuoteStatusDto { @IsString() @IsIn(["accepted", "declined", "superseded"]) status!: "accepted" | "declined" | "superseded"; }
class DeliveryPaymentDto {
  @IsString() @IsIn(["unpaid", "paid", "waived", "refunded"]) status!: "unpaid" | "paid" | "waived" | "refunded";
  @IsOptional() @IsUUID("all") quoteId?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string | null;
}
function bodyPipe(type: Type<unknown>) { return new ValidationPipe({ expectedType: type, transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true, transformOptions: { enableImplicitConversion: false }, exceptionFactory: (errors) => ApiExceptionFilter.validationException(errors) }); }
function orderRef(value: string) { if (!/^[A-Za-z0-9-]{1,40}$/.test(value)) throw new BadRequestException({ code: "ORDER_REFERENCE_INVALID" }); return value; }

@Controller("admin/orders/:orderReference")
@UseGuards(AdminBffGuard)
export class AdminFulfilmentController {
  constructor(@Inject(FulfilmentService) private readonly fulfilment: FulfilmentService, @Inject(AdminAuthService) private readonly auth: AdminAuthService) {}
  @Get("fulfilment") async read(@Param("orderReference") reference: string, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false); return { data: await this.fulfilment.read(orderRef(reference)) };
  }
  @Patch("fulfilment") async update(@Param("orderReference") reference: string, @Body(bodyPipe(FulfilmentUpdateDto)) body: FulfilmentUpdateDto, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request); return { data: await this.fulfilment.transition(orderRef(reference), body.status as FulfilmentStatus, actor.adminId, body.expectedVersion) };
  }
  @Get("fulfilment/history") async history(@Param("orderReference") reference: string, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false); return await this.fulfilment.history(orderRef(reference));
  }
  @Get("delivery-quotes") async quotes(@Param("orderReference") reference: string, @Req() request: AuthRequest) {
    await this.auth.authenticate(request, false); return await this.fulfilment.quoteHistory(orderRef(reference));
  }
  @Post("delivery-quotes") async createQuote(@Param("orderReference") reference: string, @Body(bodyPipe(DeliveryQuoteDto)) body: DeliveryQuoteDto, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request); return { data: await this.fulfilment.createQuote(orderRef(reference), body, actor.adminId) };
  }
  @Put("delivery-quotes/:quoteId/status") async updateQuote(@Param("orderReference") reference: string, @Param("quoteId", new ParseUUIDPipe()) quoteId: string, @Body(bodyPipe(QuoteStatusDto)) body: QuoteStatusDto, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request); return { data: await this.fulfilment.updateQuote(orderRef(reference), quoteId, body.status, actor.adminId) };
  }
  @Post("delivery-payment-events") async recordDeliveryPayment(@Param("orderReference") reference: string, @Body(bodyPipe(DeliveryPaymentDto)) body: DeliveryPaymentDto, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request); return { data: await this.fulfilment.recordDeliveryPayment(orderRef(reference), body, actor.adminId) };
  }
}
