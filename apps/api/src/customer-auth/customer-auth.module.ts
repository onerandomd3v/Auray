import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { CustomerAuthBffGuard } from "./customer-auth-bff.guard.js";
import { CustomerAuthController } from "./customer-auth.controller.js";
import { CUSTOMER_AUTH_ENV, CustomerAuthService } from "./customer-auth.service.js";

@Module({
  imports: [DatabaseModule],
  controllers: [CustomerAuthController],
  providers: [CustomerAuthBffGuard, CustomerAuthService, { provide: CUSTOMER_AUTH_ENV, useFactory: () => process.env }],
  exports: [CustomerAuthService],
})
export class CustomerAuthModule {}
