import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, UnprocessableEntityException, ValidationPipe, type Type } from "@nestjs/common";
import { Equals, IsInt, IsString, IsUUID, MaxLength, Min, MinLength, ValidateIf } from "class-validator";
import { AdminAuthService, type AuthRequest } from "../admin-auth/admin-auth.service.js";
import { ApiExceptionFilter } from "../http/api-exception.filter.js";
import { PolicyService } from "./policy.service.js";

class SaveDraftDto {
  @IsString() @MinLength(1) @MaxLength(100_000) content!: string;
  @ValidateIf((_body, value) => value !== null)
  @IsInt() @Min(1) expectedRevision!: number | null;
}

class PublishDraftDto {
  @IsInt() @Min(1) expectedRevision!: number;
  @ValidateIf((_body, value) => value !== null)
  @IsUUID() expectedActiveVersionId!: string | null;
  @Equals(true) confirm!: true;
}

function policyBody(expectedType: Type<unknown>): ValidationPipe {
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

@Controller("admin/policies")
export class AdminPolicyController {
  constructor(
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get("draft")
  async draft() {
    return { data: await this.policies.draft() };
  }

  @Get("current")
  async current(@Req() request: AuthRequest) {
    await this.auth.authenticate(request);
    return { data: await this.policies.currentForAdmin() };
  }

  @Put("draft")
  async saveDraft(
    @Body(policyBody(SaveDraftDto)) body: SaveDraftDto,
    @Req() request: AuthRequest,
  ) {
    const actor = await this.auth.authenticate(request);
    return { data: await this.policies.saveDraft(body.content, body.expectedRevision, actor) };
  }

  @Get("draft/preview")
  async preview() {
    return { data: await this.policies.previewDraft() };
  }

  @Post("publish")
  async publish(
    @Body(policyBody(PublishDraftDto)) body: PublishDraftDto,
    @Req() request: AuthRequest,
  ) {
    const actor = await this.auth.authenticate(request);
    return { data: await this.policies.publishDraft(body.expectedRevision, body.expectedActiveVersionId, actor) };
  }

  @Get("history")
  async history(@Query("beforeVersion") beforeVersion?: string) {
    if (beforeVersion !== undefined && (!/^[1-9]\d{0,15}$/.test(beforeVersion) || !Number.isSafeInteger(Number(beforeVersion))))
      throw new UnprocessableEntityException({ code: "POLICY_HISTORY_CURSOR_INVALID" });
    return { data: await this.policies.history(beforeVersion === undefined ? undefined : Number(beforeVersion)) };
  }

  @Get("history/:versionId")
  async version(@Param("versionId") versionId: string) {
    return { data: await this.policies.version(versionId) };
  }
}
