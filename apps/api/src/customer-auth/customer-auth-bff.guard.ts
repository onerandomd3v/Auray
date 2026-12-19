import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { parseCustomerBffKeyring } from "./customer-auth-crypto.js";

interface RequestLike { headers: Record<string, string | string[] | undefined>; }

@Injectable()
export class CustomerAuthBffGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (process.env.CUSTOMER_AUTH_ENABLED !== "true") throw new ServiceUnavailableException();
    const request = context.switchToHttp().getRequest<RequestLike>();
    const keyId = request.headers["x-customer-bff-key-id"];
    const supplied = request.headers["x-customer-bff-key"];
    const key = typeof keyId === "string" ? parseCustomerBffKeyring(process.env.CUSTOMER_AUTH_BFF_KEYS).get(keyId) : undefined;
    const decoded = typeof supplied === "string" && /^[A-Za-z0-9_-]{43}$/.test(supplied) ? Buffer.from(supplied, "base64url") : undefined;
    if (!key || !decoded || decoded.length !== 32 || decoded.toString("base64url") !== supplied || !timingSafeEqual(key, decoded)) throw new UnauthorizedException();
    return true;
  }
}
