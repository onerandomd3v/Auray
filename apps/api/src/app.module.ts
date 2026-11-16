import { Module } from "@nestjs/common";
import { AppController } from "./app.controller.js";
import { DATABASE_POOL, DatabaseReadinessService, createReadinessPool } from "./database/readiness.js";

@Module({
  controllers: [AppController],
  providers: [
    { provide: DATABASE_POOL, useFactory: createReadinessPool },
    DatabaseReadinessService,
  ],
})
export class AppModule {}
