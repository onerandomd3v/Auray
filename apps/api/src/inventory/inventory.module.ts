import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module.js";
import { InventoryReservationService } from "./inventory-reservation.service.js";

@Module({
  imports: [DatabaseModule],
  providers: [InventoryReservationService],
  exports: [InventoryReservationService],
})
export class InventoryModule {}
