import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { DatabaseModule } from "./database/database.module.js";
import { CatalogueModule } from "./catalogue/catalogue.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { PoliciesModule } from "./policies/policies.module.js";

@Module({
  imports: [DatabaseModule, CatalogueModule, InventoryModule, PoliciesModule],
  controllers: [AppController],
})
export class AppModule {}
