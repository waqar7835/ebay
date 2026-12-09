import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ExternalCreditRequestStatus } from "@ebay-order-management/shared";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { resolveCompanyId } from "../common/company-scope.util";
import { canSetOrderPrices } from "../common/admin-access.util";
import { RECEIPT_TYPES, multerUploadOptions, privateUploadRef } from "../uploads/uploads.util";
import type { JwtPayload } from "../auth/jwt.strategy";
import { ExternalCreditsService, assertBuyer } from "./external-credits.service";
import { CreateCreditRequestDto, CreditAdjustmentDto, ReviewCreditRequestDto } from "./dto/external-credit.dto";

/**
 * External buyers' credit (decided 2026-12-09). The buyer asks for top-ups and reads its own history; the company Admin
 * and partners (like order prices and AH advances) review requests, adjust and read every buyer's history. Portal only.
 */
@ApiTags("external-credits")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("external-credits")
export class ExternalCreditsController {
  constructor(private readonly credits: ExternalCreditsService) {}

  @Get("me")
  mine(@CurrentUser() user: JwtPayload) {
    assertBuyer(user);
    return this.credits.summary(resolveCompanyId(user), user.sub);
  }

  @Post("requests")
  @UseInterceptors(
    FileInterceptor("receipt", multerUploadOptions("receipts", { types: RECEIPT_TYPES, typeError: "The receipt must be a PDF, JPEG, PNG or WebP file" })),
  )
  request(@CurrentUser() user: JwtPayload, @Body() dto: CreateCreditRequestDto, @UploadedFile() file: Express.Multer.File | undefined) {
    assertBuyer(user);
    return this.credits.createRequest(resolveCompanyId(user), user.sub, {
      amount: dto.amount,
      method: dto.method,
      note: dto.note,
      receiptUrl: file ? privateUploadRef("receipts", file.filename) : null,
    });
  }

  @Delete("requests/:id")
  async cancel(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
    assertBuyer(user);
    await this.credits.cancelRequest(resolveCompanyId(user), user.sub, id);
    return { ok: true };
  }

  @Get("requests")
  list(@CurrentUser() user: JwtPayload, @Query("status") status?: ExternalCreditRequestStatus) {
    assertCanApprove(user);
    return this.credits.listRequests(resolveCompanyId(user), status);
  }

  @Get("requests/pending-count")
  async pendingCount(@CurrentUser() user: JwtPayload) {
    assertCanApprove(user);
    return { count: await this.credits.pendingCount(resolveCompanyId(user)) };
  }

  @Get("requests/:id/receipt")
  async receipt(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string) {
    if (user.realm !== "portal") throw new ForbiddenException("Receipts are opened from the portal");
    const { buffer, contentType } = await this.credits.receipt(resolveCompanyId(user), id, {
      sub: user.sub,
      canApprove: canSetOrderPrices(user),
    });
    return new StreamableFile(buffer, { type: contentType, disposition: "inline" });
  }

  @Patch("requests/:id/review")
  review(@CurrentUser() user: JwtPayload, @Param("id", ParseUUIDPipe) id: string, @Body() dto: ReviewCreditRequestDto) {
    assertCanApprove(user);
    return this.credits.review(resolveCompanyId(user), id, user.sub, dto.approve, dto.reviewNote);
  }

  @Get(":userId")
  summary(@CurrentUser() user: JwtPayload, @Param("userId", ParseUUIDPipe) userId: string) {
    assertCanApprove(user);
    return this.credits.summary(resolveCompanyId(user), userId);
  }

  @Post(":userId/adjustments")
  adjust(@CurrentUser() user: JwtPayload, @Param("userId", ParseUUIDPipe) userId: string, @Body() dto: CreditAdjustmentDto) {
    assertCanApprove(user);
    return this.credits.adjust(resolveCompanyId(user), userId, dto.amount, dto.note, user.sub);
  }
}

/** The company Admin and partners; never the backoffice. */
function assertCanApprove(user: JwtPayload) {
  if (!canSetOrderPrices(user)) throw new ForbiddenException("Only the company Admin and partners manage External users' credit");
}
