import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { DatabaseModule } from "./database/database.module.js";
import { CatalogueModule } from "./catalogue/catalogue.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { PoliciesModule } from "./policies/policies.module.js";
import { CommerceModule } from "./commerce/commerce.module.js";
import { ProvidersModule } from "./providers/providers.module.js";
import { AdminAuthModule } from "./admin-auth/admin-auth.module.js";
import { APP_GUARD } from "@nestjs/core";
import { AdminNamespaceGuard } from "./admin-auth/admin-namespace.guard.js";
import { NotificationsController } from "./notifications/notifications.controller.js";
import { NotificationsService } from "./notifications/notifications.service.js";
import { SettingsModule } from "./settings/settings.module.js";
import { CustomersModule } from "./customers/customers.module.js";
import { AnalyticsModule } from "./analytics/analytics.module.js";
import { McpModule } from "./mcp/mcp.module.js";
import { CustomerAuthModule } from "./customer-auth/customer-auth.module.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule, CatalogueModule, InventoryModule, PoliciesModule, CommerceModule, ProvidersModule, SettingsModule, CustomersModule, AnalyticsModule, McpModule, CustomerAuthModule],
  controllers: [AppController, NotificationsController],
  providers: [NotificationsService, { provide: APP_GUARD, useClass: AdminNamespaceGuard }],
})
export class AppModule {}
