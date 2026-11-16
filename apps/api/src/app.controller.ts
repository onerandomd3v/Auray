import { Controller, Get, Inject, Res } from "@nestjs/common";
import { DatabaseReadinessService } from "./database/readiness.js";
import { getHealth, type HealthStatus, type ReadinessStatus } from "./health.js";

interface PassthroughResponse {
  status(code: number): this;
}

@Controller()
export class AppController {
  constructor(private readonly databaseReadiness: DatabaseReadinessService) {}

  @Get("health")
  health(): HealthStatus {
    return getHealth();
  }

  @Get("ready")
  async readiness(@Res({ passthrough: true }) response: PassthroughResponse): Promise<ReadinessStatus> {
    const ready = await this.databaseReadiness.isReady();
    if (!ready) response.status(503);
    return { status: ready ? "ok" : "unavailable", service: "api" };
  }
}

// Keep the runtime token explicit because the tsx test loader does not emit constructor metadata.
Inject(DatabaseReadinessService)(AppController, undefined, 0);
