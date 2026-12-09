import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Role } from "@ebay-order-management/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { resolveCompanyId } from "../common/company-scope.util";
import { canSetOrderPrices } from "../common/admin-access.util";
import type { JwtPayload } from "../auth/jwt.strategy";
import { AdvancesService } from "./advances.service";
import { AdvanceDto } from "./dto/advance.dto";
import { AdvanceSettingsDto } from "./dto/advance-settings.dto";

/**
 * Account Holder advances (2026-11-25). Managed by the company Admin and partners (portal); an Account Holder reads
 * its own balance and history.
 */
@ApiTags("account-holder-advances")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("account-holder-advances")
export class AdvancesController {
  constructor(private readonly advances: AdvancesService) {}

  @Get("me")
  mine(@CurrentUser() user: JwtPayload) {
    assertAccountHolder(user);
    return this.advances.summary(resolveCompanyId(user), user.sub);
  }

  @Get("me/ledger")
  myLedger(@CurrentUser() user: JwtPayload, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    assertAccountHolder(user);
    return this.advances.ledger(resolveCompanyId(user), user.sub, ...paging(page, pageSize));
  }

  /** Company dashboard: every Account Holder's balance, pending dropship amount and remaining — lowest first. */
  @Get("overview")
  overview(@CurrentUser() user: JwtPayload, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    assertCanManage(user);
    return this.advances.overview(resolveCompanyId(user), ...paging(page, pageSize));
  }

  @Patch("settings")
  settings(@CurrentUser() user: JwtPayload, @Body() dto: AdvanceSettingsDto) {
    assertCanManage(user);
    return this.advances.setThreshold(resolveCompanyId(user), dto.lowBalanceThreshold);
  }

  @Get(":userId/ledger")
  ledger(
    @CurrentUser() user: JwtPayload,
    @Param("userId", ParseUUIDPipe) userId: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    assertCanManage(user);
    return this.advances.ledger(resolveCompanyId(user), userId, ...paging(page, pageSize));
  }

  @Get(":userId")
  list(@CurrentUser() user: JwtPayload, @Param("userId", ParseUUIDPipe) userId: string) {
    assertCanManage(user);
    return this.advances.summary(resolveCompanyId(user), userId);
  }

  @Post(":userId")
  create(@CurrentUser() user: JwtPayload, @Param("userId", ParseUUIDPipe) userId: string, @Body() dto: AdvanceDto) {
    assertCanManage(user);
    return this.advances.create(resolveCompanyId(user), userId, dto, user.sub);
  }

  @Patch(":userId/:advanceId")
  update(
    @CurrentUser() user: JwtPayload,
    @Param("userId", ParseUUIDPipe) userId: string,
    @Param("advanceId", ParseUUIDPipe) advanceId: string,
    @Body() dto: AdvanceDto,
  ) {
    assertCanManage(user);
    return this.advances.update(resolveCompanyId(user), userId, advanceId, dto, user.sub);
  }

  @Delete(":userId/:advanceId")
  remove(
    @CurrentUser() user: JwtPayload,
    @Param("userId", ParseUUIDPipe) userId: string,
    @Param("advanceId", ParseUUIDPipe) advanceId: string,
  ) {
    assertCanManage(user);
    return this.advances.remove(resolveCompanyId(user), userId, advanceId, user.sub);
  }
}

/** The company Admin and partners (like order prices); never the backoffice. */
function assertCanManage(user: JwtPayload) {
  if (!canSetOrderPrices(user)) throw new ForbiddenException("Only the company Admin and partners manage advances");
}

function assertAccountHolder(user: JwtPayload) {
  if (user.realm !== "portal" || !user.roles.includes(Role.ACCOUNT_HOLDER)) {
    throw new ForbiddenException("Only Account Holders have an advance");
  }
}

/** page ≥ 1, pageSize 1–100 (default 20). */
function paging(page?: string, pageSize?: string): [number, number] {
  const p = Math.max(1, Math.floor(Number(page)) || 1);
  const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
  return [p, size];
}
