import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AdminCatalogueController, CatalogueController } from "./catalogue.controller.js";
import { CatalogueService } from "./catalogue.service.js";
import { CatalogueOwnerGuard, CATALOGUE_OWNER_AUTHORIZER } from "./owner-auth.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { AdminAuthService } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule],
  controllers: [CatalogueController, AdminCatalogueController],
  providers: [
    CatalogueService,
    CatalogueOwnerGuard,
    AdminBffGuard,
    { provide: CATALOGUE_OWNER_AUTHORIZER, useExisting: AdminAuthService },
  ],
})
export class CatalogueModule {}
