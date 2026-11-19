import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { InventoryModule } from "../inventory/inventory.module.js";
import { PoliciesModule } from "../policies/policies.module.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { CheckoutController } from "./checkout.controller.js";
import { CommerceService, DENY_ORDER_OPERATOR_AUTHORIZER } from "./commerce.service.js";
import { PaymentController } from "./payment.controller.js";
import { PaymentService } from "./payment.service.js";
import { RefundController } from "./refund.controller.js";
import { RefundService } from "./refund.service.js";

@Module({
  imports: [DatabaseModule, InventoryModule, PoliciesModule, ProvidersModule],
  controllers: [CheckoutController, PaymentController, RefundController],
  providers: [
    CommerceService,
    PaymentService,
    RefundService,
    { provide: DENY_ORDER_OPERATOR_AUTHORIZER, useValue: { authorize: async () => null } },
  ],
  exports: [CommerceService],
})
export class CommerceModule {}
