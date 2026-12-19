import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { CustomerAuthModule } from "../customer-auth/customer-auth.module.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";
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
import { AdminOrdersController } from "./admin-orders.controller.js";
import { AdminOrdersService } from "./admin-orders.service.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule, CustomerAuthModule, InventoryModule, PoliciesModule, ProvidersModule],
  controllers: [CheckoutController, PaymentController, RefundController, AdminFulfilmentController, AdminOrdersController],
  providers: [
    CommerceService,
    PaymentService,
    RefundService,
    FulfilmentService,
    AdminOrdersService,
    { provide: DENY_ORDER_OPERATOR_AUTHORIZER, useValue: { authorize: async () => null } },
  ],
  exports: [CommerceService, AdminOrdersService, FulfilmentService, RefundService],
})
export class CommerceModule {}
