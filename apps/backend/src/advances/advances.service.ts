import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { Op, QueryTypes, Transaction } from "sequelize";
import {
  AccountHolderAdvanceEntryType,
  AccountHolderAdvanceLedgerPage,
  AccountHolderAdvanceOverviewPage,
  AccountHolderAdvancesDto,
  Currency,
  DEFAULT_CURRENCY,
  OrderStatus,
  Role,
  UserStatus,
} from "@ebay-order-management/shared";
import { AccountHolderAdvance } from "../database/models/account-holder-advance.model";
import { AccountHolderAdvanceUsage } from "../database/models/account-holder-advance-usage.model";
import { AccountHolderAdvanceEntry } from "../database/models/account-holder-advance-entry.model";
import { Company } from "../database/models/company.model";
import { Invoice } from "../database/models/invoice.model";
import { Order } from "../database/models/order.model";
import { User } from "../database/models/user.model";
import { UserRoleAssignment } from "../database/models/user-role.model";
import { ExchangeRatesService } from "../exchange-rates/exchange-rates.service";
import { isDropshipOrder } from "../finance/finance.service";
import { AdvanceDto } from "./dto/advance.dto";

interface Pending {
  pending: number;
  pendingThisMonth: number;
  pendingMissingPrice: number;
}

/**
 * Account Holder advances (decided 2026-11-25; reworked 2026-12-09): money an Account Holder pays the company up front
 * to process its DROPSHIP orders. The Admin / partners record each deposit (in the holder's currency); every Account
 * Holder invoice pays its **dropship orders' client buying price** from the balance (oldest deposit first) — stock
 * orders, the company share and shipping never touch it. A deposit any invoice used is locked. Deleting / voiding /
 * re-issuing an invoice gives its part back. Every change is written to the append-only ledger
 * (`account_holder_advance_ledger`) with the balance after it, in the same transaction, with the holder's user row
 * locked so two changes can't interleave.
 *
 * "Pending" is worked out live: the client buying price of the holder's dropship orders not on an invoice yet; it
 * comes off the balance only when they're invoiced.
 */
@Injectable()
export class AdvancesService {
  private readonly logger = new Logger(AdvancesService.name);

  constructor(
    @InjectModel(AccountHolderAdvance) private readonly advanceModel: typeof AccountHolderAdvance,
    @InjectModel(AccountHolderAdvanceUsage) private readonly usageModel: typeof AccountHolderAdvanceUsage,
    @InjectModel(AccountHolderAdvanceEntry) private readonly entryModel: typeof AccountHolderAdvanceEntry,
    @InjectModel(User) private readonly userModel: typeof User,
    @InjectModel(Company) private readonly companyModel: typeof Company,
    @InjectModel(Order) private readonly orderModel: typeof Order,
    private readonly exchangeRates: ExchangeRatesService,
  ) {}

  async summary(companyId: string, accountHolderId: string): Promise<AccountHolderAdvancesDto> {
    const holder = await this.findAccountHolder(companyId, accountHolderId);
    const deposits = await this.advanceModel.findAll({
      where: { companyId, accountHolderId },
      include: [AccountHolderAdvanceUsage, { model: User, as: "createdBy", attributes: ["id", "name", "email"] }],
      order: [
        ["depositDate", "DESC"],
        ["createdAt", "DESC"],
      ],
    });
    const rows = deposits.map((d) => ({
      id: d.id,
      amount: d.amount,
      depositDate: d.depositDate,
      note: d.note,
      used: round2(d.usages.reduce((sum, u) => sum + u.amount, 0)),
      locked: d.usages.length > 0,
      createdByName: d.createdBy ? (d.createdBy.name ?? d.createdBy.email) : null,
      createdAt: new Date(d.createdAt).toISOString(),
    }));
    const totalDeposited = round2(rows.reduce((sum, r) => sum + r.amount, 0));
    const totalUsed = round2(rows.reduce((sum, r) => sum + r.used, 0));
    const balance = round2(totalDeposited - totalUsed);
    const pending = (await this.pendingFor(companyId, [holder])).get(holder.id)!;
    const threshold = await this.threshold(companyId);
    const remaining = round2(balance - pending.pending);
    return {
      currency: holder.currency,
      balance,
      totalDeposited,
      totalUsed,
      ...pending,
      remaining,
      // Only holders that use the advance (any deposit, or dropship orders waiting) can be low.
      lowBalance: (totalDeposited > 0 || pending.pending > 0 || pending.pendingMissingPrice > 0) && remaining < threshold,
      lowBalanceThreshold: threshold,
      deposits: rows,
    };
  }

  /** The holder's ledger, newest first. */
  async ledger(companyId: string, accountHolderId: string, page = 1, pageSize = 20): Promise<AccountHolderAdvanceLedgerPage> {
    await this.findAccountHolder(companyId, accountHolderId);
    const { rows, count } = await this.entryModel.findAndCountAll({
      where: { companyId, accountHolderId },
      order: [
        ["createdAt", "DESC"],
        ["id", "ASC"],
      ],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    return {
      data: rows.map((e) => ({
        id: e.id,
        type: e.type,
        amount: e.amount,
        balanceAfter: e.balanceAfter,
        currency: e.currency,
        invoiceId: e.invoiceId,
        invoiceNumber: e.invoiceNumber,
        note: e.note,
        createdByName: e.createdByName,
        createdAt: new Date(e.createdAt).toISOString(),
      })),
      total: count,
      page,
      pageSize,
    };
  }

  /**
   * Company dashboard: every Account Holder (not disabled) with its balance, live pending dropship amount and what
   * would be left — lowest remaining first.
   */
  async overview(companyId: string, page = 1, pageSize = 20): Promise<AccountHolderAdvanceOverviewPage> {
    const holders = await this.userModel.findAll({
      where: { companyId, status: { [Op.ne]: UserStatus.DISABLED } },
      include: [{ model: UserRoleAssignment, where: { role: Role.ACCOUNT_HOLDER }, attributes: [] }],
      attributes: ["id", "name", "email", "currency"],
    });
    const balances = await this.balances(holders.map((h) => h.id));
    const pending = await this.pendingFor(companyId, holders);
    const threshold = await this.threshold(companyId);
    const rows = holders
      .map((h) => {
        const balance = balances.get(h.id);
        const p = pending.get(h.id)!;
        const remaining = round2((balance ?? 0) - p.pending);
        // Only holders that use the advance (any deposit, or dropship orders waiting) can be low.
        const usesAdvance = balance !== undefined || p.pending > 0 || p.pendingMissingPrice > 0;
        return {
          userId: h.id,
          name: h.name,
          email: h.email,
          currency: h.currency,
          balance: balance ?? 0,
          pending: p.pending,
          pendingMissingPrice: p.pendingMissingPrice,
          remaining,
          lowBalance: usesAdvance && remaining < threshold,
        };
      })
      .sort((a, b) => a.remaining - b.remaining || (a.name ?? a.email).localeCompare(b.name ?? b.email));
    return {
      data: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      pageSize,
      lowBalanceThreshold: threshold,
    };
  }

  async setThreshold(companyId: string, value: number) {
    await this.companyModel.update({ advanceLowBalanceThreshold: round2(value) }, { where: { id: companyId } });
    return { lowBalanceThreshold: round2(value) };
  }

  async create(companyId: string, accountHolderId: string, dto: AdvanceDto, actorId: string) {
    const holder = await this.findAccountHolder(companyId, accountHolderId);
    const actor = await this.actorName(actorId);
    await this.advanceModel.sequelize!.transaction(async (transaction) => {
      await this.lockHolder(accountHolderId, transaction);
      const advance = await this.advanceModel.create(
        {
          companyId,
          accountHolderId,
          amount: round2(dto.amount),
          depositDate: dto.depositDate,
          note: dto.note?.trim() || null,
          createdByUserId: actorId,
        },
        { transaction },
      );
      await this.record(holder, transaction, {
        type: AccountHolderAdvanceEntryType.DEPOSIT,
        amount: advance.amount,
        advanceId: advance.id,
        note: advance.note,
        actorId,
        actor,
      });
    });
    return this.summary(companyId, accountHolderId);
  }

  async update(companyId: string, accountHolderId: string, advanceId: string, dto: AdvanceDto, actorId: string) {
    const holder = await this.findAccountHolder(companyId, accountHolderId);
    const actor = await this.actorName(actorId);
    await this.changeUnused(companyId, accountHolderId, advanceId, async (advance, transaction) => {
      const before = { amount: advance.amount, depositDate: advance.depositDate, note: advance.note };
      advance.amount = round2(dto.amount);
      advance.depositDate = dto.depositDate;
      advance.note = dto.note?.trim() || null;
      await advance.save({ transaction });
      const changes: string[] = [];
      if (before.amount !== advance.amount) changes.push(`amount ${before.amount.toFixed(2)} → ${advance.amount.toFixed(2)}`);
      if (before.depositDate !== advance.depositDate) changes.push(`date ${before.depositDate} → ${advance.depositDate}`);
      if ((before.note ?? "") !== (advance.note ?? "")) changes.push(`note changed`);
      if (!changes.length) return;
      await this.record(holder, transaction, {
        type: AccountHolderAdvanceEntryType.DEPOSIT_EDITED,
        amount: round2(advance.amount - before.amount),
        advanceId: advance.id,
        note: `Deposit of ${before.depositDate}: ${changes.join(", ")}`,
        actorId,
        actor,
      });
    });
    return this.summary(companyId, accountHolderId);
  }

  async remove(companyId: string, accountHolderId: string, advanceId: string, actorId: string) {
    const holder = await this.findAccountHolder(companyId, accountHolderId);
    const actor = await this.actorName(actorId);
    await this.changeUnused(companyId, accountHolderId, advanceId, async (advance, transaction) => {
      const { amount, depositDate, note } = advance;
      await advance.destroy({ transaction });
      await this.record(holder, transaction, {
        type: AccountHolderAdvanceEntryType.DEPOSIT_DELETED,
        amount: -amount,
        advanceId: null,
        note: `Deposit of ${depositDate} deleted${note ? ` (${note})` : ""}`,
        actorId,
        actor,
      });
    });
    return this.summary(companyId, accountHolderId);
  }

  /**
   * What `apply` would take, without saving (the invoice wizard's draft). `editingInvoiceId`: that invoice's own usage
   * counts as available again (it's being re-issued).
   */
  async previewUse(accountHolderId: string, payable: number, editingInvoiceId?: string) {
    const deposits = await this.depositsWithBalance(accountHolderId, editingInvoiceId);
    const balance = round2(deposits.reduce((sum, d) => sum + d.left, 0));
    const used = payable > 0 ? round2(Math.min(balance, payable)) : 0;
    return { used, balanceAfter: round2(balance - used) };
  }

  /**
   * Pays as much of `payable` (the invoice's dropship client prices, capped at its amount due) from the holder's
   * advance as the balance allows, oldest deposit first, recording the usage against the invoice and a ledger entry.
   * Call `releaseInvoice` first when re-issuing.
   */
  async apply(accountHolderId: string, invoice: Invoice, payable: number, transaction: Transaction, actorId: string) {
    const holder = await this.lockHolder(accountHolderId, transaction);
    const deposits = await this.depositsWithBalance(accountHolderId, undefined, transaction);
    const balance = round2(deposits.reduce((sum, d) => sum + d.left, 0));
    let toPay = payable > 0 ? round2(Math.min(balance, payable)) : 0;
    const used = toPay;
    for (const d of deposits) {
      if (toPay <= 0) break;
      const take = round2(Math.min(d.left, toPay));
      if (take <= 0) continue;
      await this.usageModel.create({ advanceId: d.id, invoiceId: invoice.id, amount: take }, { transaction });
      toPay = round2(toPay - take);
    }
    if (used > 0) {
      await this.record(holder, transaction, {
        type: AccountHolderAdvanceEntryType.INVOICE,
        amount: -used,
        invoice,
        note: "Dropship products paid from the advance",
        actorId,
        actor: await this.actorName(actorId),
      });
    }
    return { used, balanceAfter: round2(balance - used) };
  }

  /** Gives back whatever this invoice took from the advance (invoice deleted, voided or being re-issued). */
  async releaseInvoice(invoice: Invoice, transaction: Transaction, actorId: string, reason: string) {
    if (invoice.role !== Role.ACCOUNT_HOLDER) return;
    // Lock first, then read: a second delete / void of the same invoice waits here and then finds nothing to give back.
    const holder = await this.lockHolder(invoice.userId, transaction);
    const usages = await this.usageModel.findAll({ where: { invoiceId: invoice.id }, transaction });
    if (!usages.length) return;
    const amount = round2(usages.reduce((sum, u) => sum + u.amount, 0));
    await this.usageModel.destroy({ where: { invoiceId: invoice.id }, transaction });
    await this.record(holder, transaction, {
      type: AccountHolderAdvanceEntryType.INVOICE_RELEASED,
      amount,
      invoice,
      note: `Invoice ${reason} — given back to the advance`,
      actorId,
      actor: await this.actorName(actorId),
    });
  }

  /**
   * Live: per holder, the client buying price (in the holder's currency) of its DROPSHIP orders that aren't on an
   * Account Holder invoice yet, leaving out cancelled and refunded ones (a dropship order refunded before it's invoiced
   * is never invoiced). Lines still without a client price are counted in `pendingMissingPrice` (orders), not in the
   * amount.
   */
  private async pendingFor(companyId: string, holders: Pick<User, "id" | "currency">[]): Promise<Map<string, Pending>> {
    const result = new Map<string, Pending>(holders.map((h) => [h.id, { pending: 0, pendingThisMonth: 0, pendingMissingPrice: 0 }]));
    if (!holders.length) return result;
    const currencyOf = new Map(holders.map((h) => [h.id, h.currency as Currency]));
    const orders = (
      await this.orderModel.findAll({
        where: {
          companyId,
          accountHolderId: holders.map((h) => h.id),
          accountHolderInvoiceId: null,
          status: { [Op.notIn]: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
        },
      })
    ).filter(isDropshipOrder);
    if (!orders.length) return result;

    let today: Map<string, number> | null = null;
    const todayRate = async (currency: Currency) => {
      if (!today) {
        try {
          today = new Map((await this.exchangeRates.latest()).filter((r) => r.rate).map((r) => [r.currency, r.rate!]));
        } catch (err) {
          this.logger.warn(`Exchange rates unavailable for the advance estimate: ${(err as Error).message}`);
          today = new Map();
        }
      }
      return today.get(currency) ?? (await this.exchangeRates.lastSaved(currency));
    };

    const month = new Date().toISOString().slice(0, 7);
    for (const order of orders) {
      const entry = result.get(order.accountHolderId!)!;
      const currency = currencyOf.get(order.accountHolderId!)!;
      const asEntered = !!order.exchangeRates && order.accountHolderCurrency === currency;
      const rate = order.exchangeRates?.[currency] ?? (await todayRate(currency));
      let amount = 0;
      let missing = false;
      for (const item of order.items) {
        if (asEntered && item.clientTotalOriginal != null) amount += item.clientTotalOriginal;
        else if (item.clientTotalSnapshot != null && rate) amount += item.clientTotalSnapshot / rate;
        else missing = true;
      }
      if (missing) entry.pendingMissingPrice += 1;
      entry.pending = round2(entry.pending + amount);
      if (String(order.orderDate).slice(0, 7) === month) entry.pendingThisMonth = round2(entry.pendingThisMonth + amount);
    }
    return result;
  }

  /** Deposits − usages per holder. */
  private async balances(holderIds: string[]): Promise<Map<string, number>> {
    if (!holderIds.length) return new Map();
    const rows = await this.advanceModel.sequelize!.query<{ account_holder_id: string; balance: string }>(
      `SELECT a.account_holder_id, SUM(a.amount - COALESCE(u.used, 0)) AS balance
       FROM account_holder_advances a
       LEFT JOIN (SELECT advance_id, SUM(amount) AS used FROM account_holder_advance_usages GROUP BY advance_id) u ON u.advance_id = a.id
       WHERE a.account_holder_id IN (:ids) GROUP BY a.account_holder_id`,
      { replacements: { ids: holderIds }, type: QueryTypes.SELECT },
    );
    return new Map(rows.map((r) => [r.account_holder_id, round2(Number(r.balance))]));
  }

  private async threshold(companyId: string) {
    const company = await this.companyModel.findByPk(companyId, { attributes: ["id", "advanceLowBalanceThreshold"] });
    return company?.advanceLowBalanceThreshold ?? 10;
  }

  /** Appends a ledger entry with the balance as it stands now (call after the change, inside its transaction). */
  private async record(
    holder: Pick<User, "id" | "companyId" | "currency">,
    transaction: Transaction,
    e: {
      type: AccountHolderAdvanceEntryType;
      amount: number;
      advanceId?: string | null;
      invoice?: Invoice;
      note: string | null;
      actorId: string | null;
      actor: string | null;
    },
  ) {
    const [row] = await this.advanceModel.sequelize!.query<{ balance: string | null }>(
      `SELECT COALESCE(SUM(a.amount - COALESCE(u.used, 0)), 0) AS balance
       FROM account_holder_advances a
       LEFT JOIN (SELECT advance_id, SUM(amount) AS used FROM account_holder_advance_usages GROUP BY advance_id) u ON u.advance_id = a.id
       WHERE a.account_holder_id = :id`,
      { replacements: { id: holder.id }, type: QueryTypes.SELECT, transaction },
    );
    await this.entryModel.create(
      {
        companyId: holder.companyId,
        accountHolderId: holder.id,
        type: e.type,
        amount: round2(e.amount),
        balanceAfter: round2(Number(row?.balance ?? 0)),
        currency: holder.currency ?? DEFAULT_CURRENCY,
        advanceId: e.advanceId ?? null,
        invoiceId: e.invoice?.id ?? null,
        invoiceNumber: e.invoice?.invoiceNumber ?? null,
        note: e.note,
        createdByUserId: e.actorId,
        createdByName: e.actor,
      },
      { transaction },
    );
  }

  /** Locks the holder's user row: every balance change for one holder runs one at a time. */
  private async lockHolder(accountHolderId: string, transaction: Transaction) {
    const holder = await this.userModel.findByPk(accountHolderId, {
      attributes: ["id", "companyId", "currency"],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!holder) throw new NotFoundException("Account Holder not found");
    return holder;
  }

  /** Name (or email) of a portal user; null when it isn't one (e.g. a backoffice account). */
  private async actorName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const user = await this.userModel.findByPk(userId, { attributes: ["id", "name", "email"] });
    return user ? (user.name ?? user.email) : null;
  }

  /** Deposits oldest first with what's left of each. */
  private async depositsWithBalance(accountHolderId: string, editingInvoiceId?: string, transaction?: Transaction) {
    const deposits = await this.advanceModel.findAll({
      where: { accountHolderId },
      include: [
        {
          model: AccountHolderAdvanceUsage,
          required: false,
          ...(editingInvoiceId ? { where: { invoiceId: { [Op.ne]: editingInvoiceId } } } : {}),
        },
      ],
      order: [
        ["depositDate", "ASC"],
        ["createdAt", "ASC"],
      ],
      transaction,
    });
    return deposits.map((d) => ({
      id: d.id,
      left: round2(d.amount - (d.usages ?? []).reduce((sum, u) => sum + u.amount, 0)),
    }));
  }

  /** Runs `change` on a deposit no invoice has used yet; a used one is locked. */
  private async changeUnused(
    companyId: string,
    accountHolderId: string,
    advanceId: string,
    change: (advance: AccountHolderAdvance, transaction: Transaction) => Promise<unknown>,
  ) {
    await this.advanceModel.sequelize!.transaction(async (transaction) => {
      await this.lockHolder(accountHolderId, transaction);
      const advance = await this.advanceModel.findOne({
        where: { id: advanceId, companyId, accountHolderId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!advance) throw new NotFoundException("Advance not found");
      const used = await this.usageModel.count({ where: { advanceId }, transaction });
      if (used > 0) {
        throw new ConflictException(
          "Part of this advance was already used on an invoice, so it can't be changed — add a new advance instead",
        );
      }
      await change(advance, transaction);
    });
  }

  private async findAccountHolder(companyId: string, userId: string) {
    const user = await this.userModel.findOne({
      where: { id: userId, companyId },
      include: [{ model: UserRoleAssignment, where: { role: Role.ACCOUNT_HOLDER }, attributes: [] }],
    });
    if (!user) throw new BadRequestException("That user isn't an Account Holder in your company");
    return user;
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
