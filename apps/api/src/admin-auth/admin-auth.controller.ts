import {
  Body,
  Controller,
  Get,
  Inject,
  HttpCode,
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
  @IsString() @MinLength(8) @MaxLength(256) password!: string;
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
  @IsString() @MinLength(8) @MaxLength(256) password?: string;
}
class RecoveryRotationDto {
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
class PasswordResetRequestDto {
  @IsEmail() @MaxLength(320) email!: string;
}
class PasswordResetDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) token!: string;
  @IsString() @Matches(/^(totp|recovery_code)$/) proofType!: "totp" | "recovery_code";
  @IsString() @Matches(/^\d{6}$|^[A-Za-z0-9_-]{22}$/) proof!: string;
  @IsString() @MinLength(8) @MaxLength(256) password!: string;
}
class PasswordChangeDto {
  @IsString() @MinLength(8) @MaxLength(256) currentPassword!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
  @IsString() @MinLength(8) @MaxLength(256) newPassword!: string;
}
class EmailChangeDto {
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(8) @MaxLength(256) currentPassword!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
class EmailVerificationDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) token!: string;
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

  @Post("password/forgot")
  @HttpCode(202)
  forgotPassword(
    @Body(new ValidationPipe({ expectedType: PasswordResetRequestDto })) body: PasswordResetRequestDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.requestPasswordReset(body.email, request);
  }

  @Post("password/reset")
  resetPassword(
    @Body(new ValidationPipe({ expectedType: PasswordResetDto })) body: PasswordResetDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.completePasswordReset(body.token, body.proofType, body.proof, body.password, request);
  }

  @Post("password/change")
  changePassword(
    @Body(new ValidationPipe({ expectedType: PasswordChangeDto })) body: PasswordChangeDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.changePassword(body.currentPassword, body.code, body.newPassword, request);
  }

  @Post("email/change")
  changeEmail(
    @Body(new ValidationPipe({ expectedType: EmailChangeDto })) body: EmailChangeDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.requestEmailChange(body.email, body.currentPassword, body.code, request);
  }

  @Post("email/verify")
  verifyEmail(
    @Body(new ValidationPipe({ expectedType: EmailVerificationDto })) body: EmailVerificationDto,
    @Req() request: HttpAuthRequest,
  ) {
    return this.auth.verifyEmailChange(body.token, request);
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
