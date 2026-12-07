import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";
import type { JwtPayload } from "../../auth/jwt.strategy";
import { logImpersonatedRequest } from "../impersonation-log.interceptor";

/**
 * "Log in as" (2026-12-07): the Admin can do anything the account can, except change its own login details — password,
 * name and picture (`/users/me…`). Method-level, after JwtAuthGuard; runs before upload interceptors, so nothing is stored.
 */
@Injectable()
export class NotImpersonatingGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { user?: JwtPayload }>();
    if (req.user?.imp) {
      logImpersonatedRequest(req, "refused (403: own profile/password)");
      throw new ForbiddenException("You can't change this user's own profile or password while logged in as them.");
    }
    return true;
  }
}
