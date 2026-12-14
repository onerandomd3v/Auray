import { Body, Controller, Get, Header, Inject, Put, Req, UseGuards, ValidationPipe, type Type } from "@nestjs/common";
import { Transform } from "class-transformer";
import { IsEmail, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from "class-validator";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { ApiExceptionFilter } from "../http/api-exception.filter.js";
import { BusinessSettingsService, type BusinessSettingsInput } from "./business-settings.service.js";

class UpdateBusinessSettingsDto implements BusinessSettingsInput {
  @ValidateIf((_body, value) => value !== null)
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  expectedVersion!: number | null;

  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @IsString() @MinLength(1) @Matches(/^[^\p{Cc}]*$/u)
  businessName!: string;

  @ValidateIf((_body, value) => value !== null && value !== "")
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @IsString() @IsEmail({ allow_display_name: false, require_tld: true }) @MaxLength(320)
  supportEmail!: string | null;

  @ValidateIf((_body, value) => value !== null && value !== "")
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @IsString() @Matches(/^\+[1-9]\d{7,14}$/) @MaxLength(16)
  supportPhone!: string | null;

  @ValidateIf((_body, value) => value !== null && value !== "")
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @IsString() @MaxLength(2048)
  whatsappUrl!: string | null;

  @ValidateIf((_body, value) => value !== null && value !== "")
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @IsString() @Matches(/^[^\p{Cc}]*$/u)
  businessAddress!: string | null;

  @IsInt() @Min(0) @Max(100000)
  lowStockThreshold!: number;
}

function settingsBody(expectedType: Type<unknown>): ValidationPipe {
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

@Controller("admin/settings/business")
@UseGuards(AdminBffGuard)
export class AdminBusinessSettingsController {
  constructor(
    @Inject(BusinessSettingsService) private readonly settings: BusinessSettingsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get()
  async read(@Req() request: AuthRequest) {
    await this.auth.authenticate(request, false);
    return { data: await this.settings.ownerSettings() };
  }

  @Put()
  async update(@Body(settingsBody(UpdateBusinessSettingsDto)) body: UpdateBusinessSettingsDto, @Req() request: AuthRequest) {
    const actor = await this.auth.authenticate(request);
    return { data: await this.settings.update(body, actor) };
  }
}

@Controller("store-info")
export class PublicBusinessSettingsController {
  constructor(@Inject(BusinessSettingsService) private readonly settings: BusinessSettingsService) {}

  @Get()
  @Header("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=60")
  async read() {
    return { data: await this.settings.publicSettings() };
  }
}
