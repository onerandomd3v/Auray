import { Module } from "@nestjs/common";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { McpController } from "./mcp.controller.js";
import { McpPersistenceModule } from "./mcp-persistence.module.js";
import { McpService } from "./mcp.service.js";

@Module({ imports: [AdminAuthModule, McpPersistenceModule], controllers: [McpController], providers: [McpService], exports: [McpService] })
export class McpModule {}
