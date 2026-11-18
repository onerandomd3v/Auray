import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  UseGuards,
  ValidationPipe,
} from "@nestjs/common";
import {
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  Matches,
  ValidateIf,
} from "class-validator";
import { AdminAuthService, type AuthRequest } from "./admin-auth.service.js";
import { AdminBffGuard } from "./admin-bff.guard.js";

class LoginDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
}
class MfaDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) challengeToken!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
class RecoveryDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) challengeToken!: string;
  @IsString() @Matches(/^[A-Za-z0-9_-]{22}$/) recoveryCode!: string;
}
class RecoveryEnrollmentDto {
  @IsString() @Matches(/^\d{6}$/) code!: string;
  @ValidateIf((_body, value) => value !== undefined)
  @IsString() @MinLength(12) @MaxLength(256) password?: string;
}
class RecoveryRotationDto {
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
type HttpAuthRequest = AuthRequest;

@Controller("admin/auth")
@UseGuards(AdminBffGuard)
export class AdminAuthController {
  constructor(
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Post("login")
  login(
    @Body(new ValidationPipe({ expectedType: LoginDto })) body: LoginDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.login(
      body.email,
      body.password,
      request,
    );
  }

  @Post("mfa/verify")
  verify(
    @Body(new ValidationPipe({ expectedType: MfaDto })) body: MfaDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.completeChallenge(body.challengeToken, body.code, request);
  }

  @Post("mfa/recovery")
  recover(
    @Body(new ValidationPipe({ expectedType: RecoveryDto })) body: RecoveryDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.completeRecovery(
      body.challengeToken,
      body.recoveryCode,
      request,
    );
  }

  @Post("mfa/recovery-enrollment")
  recoveryEnrollment(@Req() request: HttpAuthRequest) {
    return this.auth.getRecoveryEnrollment(request);
  }

  @Post("mfa/recovery-enrollment/confirm")
  confirmRecoveryEnrollment(
    @Body(new ValidationPipe({ expectedType: RecoveryEnrollmentDto })) body: RecoveryEnrollmentDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.completeRecoveryEnrollment(body.code, body.password, request);
  }

  @Post("mfa/recovery-codes/rotate")
  rotateRecoveryCodes(
    @Body(new ValidationPipe({ expectedType: RecoveryRotationDto }))
    body: RecoveryRotationDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.rotateRecoveryCodes(request, body.code);
  }

  @Get("session")
  async session(@Req() request: HttpAuthRequest) {
    const credential = await this.auth.authenticate(request, false);
    return { data: { ownerId: credential.adminId, email: credential.email } };
  }

  @Post("logout")
  logout(@Req() request: HttpAuthRequest) {
    return this.auth.logout(request);
  }
}
