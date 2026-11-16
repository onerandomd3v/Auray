import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { AdminCatalogueController, CatalogueController } from "./catalogue.controller.js";
import { CatalogueService } from "./catalogue.service.js";
import { CatalogueOwnerGuard, CATALOGUE_OWNER_AUTHORIZER, DenyCatalogueOwnerAuthorizer } from "./owner-auth.js";

@Module({
  imports: [DatabaseModule],
  controllers: [CatalogueController, AdminCatalogueController],
  providers: [
    CatalogueService,
    CatalogueOwnerGuard,
    { provide: CATALOGUE_OWNER_AUTHORIZER, useClass: DenyCatalogueOwnerAuthorizer },
  ],
})
export class CatalogueModule {}
