import { Module } from "@nestjs/common";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
import { DatabaseModule } from "../database/database.module.js";
import { AdminCustomersController, CustomerAssociationController } from "./customers.controller.js";
import { CustomersService } from "./customers.service.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule],
  controllers: [AdminCustomersController, CustomerAssociationController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
