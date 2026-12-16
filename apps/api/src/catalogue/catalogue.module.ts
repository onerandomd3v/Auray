import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AdminCatalogueController, CatalogueController } from "./catalogue.controller.js";
import { CatalogueService } from "./catalogue.service.js";
import { CatalogueOwnerGuard, CATALOGUE_OWNER_AUTHORIZER } from "./owner-auth.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { AdminAuthService } from "../admin-auth/admin-auth.service.js";
import { AdminBffGuard } from "../admin-auth/admin-bff.guard.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { ProductMediaService } from "./product-media.service.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule, ProvidersModule],
  controllers: [CatalogueController, AdminCatalogueController],
  providers: [
    CatalogueService,
    ProductMediaService,
    CatalogueOwnerGuard,
    AdminBffGuard,
    { provide: CATALOGUE_OWNER_AUTHORIZER, useExisting: AdminAuthService },
  ],
  exports: [CatalogueService, ProductMediaService],
})
export class CatalogueModule {}
