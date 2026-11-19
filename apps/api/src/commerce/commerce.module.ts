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
import { AdminFulfilmentController } from "./fulfilment.controller.js";
import { FulfilmentService } from "./fulfilment.service.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule, InventoryModule, PoliciesModule, ProvidersModule],
  controllers: [CheckoutController, PaymentController, RefundController, AdminFulfilmentController],
  providers: [
    CommerceService,
    PaymentService,
    RefundService,
    FulfilmentService,
    { provide: DENY_ORDER_OPERATOR_AUTHORIZER, useValue: { authorize: async () => null } },
  ],
  exports: [CommerceService],
})
export class CommerceModule {}
