import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Req, UseGuards, ValidationPipe } from "@nestjs/common";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, Matches, MinLength } from "class-validator";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import type { AuthRequest } from "../admin-auth/admin-auth.service.js";
import { McpService } from "./mcp.service.js";

class RegisterClientDto {
  @IsString() @MinLength(1) @MaxLength(512) clientId!: string;
  @IsString() @MinLength(1) @MaxLength(160) name!: string;
  @IsIn(["web", "native"]) applicationType!: "web" | "native";
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @IsString({ each: true }) @MaxLength(2048, { each: true }) redirectUris!: string[];
}

class AccessControlDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) code?: string;
}

class ConsentDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) scopes?: string[];
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) code?: string;
}

class ReduceScopesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsString({ each: true }) scopes!: string[];
}

class ActionDecisionDto {
  @IsIn(["approved", "rejected"]) decision!: "approved" | "rejected";
  @IsString() @MaxLength(256) password!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}

class WriteGateDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsString() @MaxLength(256) password?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) code?: string;
}

@Controller("admin/mcp")
@UseGuards(AdminBffGuard)
export class McpController {
  constructor(@Inject(McpService) private readonly mcp: McpService) {}

  @Get("state") state(@Req() request: AuthRequest) { return this.mcp.ownerState(request); }
  @Get("integrations") integrations(@Req() request: AuthRequest) { return this.mcp.listIntegrations(request); }
  @Post("integrations") register(@Body(new ValidationPipe({ expectedType: RegisterClientDto })) body: RegisterClientDto, @Req() request: AuthRequest) { return this.mcp.registerClient(request, body); }
  @Patch("access") access(@Body(new ValidationPipe({ expectedType: AccessControlDto })) body: AccessControlDto, @Req() request: AuthRequest) { return this.mcp.setOwnerAccess(request, body.enabled, body.password && body.code ? { password: body.password, code: body.code } : undefined); }
  @Patch("writes") writes(@Body(new ValidationPipe({ expectedType: WriteGateDto })) body: WriteGateDto, @Req() request: AuthRequest) { return this.mcp.setOwnerWriteGate(request, body.enabled, body.password && body.code ? { password: body.password, code: body.code } : undefined); }
  @Get("interactions/:uid") interaction(@Param("uid") uid: string, @Req() request: AuthRequest) { return this.mcp.interactionDetails(request, uid); }
  @Post("interactions/:uid") consent(@Param("uid") uid: string, @Body(new ValidationPipe({ expectedType: ConsentDto })) body: ConsentDto, @Req() request: AuthRequest) { return this.mcp.completeInteraction(request, { ...body, uid, scopes: body.scopes ?? [] }); }
  @Patch("integrations/:id/scopes") reduceScopes(@Param("id") id: string, @Body(new ValidationPipe({ expectedType: ReduceScopesDto })) body: ReduceScopesDto, @Req() request: AuthRequest) { return this.mcp.reduceScopes(request, id, body.scopes); }
  @Delete("integrations/:id") revoke(@Param("id") id: string, @Req() request: AuthRequest) { return this.mcp.revoke(request, id); }
  @Get("activity") activity(@Req() request: AuthRequest) { return this.mcp.recentActivity(request); }
  @Get("actions") actions(@Req() request: AuthRequest) { return this.mcp.ownerActions(request); }
  @Get("actions/activity") actionActivity(@Req() request: AuthRequest) { return this.mcp.ownerActionActivity(request); }
  @Get("actions/:id") action(@Param("id") id: string, @Req() request: AuthRequest) { return this.mcp.ownerAction(request, id); }
  @Post("actions/:id/decision") decideAction(@Param("id") id: string, @Body(new ValidationPipe({ expectedType: ActionDecisionDto })) body: ActionDecisionDto, @Req() request: AuthRequest) { return this.mcp.decideOwnerAction(request, id, body); }
}
