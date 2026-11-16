export type HealthStatus = { status: "ok"; service: "api" };
export type ReadinessStatus = { status: "ok" | "unavailable"; service: "api" };

export function getHealth(): HealthStatus {
  return { status: "ok", service: "api" };
}
