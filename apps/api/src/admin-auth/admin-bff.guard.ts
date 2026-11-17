import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { verifyBffHeaders, type AuthRequest } from "./admin-auth.service.js";

@Injectable()
export class AdminBffGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (!verifyBffHeaders(request)) throw new UnauthorizedException();
    return true;
  }
}
