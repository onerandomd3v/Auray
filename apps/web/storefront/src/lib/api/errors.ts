import type { FieldError, Problem } from "./types";

/** Error codes the UI branches on (docs/api/public-commerce-api.md → Errors and client handling). */
export type ApiErrorCode =
  | "VALIDATION_FAILED"
  | "POLICY_VERSION_STALE"
  | "AVAILABILITY_CHANGED"
  | "CHECKOUT_ALREADY_IN_PROGRESS"
  | "GUEST_ORDER_NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "NOT_FOUND"
  | "NETWORK_ERROR"
  | (string & {});

/** A failed API call, normalised from RFC 9457 Problem Details. Safe to show `message` to customers. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly correlationId: string | null;
  readonly fieldErrors: FieldError[];
  readonly retryAfterSeconds: number | null;
  readonly problem: Problem | null;

  constructor(init: {
    status: number;
    code: ApiErrorCode;
    message: string;
    correlationId?: string | null;
    fieldErrors?: FieldError[];
    retryAfterSeconds?: number | null;
    problem?: Problem | null;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.correlationId = init.correlationId ?? null;
    this.fieldErrors = init.fieldErrors ?? [];
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.problem = init.problem ?? null;
  }

  static fromProblem(problem: Problem, retryAfterSeconds: number | null = null): ApiError {
    return new ApiError({
      status: problem.status,
      code: problem.code,
      message: problem.title,
      correlationId: problem.correlationId,
      fieldErrors: problem.fieldErrors,
      retryAfterSeconds,
      problem,
    });
  }
}

export function isProblem(value: unknown): value is Problem {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.status === "number" && typeof v.code === "string" && typeof v.title === "string";
}

/** Parses a Retry-After header given in seconds or as an HTTP date. */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
}

/** Customer-facing copy for each error code (wording from DESIGN.md → Key UI copy). */
export function errorMessage(error: ApiError): string {
  switch (error.code) {
    case "POLICY_VERSION_STALE":
      return "Our Legal and Policies collection was updated. Please read the latest version and accept it to place your order.";
    case "AVAILABILITY_CHANGED":
      return "Some items in your bag changed while you were checking out. Please review your bag.";
    case "CHECKOUT_ALREADY_IN_PROGRESS":
      return "Your order is already being placed. Please wait a moment before trying again.";
    case "RATE_LIMITED":
      return error.retryAfterSeconds
        ? `Too many attempts. Please try again in ${error.retryAfterSeconds} seconds.`
        : "Too many attempts. Please try again shortly.";
    case "GUEST_ORDER_NOT_FOUND":
      return "We couldn't find that order. Check that you used the full link from your confirmation email.";
    case "VALIDATION_FAILED":
      return "Please check the highlighted details.";
    case "NETWORK_ERROR":
    case "SERVICE_UNAVAILABLE":
      return "We couldn't reach the store just now. Please try again.";
    default:
      return "Something went wrong. Please try again.";
  }
}
