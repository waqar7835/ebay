import { CallHandler, ExecutionContext, HttpException, Injectable, Logger, NestInterceptor } from "@nestjs/common";
import type { Request } from "express";
import { tap, type Observable } from "rxjs";
import type { JwtPayload } from "../auth/jwt.strategy";

const logger = new Logger("LogInAs");

/** One log line per change tried while the Admin is logged in as someone else, with how it ended. */
export function logImpersonatedRequest(req: Request & { user?: JwtPayload }, outcome: string): void {
  const imp = req.user?.imp;
  if (!imp || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  logger.log(`Admin ${imp.sub} as user ${req.user!.sub} (${req.user!.email}): ${req.method} ${req.originalUrl} → ${outcome}`);
}

/**
 * "Log in as" (2026-12-07): every change made while the Admin is logged in as someone else goes to the server log with
 * its outcome ("Admin X as user Y: PATCH /orders/… → 200"). Reads are not logged. Global (APP_INTERCEPTOR), so it runs
 * after the guards: a request a guard refuses is logged by NotImpersonatingGuard (its own refusals) or not at all.
 */
@Injectable()
export class ImpersonationLogInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const req = context.switchToHttp().getRequest<Request & { user?: JwtPayload }>();
    if (!req.user?.imp) return next.handle();
    return next.handle().pipe(
      tap({
        next: () => logImpersonatedRequest(req, "done"),
        error: (err: unknown) =>
          logImpersonatedRequest(req, `failed (${err instanceof HttpException ? err.getStatus() : 500}${err instanceof Error ? `: ${err.message}` : ""})`),
      }),
    );
  }
}
