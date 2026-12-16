import { Module } from "@nestjs/common";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { AdminBusinessSettingsController, PublicBusinessSettingsController } from "./business-settings.controller.js";
import { BusinessSettingsService } from "./business-settings.service.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule],
  controllers: [AdminBusinessSettingsController, PublicBusinessSettingsController],
  providers: [BusinessSettingsService],
  exports: [BusinessSettingsService],
})
export class SettingsModule {}
