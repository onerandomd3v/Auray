import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { AnalyticsController } from "./analytics.controller.js";
import { AnalyticsService } from "./analytics.service.js";
import { FinancialAnalyticsService } from "./queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "./queries/operations-analytics.service.js";
import { CustomerAnalyticsService } from "./queries/customer-analytics.service.js";
import { ProductAnalyticsService } from "./queries/product-analytics.service.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, FinancialAnalyticsService, OperationsAnalyticsService, CustomerAnalyticsService, ProductAnalyticsService],
  exports: [AnalyticsService, OperationsAnalyticsService],
})
export class AnalyticsModule {}
