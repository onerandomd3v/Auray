import { ArgumentsHost, Catch, HttpException, HttpStatus } from "@nestjs/common";
import type { ExceptionFilter } from "@nestjs/common";
import type { ValidationError } from "class-validator";
import { getOrCreateCorrelationId } from "./correlation-id.js";

interface HttpRequest {
  headers: Record<string, string | string[] | undefined>;
  aurayCorrelationId?: string;
  originalUrl?: string;
}

interface HttpResponse {
  setHeader(name: string, value: string): void;
  type(contentType: string): this;
  status(statusCode: number): this;
  json(body: unknown): void;
}

interface Problem {
  type: "about:blank";
  title: string;
  status: number;
  code: string;
  correlationId: string;
  fieldErrors?: Array<{ path: string; code: string; message: string; variantId?: string }>;
  currentPolicy?: { versionId: string; version: number };
  currentVersion?: number | string | null;
  detail?: string;
}

const statusTitles: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

const statusCodes: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "UNPROCESSABLE_CONTENT",
  429: "RATE_LIMITED",
  503: "SERVICE_UNAVAILABLE",
};

const constraintCodes: Record<string, string> = {
  isNotEmpty: "REQUIRED",
  isEmail: "INVALID_EMAIL",
  isUUID: "INVALID_ID",
  isString: "INVALID_TYPE",
  isInt: "INVALID_TYPE",
  isNumber: "INVALID_TYPE",
  isBoolean: "INVALID_TYPE",
  whitelistValidation: "UNKNOWN_PROPERTY",
  nestedValidation: "INVALID_VALUE",
};

const FIELD_ERROR_PATH = /^(?:[A-Za-z_][A-Za-z0-9_-]{0,63})(?:(?:\.(?:[A-Za-z_][A-Za-z0-9_-]{0,63}|(?:0|[1-9][0-9]{0,5})))|(?:\[(?:0|[1-9][0-9]{0,5})\])){0,15}$/;

function flattenValidationErrors(errors: ValidationError[], parent = ""): NonNullable<Problem["fieldErrors"]> {
  return errors.flatMap((error) => {
    const isUnknownProperty = Object.hasOwn(error.constraints ?? {}, "whitelistValidation");
    const path = isUnknownProperty ? parent || "body" : parent ? `${parent}.${error.property}` : error.property;
    const current = Object.keys(error.constraints ?? {}).map((constraint) => ({
      path,
      code: constraintCodes[constraint] ?? "INVALID_VALUE",
      message: "Invalid value.",
    }));
    return [...current, ...flattenValidationErrors(error.children ?? [], path)];
  }).sort((left, right) => left.path.localeCompare(right.path) || left.code.localeCompare(right.code));
}

function safeFieldErrors(value: unknown): Problem["fieldErrors"] {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.path !== "string" || candidate.path.length > 160 || !FIELD_ERROR_PATH.test(candidate.path)) return [];
    const code = typeof candidate.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(candidate.code)
      ? candidate.code
      : "INVALID_VALUE";
    const variantId = typeof candidate.variantId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.variantId)
      ? candidate.variantId
      : undefined;
    return [{ path: candidate.path, code, message: "Invalid value.", ...(variantId ? { variantId } : {}) }];
  });
}

function safeCurrentPolicy(value: unknown): Problem["currentPolicy"] {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.versionId !== "string" || !/^[0-9a-f-]{36}$/i.test(candidate.versionId)) return undefined;
  if (!Number.isSafeInteger(candidate.version) || (candidate.version as number) < 1) return undefined;
  return { versionId: candidate.versionId, version: candidate.version as number };
}

function safeCurrentVersion(value: unknown): Problem["currentVersion"] {
  if (value === null) return null;
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value)) return value;
  return Number.isSafeInteger(value) && (value as number) >= 1 ? value as number : undefined;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  static validationException(errors: ValidationError[]): HttpException {
    return new HttpException({ code: "VALIDATION_FAILED", fieldErrors: flattenValidationErrors(errors) }, HttpStatus.UNPROCESSABLE_ENTITY);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<HttpRequest>();
    const response = context.getResponse<HttpResponse>();
    const correlationId = getOrCreateCorrelationId(request.aurayCorrelationId ?? request.headers["x-correlation-id"]);
    const requestPath = request.originalUrl?.split("?", 1)[0] ?? "";
    if (/^\/(?:v1\/)?checkouts\/?$/.test(requestPath) || /^\/(?:v1\/)?guest\/orders\//.test(requestPath) || /^\/(?:v1\/)?customer\//.test(requestPath)) {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Referrer-Policy", "no-referrer");
    }
    if (/^\/(?:v1\/)?customer\//.test(requestPath)) {
      response.setHeader("Pragma", "no-cache");
      response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    }

    const exceptionBody = exception instanceof HttpException ? exception.getResponse() : undefined;
    const body = typeof exceptionBody === "object" && exceptionBody !== null ? exceptionBody as Record<string, unknown> : {};
    const malformedJson = this.isMalformedJson(exception, body);
    const parserStatus = this.getParserStatus(exception);
    const status = exception instanceof HttpException ? exception.getStatus()
      : parserStatus ?? (malformedJson ? HttpStatus.BAD_REQUEST : HttpStatus.INTERNAL_SERVER_ERROR);
    if (status === HttpStatus.TOO_MANY_REQUESTS && body.code === "RATE_LIMITED" && Number.isSafeInteger(body.retryAfterSeconds)
      && Number(body.retryAfterSeconds) > 0 && Number(body.retryAfterSeconds) <= 86_460) {
      response.setHeader("Retry-After", String(body.retryAfterSeconds));
    }
    const isValidation = body.code === "VALIDATION_FAILED";
    const code = malformedJson ? "MALFORMED_JSON"
      : typeof body.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(body.code) ? body.code
        : status === 500 ? "INTERNAL_ERROR"
          : isValidation ? "VALIDATION_FAILED" : statusCodes[status] ?? "HTTP_ERROR";
    if (/^\/(?:v1\/)?admin\/analytics(?:\/|$)/.test(requestPath)) {
      const safeCode = status === 422 ? "VALIDATION_FAILED"
        : status === 401 ? "OWNER_SESSION_REQUIRED"
          : status === 403 ? "OWNER_ACCESS_DENIED"
            : status >= 500 ? "ANALYTICS_UNAVAILABLE" : code;
      const message = status === 422 ? "The analytics query is invalid."
        : status === 401 ? "Sign in to view analytics."
          : status === 403 ? "You are not authorized to view analytics."
            : status >= 500 ? "Analytics data is temporarily unavailable."
              : "The analytics request could not be completed.";
      response.setHeader("X-Correlation-ID", correlationId);
      response.type("application/json").status(status).json({ error: { code: safeCode, message } });
      return;
    }
    const title = status === 500 ? "Internal Server Error" : statusTitles[status] ?? "Request Failed";
    const problem: Problem = {
      type: "about:blank",
      title,
      status,
      code,
      correlationId,
      ...(malformedJson ? { detail: "Request body must be valid JSON." } : {}),
      ...(safeFieldErrors(body.fieldErrors) !== undefined ? { fieldErrors: safeFieldErrors(body.fieldErrors) } : {}),
      ...(safeCurrentPolicy(body.currentPolicy) !== undefined ? { currentPolicy: safeCurrentPolicy(body.currentPolicy) } : {}),
      ...(safeCurrentVersion(body.currentVersion) !== undefined ? { currentVersion: safeCurrentVersion(body.currentVersion) } : {}),
    };

    response.setHeader("X-Correlation-ID", correlationId);
    response.type("application/problem+json").status(status).json(problem);
  }

  private isMalformedJson(exception: unknown, body: Record<string, unknown>): boolean {
    if (typeof exception !== "object" || exception === null) return false;
    const candidate = exception as { status?: unknown; type?: unknown; cause?: unknown };
    const cause = typeof candidate.cause === "object" && candidate.cause !== null
      ? candidate.cause as { type?: unknown }
      : undefined;
    const messages = Array.isArray(body.message) ? body.message : [body.message];
    const parserMessage = messages.some((message) => typeof message === "string" && /(?:unexpected token|unexpected end|not valid json|json at position|expected property name)/i.test(message));
    return candidate.status === 400 && (candidate.type === "entity.parse.failed" || cause?.type === "entity.parse.failed" || parserMessage);
  }

  private getParserStatus(exception: unknown): number | undefined {
    if (typeof exception !== "object" || exception === null) return undefined;
    const candidate = exception as { status?: unknown; type?: unknown };
    const parserTypes = new Set([
      "entity.parse.failed",
      "entity.too.large",
      "request.aborted",
      "request.size.invalid",
      "encoding.unsupported",
      "charset.unsupported",
      "parameters.too.many",
    ]);
    return typeof candidate.status === "number"
      && candidate.status >= 400
      && candidate.status < 500
      && typeof candidate.type === "string"
      && parserTypes.has(candidate.type)
      ? candidate.status
      : undefined;
  }
}
