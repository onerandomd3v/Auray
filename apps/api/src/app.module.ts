import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { DatabaseModule } from "./database/database.module.js";
import { CatalogueModule } from "./catalogue/catalogue.module.js";

@Module({
  imports: [DatabaseModule, CatalogueModule],
  controllers: [AppController],
})
export class AppModule {}
