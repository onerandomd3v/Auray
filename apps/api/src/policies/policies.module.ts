import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { PolicyController } from "./policy.controller.js";
import { PolicyService } from "./policy.service.js";

@Module({
  imports: [DatabaseModule],
  controllers: [PolicyController],
  providers: [PolicyService],
  exports: [PolicyService],
})
export class PoliciesModule {}
