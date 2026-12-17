import { Module } from "@nestjs/common";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { McpController } from "./mcp.controller.js";
import { McpPersistenceModule } from "./mcp-persistence.module.js";
import { McpService } from "./mcp.service.js";
import { AnalyticsModule } from "../analytics/analytics.module.js";
import { CatalogueModule } from "../catalogue/catalogue.module.js";
import { CommerceModule } from "../commerce/commerce.module.js";
import { CustomersModule } from "../customers/customers.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { McpAnalyticsReadService, McpCatalogueReadService, McpCustomerReadService, McpOrderReadService, McpRefundSettingsReadService } from "./mcp-read-services.js";
import { McpWriteAdapters } from "./mcp-write-adapters.js";
import { McpWriteExecutionCoordinator } from "./mcp-write-execution-coordinator.js";

@Module({ imports: [AdminAuthModule, McpPersistenceModule, AnalyticsModule, CatalogueModule, CommerceModule, CustomersModule, SettingsModule], controllers: [McpController], providers: [McpService, McpAnalyticsReadService, McpCatalogueReadService, McpOrderReadService, McpCustomerReadService, McpRefundSettingsReadService, McpWriteAdapters, McpWriteExecutionCoordinator], exports: [McpService] })
export class McpModule {}
