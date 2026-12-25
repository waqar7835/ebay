import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { Transaction } from "sequelize";
import {
  ExternalCreditEntryDto,
  ExternalCreditEntryType,
  ExternalCreditMethod,
  ExternalCreditRequestDto,
  ExternalCreditRequestStatus,
  ExternalCreditsDto,
  Role,
} from "@ebay-order-management/shared";
import { ExternalBuyerProfile } from "../database/models/external-buyer-profile.model";
import { ExternalCreditRequest } from "../database/models/external-credit-request.model";
import { ExternalCreditEntry } from "../database/models/external-credit-entry.model";
import { Order } from "../database/models/order.model";
import { User } from "../database/models/user.model";
import { MailerService } from "../mailer/mailer.service";
import { isCompanyUserWithRole } from "../common/company-user.util";
import { readUpload, uploadContentType } from "../uploads/uploads.util";

/**
 * External buyers' credit (decided 2026-12-09). The balance lives on `external_buyer_profiles.balance` (the buyer's own
 * currency) and only ever changes inside a transaction that locks that row and appends an `external_credit_ledger` entry
 * carrying the balance after it — so the history always adds up to the balance:
 *  - TOPUP: a request (receipt or cash) approved by the company Admin or a partner (who and when is kept on the request);
 *  - ORDER: an order placed from the balance (sale price × qty + the 3PL's resale charge), see OrdersService.createExternal;
 *  - ADJUSTMENT: a signed correction by the Admin / a partner with a required note (orders can't be cancelled).
 */
@Injectable()
export class ExternalCreditsService {
  constructor(
    @InjectModel(ExternalBuyerProfile) private readonly profileModel: typeof ExternalBuyerProfile,
    @InjectModel(ExternalCreditRequest) private readonly requestModel: typeof ExternalCreditRequest,
    @InjectModel(ExternalCreditEntry) private readonly entryModel: typeof ExternalCreditEntry,
    @InjectModel(Order) private readonly orderModel: typeof Order,
    @InjectModel(User) private readonly userModel: typeof User,
    private readonly mailer: MailerService,
  ) {}

  /** Balance, requests and the full history of one buyer, newest first. */
  async summary(companyId: string, userId: string): Promise<ExternalCreditsDto> {
    const user = await this.buyer(companyId, userId);
    const profile = await this.profileModel.findByPk(userId);
    const [requests, entries] = await Promise.all([
      this.requestModel.findAll({ where: { companyId, userId }, order: [["createdAt", "DESC"]] }),
      this.entryModel.findAll({ where: { companyId, userId }, order: [["createdAt", "DESC"], ["id", "DESC"]] }),
    ]);
    const names = await this.namesOf([...requests.map((r) => r.reviewedByUserId), ...entries.map((e) => e.createdByUserId)]);
    const orderIds = entries.map((e) => e.orderId).filter((id): id is string => !!id);
    const orders = orderIds.length
      ? await this.orderModel.unscoped().findAll({ where: { id: orderIds }, attributes: ["id", "ebayOrderRef"] })
      : [];
    const refById = new Map(orders.map((o) => [o.id, o.ebayOrderRef]));
    const userName = displayName(user);
    return {
      userId,
      userName,
      currency: user.currency,
      balance: profile?.balance ?? 0,
      totalAdded: round2(entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0)),
      totalSpent: round2(-entries.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0)),
      requests: requests.map((r) => this.requestDto(r, userName, names)),
      entries: entries.map((e) => this.entryDto(e, names, refById)),
    };
  }

  /** Every request of the company (the approvers' review page), newest first. */
  async listRequests(companyId: string, status?: ExternalCreditRequestStatus): Promise<ExternalCreditRequestDto[]> {
    const requests = await this.requestModel.findAll({
      where: { companyId, ...(status ? { status } : {}) },
      include: [{ model: this.userModel, as: "user", attributes: ["id", "name", "email"] }],
      order: [["createdAt", "DESC"]],
    });
    const names = await this.namesOf(requests.map((r) => r.reviewedByUserId));
    return requests.map((r) => this.requestDto(r, r.user ? displayName(r.user) : "", names));
  }

  async pendingCount(companyId: string): Promise<number> {
    return this.requestModel.count({ where: { companyId, status: ExternalCreditRequestStatus.SUBMITTED } });
  }

  async createRequest(
    companyId: string,
    userId: string,
    input: { amount: number; method: ExternalCreditMethod; note?: string; receiptUrl: string | null },
  ) {
    const user = await this.buyer(companyId, userId);
    if (input.method === ExternalCreditMethod.RECEIPT && !input.receiptUrl) {
      throw new BadRequestException("Attach the payment receipt (image or PDF), or choose Cash");
    }
    const request = await this.requestModel.create({
      companyId,
      userId,
      amount: round2(input.amount),
      currency: user.currency,
      method: input.method,
      receiptUrl: input.method === ExternalCreditMethod.RECEIPT ? input.receiptUrl : null,
      note: input.note?.trim() || null,
      status: ExternalCreditRequestStatus.SUBMITTED,
    });
    return this.requestDto(request, displayName(user), new Map());
  }

  /** The buyer can withdraw its own request while it's still waiting. */
  async cancelRequest(companyId: string, userId: string, requestId: string) {
    const request = await this.requestModel.findOne({ where: { id: requestId, companyId, userId } });
    if (!request) throw new NotFoundException("Request not found");
    if (request.status !== ExternalCreditRequestStatus.SUBMITTED) throw new ConflictException("This request was already reviewed");
    await request.destroy();
  }

  /**
   * Approve (credits the balance + a TOPUP entry) or reject a request. The request row is locked, so two approvers
   * clicking at once can't credit it twice. The reviewer, time and note are kept on the request.
   */
  async review(companyId: string, requestId: string, reviewerId: string, approve: boolean, reviewNote?: string) {
    const sequelize = this.requestModel.sequelize!;
    const request = await sequelize.transaction(async (transaction) => {
      const request = await this.requestModel.findOne({ where: { id: requestId, companyId }, transaction, lock: transaction.LOCK.UPDATE });
      if (!request) throw new NotFoundException("Request not found");
      if (request.status !== ExternalCreditRequestStatus.SUBMITTED) throw new ConflictException("This request was already reviewed");
      request.status = approve ? ExternalCreditRequestStatus.APPROVED : ExternalCreditRequestStatus.REJECTED;
      request.reviewedByUserId = reviewerId;
      request.reviewedAt = new Date();
      request.reviewNote = reviewNote?.trim() || null;
      await request.save({ transaction });
      if (approve) {
        await this.move(companyId, request.userId, request.amount, transaction, {
          type: ExternalCreditEntryType.TOPUP,
          requestId: request.id,
          note: request.note,
          createdByUserId: reviewerId,
          currency: request.currency,
        });
      }
      return request;
    });

    const user = await this.userModel.findByPk(request.userId, { attributes: ["id", "name", "email"] });
    if (user) {
      const amount = `${request.currency} ${request.amount.toFixed(2)}`;
      const outcome = approve ? "approved" : "rejected";
      await this.mailer.send(
        user.email,
        approve ? `Your credit of ${amount} was approved` : `Your credit request of ${amount} was rejected`,
        {
          preview: approve ? `${amount} was added to your balance.` : `Your request of ${amount} was rejected.`,
          heading: `Credit request ${outcome}`,
          paragraphs: [
            approve
              ? "Your credit request was approved and added to your balance."
              : "Your credit request was rejected, so your balance hasn't changed.",
          ],
          details: [["Amount", amount], ...(request.reviewNote ? ([["Note", request.reviewNote]] as Array<[string, string]>) : [])],
          action: { label: "View my credit", url: "/credits" },
        },
      );
    }
    return this.summary(companyId, request.userId);
  }

  async adjust(companyId: string, userId: string, amount: number, note: string, createdByUserId: string) {
    if (!note.trim()) throw new BadRequestException("A note is required for an adjustment");
    const user = await this.buyer(companyId, userId);
    await this.requestModel.sequelize!.transaction((transaction) =>
      this.move(companyId, userId, round2(amount), transaction, {
        type: ExternalCreditEntryType.ADJUSTMENT,
        note: note.trim(),
        createdByUserId,
        currency: user.currency,
      }),
    );
    return this.summary(companyId, userId);
  }

  /**
   * Takes an order's total off the buyer's balance, inside the order's transaction (the profile row is locked first, so
   * two orders at once can't both spend the same credit). Refuses when the balance doesn't cover it.
   */
  async debitForOrder(
    companyId: string,
    userId: string,
    total: number,
    currency: string,
    orderId: string,
    transaction: Transaction,
  ) {
    const profile = await this.lockedProfile(userId, transaction);
    if (round2(profile.balance) < round2(total)) {
      throw new BadRequestException(
        `Your balance (${currency} ${profile.balance.toFixed(2)}) doesn't cover this order (${currency} ${round2(total).toFixed(2)}) — add credit first`,
      );
    }
    await this.move(companyId, userId, -round2(total), transaction, {
      type: ExternalCreditEntryType.ORDER,
      orderId,
      createdByUserId: userId,
      currency,
      note: null,
    });
  }

  async receipt(companyId: string, requestId: string, requester: { sub: string; canApprove: boolean }) {
    const request = await this.requestModel.findOne({ where: { id: requestId, companyId } });
    if (!request || !request.receiptUrl || (!requester.canApprove && request.userId !== requester.sub)) {
      throw new NotFoundException("Receipt not found");
    }
    const buffer = await readUpload(request.receiptUrl);
    if (!buffer) throw new NotFoundException("The receipt file is missing");
    return { buffer, contentType: uploadContentType(request.receiptUrl) };
  }

  /** Creates the profile row for a new buyer (UsersService on invite). */
  async ensureProfile(userId: string, transaction?: Transaction) {
    await this.profileModel.findOrCreate({ where: { userId }, defaults: { userId, balance: 0 }, transaction });
  }

  private async move(
    companyId: string,
    userId: string,
    amount: number,
    transaction: Transaction,
    entry: {
      type: ExternalCreditEntryType;
      currency: string;
      note: string | null;
      createdByUserId: string;
      requestId?: string;
      orderId?: string;
    },
  ) {
    const profile = await this.lockedProfile(userId, transaction);
    const balanceAfter = round2(profile.balance + amount);
    profile.balance = balanceAfter;
    await profile.save({ transaction });
    await this.entryModel.create(
      {
        companyId,
        userId,
        type: entry.type,
        amount,
        balanceAfter,
        currency: entry.currency,
        requestId: entry.requestId ?? null,
        orderId: entry.orderId ?? null,
        note: entry.note,
        createdByUserId: entry.createdByUserId,
      },
      { transaction },
    );
  }

  private async lockedProfile(userId: string, transaction: Transaction) {
    await this.profileModel.findOrCreate({ where: { userId }, defaults: { userId, balance: 0 }, transaction });
    return (await this.profileModel.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE }))!;
  }

  private async buyer(companyId: string, userId: string) {
    if (!(await isCompanyUserWithRole(this.userModel, companyId, userId, Role.EXTERNAL_BUYER))) {
      throw new NotFoundException("External user not found");
    }
    return (await this.userModel.findByPk(userId, { attributes: ["id", "name", "email", "currency"] }))!;
  }

  private async namesOf(ids: (string | null)[]) {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    const users = unique.length ? await this.userModel.findAll({ where: { id: unique }, attributes: ["id", "name", "email"] }) : [];
    return new Map(users.map((u) => [u.id, displayName(u)]));
  }

  private requestDto(r: ExternalCreditRequest, userName: string, names: Map<string, string>): ExternalCreditRequestDto {
    return {
      id: r.id,
      userId: r.userId,
      userName,
      amount: r.amount,
      currency: r.currency,
      method: r.method,
      hasReceipt: !!r.receiptUrl,
      note: r.note,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      reviewedByName: r.reviewedByUserId ? (names.get(r.reviewedByUserId) ?? "Deleted user") : null,
      reviewedAt: r.reviewedAt ? new Date(r.reviewedAt).toISOString() : null,
      reviewNote: r.reviewNote,
    };
  }

  private entryDto(e: ExternalCreditEntry, names: Map<string, string>, refById: Map<string, string>): ExternalCreditEntryDto {
    return {
      id: e.id,
      type: e.type,
      amount: e.amount,
      balanceAfter: e.balanceAfter,
      currency: e.currency,
      requestId: e.requestId,
      orderId: e.orderId,
      orderRef: e.orderId ? (refById.get(e.orderId) ?? null) : null,
      note: e.note,
      createdByName: e.createdByUserId ? (names.get(e.createdByUserId) ?? "Deleted user") : null,
      createdAt: e.createdAt.toISOString(),
    };
  }
}

export function assertBuyer(user: { realm: string; roles: Role[] }) {
  if (user.realm !== "portal" || !user.roles.includes(Role.EXTERNAL_BUYER)) {
    throw new ForbiddenException("Only External users have a credit balance");
  }
}

function displayName(user: { name: string | null; email: string }) {
  return user.name || user.email;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
