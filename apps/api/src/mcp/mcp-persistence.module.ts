import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { McpPersistenceService } from "./mcp-persistence.service.js";

@Module({ imports: [DatabaseModule], providers: [McpPersistenceService], exports: [McpPersistenceService] })
export class McpPersistenceModule {}
