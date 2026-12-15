import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AnalyticsController } from "./analytics.controller.js";
import { AnalyticsService } from "./analytics.service.js";
import { FinancialAnalyticsService } from "./queries/financial-analytics.service.js";
import { OperationsAnalyticsService } from "./queries/operations-analytics.service.js";

@Module({
  imports: [DatabaseModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService, FinancialAnalyticsService, OperationsAnalyticsService],
})
export class AnalyticsModule {}
