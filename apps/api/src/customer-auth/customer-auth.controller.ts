import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Req, UnauthorizedException, UseGuards, ValidationPipe, NotFoundException } from "@nestjs/common";
import { Transform } from "class-transformer";
import { IsEmail, IsString, Matches, MaxLength } from "class-validator";
import { CustomerAuthBffGuard } from "./customer-auth-bff.guard.js";
import { canonicalCustomerEmail, CUSTOMER_CHALLENGE_ID_PATTERN, CustomerAuthRateLimitError, CustomerAuthService, CustomerAuthSessionError, type CustomerAuthRequest } from "./customer-auth.service.js";

class ChallengeDto {
  @Transform(({ value }) => typeof value === "string" ? canonicalCustomerEmail(value) : value)
  @IsEmail() @MaxLength(320) email!: string;
}

class VerifyDto {
  @IsString() @Matches(CUSTOMER_CHALLENGE_ID_PATTERN) challengeId!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

type HttpRequest = CustomerAuthRequest & { headers: Record<string, string | string[] | undefined>; };
type CustomerOrderRequest = HttpRequest & { query?: Record<string, string | string[] | undefined> };

@Controller("customer")
@UseGuards(CustomerAuthBffGuard)
export class CustomerAuthController {
  constructor(@Inject(CustomerAuthService) private readonly auth: CustomerAuthService) {}

  @Post("auth/challenges")
  @HttpCode(202)
  async requestCode(
    @Body(new ValidationPipe({ expectedType: ChallengeDto })) body: ChallengeDto,
    @Req() request: HttpRequest,
  ) {
    try {
      const flow = request.headers["x-customer-auth-flow"];
      return await this.auth.requestCode(body.email, typeof flow === "string" ? flow : "", request);
    } catch (error) {
      if (error instanceof CustomerAuthRateLimitError) throw error;
      throw error;
    }
  }

  @Post("auth/verify")
  @HttpCode(200)
  async verifyCode(
    @Body(new ValidationPipe({ expectedType: VerifyDto })) body: VerifyDto,
    @Req() request: HttpRequest,
  ) {
    try {
      const flow = request.headers["x-customer-auth-flow"];
      const session = await this.auth.verifyCode(body.challengeId, body.code, typeof flow === "string" ? flow : "", request);
      if (!session) throw new UnauthorizedException({ code: "CUSTOMER_AUTH_INVALID" });
      return session;
    } catch (error) {
      if (error instanceof CustomerAuthRateLimitError) throw error;
      if (error instanceof CustomerAuthSessionError) throw new UnauthorizedException({ code: "CUSTOMER_AUTH_INVALID" });
      throw error;
    }
  }

  @Get("session")
  async currentSession(@Req() request: HttpRequest) {
    try {
      const authorization = request.headers.authorization;
      const token = typeof authorization === "string" && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
      return await this.auth.currentSession(token, request);
    } catch (error) {
      if (error instanceof CustomerAuthSessionError) throw new UnauthorizedException({ code: "CUSTOMER_AUTH_REQUIRED" });
      throw error;
    }
  }

  @Delete("session")
  @HttpCode(204)
  async logout(@Req() request: HttpRequest, @Headers("x-csrf-token") csrf: string | undefined) {
    try {
      const authorization = request.headers.authorization;
      const token = typeof authorization === "string" && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
      await this.auth.logout(token, csrf, request);
      return;
    } catch (error) {
      if (error instanceof CustomerAuthSessionError) throw new UnauthorizedException({ code: "CUSTOMER_AUTH_REQUIRED" });
      throw error;
    }
  }

  @Post("orders/:orderReference/claim")
  @HttpCode(204)
  async claimOrder(
    @Param("orderReference") orderReference: string,
    @Headers("authorization") authorization: string | undefined,
    @Headers("x-csrf-token") csrf: string | undefined,
    @Headers("x-guest-order-token") guestToken: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const token = typeof authorization === "string" && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
    try {
      await this.auth.claimOrder(orderReference, token, csrf, guestToken, request);
    } catch (error) {
      if (error instanceof CustomerAuthSessionError) throw new NotFoundException({ code: "CUSTOMER_ORDER_NOT_FOUND" });
      throw error;
    }
  }

  @Get("orders")
  async listOrders(@Req() request: CustomerOrderRequest) {
    const authorization = request.headers.authorization;
    const token = typeof authorization === "string" && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
    const query = request.query ?? {};
    if (Object.keys(query).some((key) => key !== "cursor" && key !== "limit") || Array.isArray(query.cursor) || Array.isArray(query.limit)) throw new UnauthorizedException({ code: "CUSTOMER_ORDER_NOT_FOUND" });
    try {
      return await this.auth.listCustomerOrders(token, query.cursor, query.limit, request);
    } catch (error) {
      if (error instanceof CustomerAuthSessionError) throw new UnauthorizedException({ code: "CUSTOMER_ORDER_NOT_FOUND" });
      throw error;
    }
  }

  @Get("orders/:orderReference")
  async getOrder(@Param("orderReference") reference: string, @Req() request: HttpRequest) {
    const authorization = request.headers.authorization;
    const token = typeof authorization === "string" && /^Bearer [A-Za-z0-9_-]{43}$/.test(authorization) ? authorization.slice(7) : undefined;
    try {
      return { data: await this.auth.getCustomerOrder(reference, token, request) };
    } catch (error) {
      if (error instanceof CustomerAuthSessionError) throw new NotFoundException({ code: "CUSTOMER_ORDER_NOT_FOUND" });
      throw error;
    }
  }
}
