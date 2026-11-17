import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { DatabaseModule } from "./database/database.module.js";
import { CatalogueModule } from "./catalogue/catalogue.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { PoliciesModule } from "./policies/policies.module.js";
import { CommerceModule } from "./commerce/commerce.module.js";
import { ProvidersModule } from "./providers/providers.module.js";

@Module({
  imports: [DatabaseModule, CatalogueModule, InventoryModule, PoliciesModule, CommerceModule, ProvidersModule],
  controllers: [AppController],
})
export class AppModule {}
