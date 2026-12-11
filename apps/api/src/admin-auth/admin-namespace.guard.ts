import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import {
  AdminAuthService,
  type AuthRequest,
  type AdminCredential,
  verifyBffHeaders,
} from "./admin-auth.service.js";

export type AdminRoutePolicy = "outside_admin" | "restricted_auth" | "owner";
const restrictedAuthRoutes = new Set([
  "POST admin/auth/login",
  "POST admin/auth/mfa/verify",
  "POST admin/auth/mfa/recovery",
  "POST admin/auth/mfa/recovery-enrollment",
  "POST admin/auth/mfa/recovery-enrollment/confirm",
  "POST admin/auth/password/forgot",
  "POST admin/auth/password/reset",
  "POST admin/auth/email/verify",
]);

function pathValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return value;
  if (value === undefined || value === null) return [""];
  return [];
}

export function adminRoutePolicy(
  controllerPath: unknown,
  handlerPath: unknown,
  requestMethod: string,
): AdminRoutePolicy {
  const controllers = pathValues(controllerPath).map((path) => path.replace(/^\/+|\/+$/g, ""));
  const handlers = pathValues(handlerPath).map((path) => path.replace(/^\/+|\/+$/g, ""));
  if (controllers.length === 0 || handlers.length === 0) return "owner";
  const routes = controllers.flatMap((controller) => handlers.map((handler) =>
    [controller, handler].filter(Boolean).join("/").toLowerCase(),
  ));
  const adminRoutes = routes.flatMap((route) => {
    const segments = route.split("/").filter(Boolean);
    const adminIndex = segments.indexOf("admin");
    return adminIndex < 0 ? [] : [segments.slice(adminIndex).join("/")];
  });
  if (adminRoutes.length === 0)
    return "outside_admin";
  const method = requestMethod.toUpperCase();
  return adminRoutes.length === routes.length && adminRoutes.every((route) => restrictedAuthRoutes.has(`${method} ${route}`))
    ? "restricted_auth"
    : "owner";
}

@Injectable()
export class AdminNamespaceGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const controllerPath = this.reflector.get(PATH_METADATA, context.getClass());
    const handlerPath = this.reflector.get(PATH_METADATA, context.getHandler());
    const request = context.switchToHttp().getRequest<AuthRequest & { adminCredential?: AdminCredential }>();
    const policy = adminRoutePolicy(
      controllerPath,
      handlerPath,
      request.method,
    );
    if (policy === "outside_admin") return true;
    const response = context.switchToHttp().getResponse<{ setHeader(name: string, value: string): void }>();
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    if (!verifyBffHeaders(request)) throw new UnauthorizedException();
    if (policy === "restricted_auth") return true;
    request.adminCredential = await this.auth.authenticate(request);
    return true;
  }
}
