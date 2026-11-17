import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AdminAuthController } from "./admin-auth.controller.js";
import { AdminBffGuard } from "./admin-bff.guard.js";
import { AdminAuthService } from "./admin-auth.service.js";
import { AdminNamespaceGuard } from "./admin-namespace.guard.js";

@Module({
  imports: [DatabaseModule],
  controllers: [AdminAuthController],
  providers: [AdminAuthService, AdminBffGuard, AdminNamespaceGuard],
  exports: [AdminAuthService, AdminBffGuard, AdminNamespaceGuard],
})
export class AdminAuthModule {}
