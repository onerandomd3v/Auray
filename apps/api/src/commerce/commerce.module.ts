import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { InventoryModule } from "../inventory/inventory.module.js";
import { PoliciesModule } from "../policies/policies.module.js";
import { CheckoutController } from "./checkout.controller.js";
import { CommerceService, DENY_ORDER_OPERATOR_AUTHORIZER } from "./commerce.service.js";

@Module({
  imports: [DatabaseModule, InventoryModule, PoliciesModule],
  controllers: [CheckoutController],
  providers: [
    CommerceService,
    { provide: DENY_ORDER_OPERATOR_AUTHORIZER, useValue: { authorize: async () => null } },
  ],
  exports: [CommerceService],
})
export class CommerceModule {}
