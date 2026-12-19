import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  Res,
  ValidationPipe,
  type Type,
} from "@nestjs/common";
import { Type as TransformType } from "class-transformer";
import { isIP } from "node:net";
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsIn,
  IsArray,
  ArrayMaxSize,
  ArrayMinSize,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
  ValidateNested,
} from "class-validator";
import { getPhoneRegions } from "@auray/phone-number";
import { verifyCheckoutClientIpProof } from "@auray/checkout-client-ip";
import { isAssignedCountryCode } from "@auray/geography/countries";
import { hasSubdivisions } from "@auray/geography/subdivisions";
import { ApiExceptionFilter } from "../http/api-exception.filter.js";
import { CommerceService, type CheckoutInput, type CartLineInput, type GuestDetailsInput } from "./commerce.service.js";

const phoneRegionCodes = getPhoneRegions().map(({ country }) => country);

@ValidatorConstraint({ name: "validOrderNote", async: false })
class ValidOrderNoteConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === "string" && !value.includes("\u0000") && Array.from(value).length <= 500;
  }
}

class CartLineDto implements CartLineInput {
  @IsUUID("all") variantId!: string;
  @IsInt() @Min(1) @Max(99) quantity!: number;
}

class CartRequestDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @TransformType(() => CartLineDto)
  items!: CartLineDto[];
}

@ValidatorConstraint({ name: "validDeliveryState", async: false })
class ValidDeliveryStateConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args?: ValidationArguments): boolean {
    if (typeof value !== "string" || value.length > 120) return false;
    if (value.trim().length > 0) return true;
    const country = (args?.object as Record<string, unknown> | undefined)?.country;
    return value === "" && typeof country === "string" && isAssignedCountryCode(country) && !hasSubdivisions(country);
  }
}

class DeliveryAddressDto {
  @IsString() @MinLength(1) @MaxLength(240) line1!: string;
  @IsOptional() @IsString() @MaxLength(240) line2?: string | null;
  @IsString() @MinLength(1) @MaxLength(120) city!: string;
  @IsString() @MaxLength(120) @Validate(ValidDeliveryStateConstraint) state!: string;
  @IsOptional() @IsString() @MaxLength(24) postalCode?: string | null;
  @Matches(/^[A-Z]{2}$/) country!: string;
}

class GuestDetailsDto implements GuestDetailsInput {
  @IsString() @MinLength(1) @MaxLength(240) name!: string;
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(5) @MaxLength(40) phone!: string;
  @IsOptional() @IsString() @MinLength(5) @MaxLength(40) @Matches(/^[+0-9().\s-]+$/) whatsapp?: string;
  @IsOptional() @IsString() @IsIn(phoneRegionCodes) phoneRegion?: string;
  @IsOptional() @IsString() @Validate(ValidOrderNoteConstraint) orderNote?: string | null;
  @ValidateNested() @TransformType(() => DeliveryAddressDto) deliveryAddress!: DeliveryAddressDto;
}

class CheckoutRequestDto implements CheckoutInput {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @TransformType(() => CartLineDto) items!: CartLineDto[];
  @ValidateNested() @TransformType(() => GuestDetailsDto) customer!: GuestDetailsDto;
  @IsUUID("all") acceptedPolicyVersionId!: string;
  @IsBoolean() policyAccepted!: boolean;
}

function bodyPipe(expectedType: Type<unknown>): ValidationPipe {
  return new ValidationPipe({
    expectedType,
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: (errors) => ApiExceptionFilter.validationException(errors),
  });
}

interface Response {
  setHeader(name: string, value: string): this;
  status(code: number): this;
}

interface Request {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}

function privateResponseHeaders(response: Response): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
}

@Controller()
export class CheckoutController {
  constructor(@Inject(CommerceService) private readonly commerce: CommerceService) {}

  @Post("checkouts/preview")
  @HttpCode(200)
  async preview(@Body(bodyPipe(CartRequestDto)) body: CartRequestDto) {
    const result = await this.commerce.preview(body.items);
    return { data: result };
  }

  @Post("checkouts")
  async checkout(
    @Headers("idempotency-key") key: string | undefined,
    @Body(bodyPipe(CheckoutRequestDto)) body: CheckoutRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    privateResponseHeaders(response);
    if (typeof key !== "string" || !/^[\x21-\x7e]{1,160}$/.test(key)) throw new BadRequestException();
    const proof = verifyCheckoutClientIpProof(request.headers, key, process.env);
    // Forwarding headers are rewritten by Caddy, but are deliberately not accepted
    // from this API request. Missing or invalid proofs use the socket peer as fallback.
    const clientAddress = proof.valid ? proof.clientAddress : request.ip;
    if (typeof clientAddress !== "string" || isIP(clientAddress) === 0) throw new BadRequestException();
    const rateLimit = await this.commerce.consumeCheckoutRateLimit(clientAddress);
    if (!rateLimit.allowed) {
      response.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
      throw new HttpException({ code: "RATE_LIMITED" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const customerCredentialsPresent = ["x-customer-session", "x-customer-bff-key", "x-customer-bff-key-id"]
      .some((name) => request.headers[name] !== undefined);
    if (proof.present && !proof.valid || customerCredentialsPresent && !proof.valid) throw new BadRequestException();
    const customerSession = request.headers["x-customer-session"];
    const transport: Request = {
      headers: {
        "x-customer-bff-key-id": request.headers["x-customer-bff-key-id"],
        "x-customer-bff-key": request.headers["x-customer-bff-key"],
      },
    };
    const result = await this.commerce.checkout(key, body, typeof customerSession === "string" ? customerSession : undefined, transport);
    if (result.replay) {
      response.status(200);
      return { data: { orderReference: result.orderReference, recovery: { method: "support" as const } } };
    }
    return { data: result.data };
  }

  @Get("guest/orders/:orderReference")
  async guestOrder(
    @Param("orderReference") orderReference: string,
    @Headers("authorization") authorization: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    privateResponseHeaders(response);
    const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
    return { data: await this.commerce.guestOrder(orderReference, token) };
  }
}
