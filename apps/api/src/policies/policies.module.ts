import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { PolicyController } from "./policy.controller.js";
import { AdminPolicyController } from "./admin-policy.controller.js";
import { PolicyService } from "./policy.service.js";
import { AdminAuthModule } from "../admin-auth/admin-auth.module.js";

@Module({
  imports: [DatabaseModule, AdminAuthModule],
  controllers: [PolicyController, AdminPolicyController],
  providers: [PolicyService],
  exports: [PolicyService],
})
export class PoliciesModule {}
