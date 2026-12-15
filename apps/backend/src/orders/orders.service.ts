import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { Op, Sequelize, Transaction, UniqueConstraintError } from "sequelize";
import { Currency, ExchangeRates, OrderStatus, ProductFulfillmentType, Role, StockMovementType, UserStatus } from "@ebay-order-management/shared";
import { Order } from "../database/models/order.model";
import { OrderItem } from "../database/models/order-item.model";
import { Company } from "../database/models/company.model";
import { Product } from "../database/models/product.model";
import { ProductStock } from "../database/models/product-stock.model";
import { variationName } from "../products/product-label.util";
import { AccountHolderProfile } from "../database/models/account-holder-profile.model";
import { StockOwnerProfile } from "../database/models/stock-owner-profile.model";
import { ThreePlProfile } from "../database/models/three-pl-profile.model";
import { User } from "../database/models/user.model";
import { readUpload, uploadContentType } from "../uploads/uploads.util";
import { PDFDocument } from "pdf-lib";
import { StockLedgerService } from "../stock/stock-ledger.service";
import { StaffProfile } from "../database/models/staff-profile.model";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { SubscriptionsService } from "../subscriptions/subscriptions.service";
import { FinanceService, dropshipNetBuy } from "../finance/finance.service";
import { ExchangeRatesService } from "../exchange-rates/exchange-rates.service";
import type { JwtPayload } from "../auth/jwt.strategy";
import { likeContains, type Paging } from "../common/pagination.util";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderDto } from "./dto/update-order.dto";
import { UpdateOrderStatusDto } from "./dto/update-status.dto";
import { BulkUpdateOrderStatusDto } from "./dto/bulk-update-status.dto";
import { ThreePlFulfillmentDto } from "./dto/three-pl-fulfillment.dto";
import { OrderItemInputDto } from "./dto/order-item.dto";
import { daysInStatus, isOrderStale } from "./order-staleness.util";
import {
  adoptLegacyAmounts,
  cleanManualRates,
  convertOrderAmounts,
  orderCurrencies,
} from "./order-currency.util";
import { isCompanyUserWithRole } from "../common/company-user.util";
import { canSetOrderPrices } from "../common/admin-access.util";
import { OwnerPricingService } from "../owner-pricing/owner-pricing.service";
import { ExternalCreditsService } from "../external-credits/external-credits.service";
import { CreateExternalOrderDto } from "./dto/create-external-order.dto";

// A cancelled order's stock goes back on the shelf. A refunded one only when it's a full STOCK refund and the product
// is coming back (decided 2026-10-12) — see applyStatus.
const TERMINAL_RESTOCK_STATUSES = [OrderStatus.CANCELLED];
// 3PLs no longer see PENDING orders at all (a manager must make that first move), so they only
// ever self-advance PROCESSING -> SHIPPED.
const THREE_PL_ALLOWED_FORWARD: Partial<Record<OrderStatus, OrderStatus>> = {
  [OrderStatus.PROCESSING]: OrderStatus.SHIPPED,
};
const MANAGER_ROLES = [Role.ADMIN, Role.STAFF, Role.SUPER_ADMIN, Role.PLATFORM_STAFF];

interface OrderLine {
  product: Product;
  quantity: number;
  /** DROPSHIP only: the line's buy total in the 3PL's currency; undefined = not sent (keep on edit). */
  buyTotal?: number | null;
  /**
   * The line's client buying price (all units) in the Account Holder's currency; undefined = keep on edit. DROPSHIP: the
   * client price. STOCK: a manual price set by the Admin / a partner, replacing sell × qty (null = automatic).
   */
  clientTotal?: number | null;
}

export interface OrderListFilters {
  accountHolderId?: string;
  threePlId?: string;
  status?: OrderStatus;
  startDate?: string;
  endDate?: string;
  /** eBay order number (case-insensitive, partial). When set, every other filter is ignored. */
  orderRef?: string;
}

@Injectable()
export class OrdersService {
  constructor(
    @InjectModel(Order) private readonly orderModel: typeof Order,
    @InjectModel(OrderItem) private readonly orderItemModel: typeof OrderItem,
    @InjectModel(Company) private readonly companyModel: typeof Company,
    @InjectModel(Product) private readonly productModel: typeof Product,
    @InjectModel(ProductStock) private readonly productStockModel: typeof ProductStock,
    @InjectModel(AccountHolderProfile) private readonly accountHolderProfileModel: typeof AccountHolderProfile,
    @InjectModel(StockOwnerProfile) private readonly stockOwnerProfileModel: typeof StockOwnerProfile,
    @InjectModel(ThreePlProfile) private readonly threePlProfileModel: typeof ThreePlProfile,
    @InjectModel(User) private readonly userModel: typeof User,
    @InjectModel(StaffProfile) private readonly staffProfileModel: typeof StaffProfile,
    @InjectModel(BackofficeStaffProfile) private readonly backofficeStaffProfileModel: typeof BackofficeStaffProfile,
    private readonly subscriptions: SubscriptionsService,
    private readonly financeService: FinanceService,
    private readonly exchangeRatesService: ExchangeRatesService,
    private readonly ownerPricing: OwnerPricingService,
    private readonly externalCredits: ExternalCreditsService,
      private readonly stockLedger: StockLedgerService,
) {}

  /**
   * Whole list when `paging` is null; otherwise one page plus `statusCounts` over every filter except status (for the
   * status cards above the portal list).
   */
  async list(companyId: string, requester: JwtPayload, filters: OrderListFilters = {}, paging: Paging | null = null) {
    // Searching by order number finds the order wherever it is: status, date and user filters are dropped (the
    // requester's own visibility scoping below still applies).
    const orderRef = filters.orderRef?.trim();
    if (orderRef) filters = { orderRef };
    const where: Record<string, unknown> = { companyId };
    const isManager = requester.roles.some((r) => MANAGER_ROLES.includes(r));

    const isThreePl = requester.roles.includes(Role.THREE_PL);
    if (!isManager) {
      if (isExternalBuyerOnly(requester)) where.externalBuyerId = requester.sub;
      else if (requester.roles.includes(Role.ACCOUNT_HOLDER)) where.accountHolderId = requester.sub;
      else if (requester.roles.includes(Role.STOCK_OWNER)) where.id = await this.orderIdsForStockOwner(requester.sub);
      else if (isThreePl) where.threePlId = requester.sub;
    } else {
      if (filters.accountHolderId) where.accountHolderId = filters.accountHolderId;
      if (filters.threePlId) where.threePlId = filters.threePlId;
    }

    // 3PLs only ever see an order once it's been assigned to them and has left PENDING — a manager
    // makes the initial PENDING -> PROCESSING move.
    const threePlOnly = isThreePl && !isManager;
    if (threePlOnly) where.status = { [Op.ne]: OrderStatus.PENDING };
    if (filters.startDate || filters.endDate) {
      const orderDate: Record<symbol, string> = {};
      if (filters.startDate) orderDate[Op.gte] = filters.startDate;
      if (filters.endDate) orderDate[Op.lte] = filters.endDate;
      where.orderDate = orderDate;
    }
    // Managers and 3PLs (who can see a dropship 3PL's notes) also find an order by text in its notes.
    if (orderRef) {
      if (this.canSeeComments(isManager, requester)) {
        Object.assign(where, {
          [Op.or]: [{ ebayOrderRef: { [Op.iLike]: likeContains(orderRef) } }, { threePlNotes: { [Op.iLike]: likeContains(orderRef) } }],
        });
      } else where.ebayOrderRef = { [Op.iLike]: likeContains(orderRef) };
    }
    // Everything but the status filter: what the status counts are taken over.
    const countWhere = { ...where };
    if (filters.status && !(threePlOnly && filters.status === OrderStatus.PENDING)) where.status = filters.status;
    // A 3PL's "all statuses" list is the statuses on its count cards: no CANCELLED orders either.
    else if (threePlOnly && !filters.status) where.status = { [Op.notIn]: [OrderStatus.PENDING, OrderStatus.CANCELLED] };

    const staleOrderDays = await this.staleOrderDays(companyId);
    const now = new Date();
    const visible = async (orders: Order[]) => {
      const buyerNames = await this.externalBuyerNames(orders);
      return orders.map((order) => ({
        ...this.withStaleness(order, staleOrderDays, now, isManager, requester),
        externalBuyerName: order.externalBuyerId ? (buyerNames.get(order.externalBuyerId) ?? null) : null,
      }));
    };
    // Newest order date first; createdAt then id break ties so pages never overlap.
    const sort: [string, string][] = [
      ["orderDate", "DESC"],
      ["createdAt", "DESC"],
      ["id", "ASC"],
    ];
    if (!paging) return visible(await this.orderModel.findAll({ where, order: sort }));

    // The default scope joins items (hasMany), so count and group on the bare table.
    const [rows, total, grouped, noTracking] = await Promise.all([
      this.orderModel.findAll({ where, order: sort, limit: paging.pageSize, offset: paging.offset }),
      this.orderModel.unscoped().count({ where }),
      this.orderModel.unscoped().count({ where: countWhere, group: ["status"] }),
      this.orderModel.unscoped().count({
        where: {
          ...countWhere,
          [Op.and]: [
            { status: { [Op.in]: [OrderStatus.SHIPPED, OrderStatus.DELIVERED] } },
            { [Op.or]: [{ trackingNumber: null }, Sequelize.where(Sequelize.fn("btrim", Sequelize.col("tracking_number")), "")] },
          ],
        },
      }),
    ]);
    const statusCounts: Record<string, number> = Object.fromEntries(Object.values(OrderStatus).map((st) => [st, 0]));
    for (const g of grouped as unknown as { status: string; count: number }[]) statusCounts[g.status] = Number(g.count);
    statusCounts.NO_TRACKING = noTracking;
    return { data: await visible(rows), total, page: paging.page, pageSize: paging.pageSize, statusCounts };
  }

  /** External buyers' names (email when unnamed) for these orders. */
  private async externalBuyerNames(orders: Order[]) {
    const ids = [...new Set(orders.map((o) => o.externalBuyerId).filter((id): id is string => !!id))];
    const users = ids.length ? await this.userModel.findAll({ where: { id: ids }, attributes: ["id", "name", "email"] }) : [];
    return new Map(users.map((u) => [u.id, u.name || u.email]));
  }

  /** Orders with at least one item from this Stock Owner. */
  private async orderIdsForStockOwner(stockOwnerId: string): Promise<string[]> {
    const items = await this.orderItemModel.findAll({ attributes: ["orderId"], where: { stockOwnerId } });
    return [...new Set(items.map((i) => i.orderId))];
  }

  /** Order comments are notes for the 3PL: only managers and 3PLs receive them. */
  private canSeeComments(isManager: boolean, requester: JwtPayload) {
    return isManager || requester.roles.includes(Role.THREE_PL);
  }

  /** GET /orders/:id — the order as this requester may see it. */
  async getForRequester(companyId: string, requester: JwtPayload, id: string) {
    const order = await this.get(companyId, id);
    const isManager = requester.roles.some((r) => MANAGER_ROLES.includes(r));
    if (!isManager && !this.canPartnerSee(order, requester)) throw new NotFoundException("Order not found");
    const json = order.toJSON() as Order;
    const buyerNames = await this.externalBuyerNames([order]);
    return this.forExternalBuyer(
      {
        ...json,
        items: this.visibleItems(json.items, isManager, requester),
        comments: this.canSeeComments(isManager, requester) ? json.comments : null,
        threePlNotes: this.canSeeComments(isManager, requester) ? json.threePlNotes : null,
        // Same audience as the buy price: managers and the 3PL.
        threePlDiscountPercent: this.canSeeComments(isManager, requester) ? json.threePlDiscountPercent : null,
        // As on the list, so a row edited in place (orders list price popup) can show its new profit.
        companyProfit: isManager ? this.financeService.companyProfit(order) : undefined,
        externalBuyerName: order.externalBuyerId ? (buyerNames.get(order.externalBuyerId) ?? null) : null,
      },
      isManager,
      requester,
    );
  }

  /**
   * What an External buyer receives of its own order (decided 2026-12-09): what it paid — each line's price
   * (clientTotal*, its currency), the 3PL charge (threePlPriceCharged*) and the total (ebayNetProceeds*) — but none of
   * the company's figures (Stock Owner prices / cost, the 3PL's payout, comments, notes).
   */
  private forExternalBuyer<T extends Record<string, unknown> & { items: unknown[] }>(json: T, isManager: boolean, requester: JwtPayload): T {
    if (isManager || !isExternalBuyerOnly(requester)) return json;
    return {
      ...json,
      items: (json.items as Record<string, unknown>[]).map((i) => ({
        ...i,
        sellPriceSnapshot: null,
        sellPriceOriginal: null,
        buyPriceSnapshot: null,
        buyPriceOriginal: null,
        stockOwnerCostSnapshot: null,
        stockOwnerCostOriginal: null,
        stockOwnerPayoutModeSnapshot: null,
        stockOwnerSharePercentSnapshot: null,
        buyTotalSnapshot: null,
        buyTotalOriginal: null,
        stockOwnerId: null,
      })),
      threePlPayoutSnapshot: null,
      threePlPayoutOriginal: null,
      threePlCurrency: null,
      threePlDiscountPercent: null,
      comments: null,
      threePlNotes: null,
    };
  }

  /**
   * Whether a non-manager may open this order — the same orders its list shows (security audit 2026-11-13: GET
   * /orders/:id used to only check the company). Account Holder: its own orders; Stock Owner: orders with one of its
   * items; 3PL: orders assigned to it, once past PENDING.
   */
  private canPartnerSee(order: Order, requester: JwtPayload): boolean {
    const roles = requester.roles;
    if (roles.includes(Role.EXTERNAL_BUYER) && order.externalBuyerId === requester.sub) return true;
    if (roles.includes(Role.ACCOUNT_HOLDER) && order.accountHolderId === requester.sub) return true;
    if (roles.includes(Role.STOCK_OWNER) && order.items.some((i) => i.stockOwnerId === requester.sub)) return true;
    return this.isAssignedThreePl(order, requester);
  }

  /** The order's own 3PL, once the order is past PENDING (what its orders list shows). */
  private isAssignedThreePl(order: Order, requester: JwtPayload): boolean {
    return requester.roles.includes(Role.THREE_PL) && order.threePlId === requester.sub && order.status !== OrderStatus.PENDING;
  }

  /**
   * Dropship prices are role-specific (decided 2026-10-08): the buy price is between the company and the 3PL, the
   * client buying price between the company and the Account Holder. Managers see both; a Stock Owner only sees their
   * own items (and never a dropship one).
   */
  private visibleItems(items: OrderItem[], isManager: boolean, requester: JwtPayload) {
    if (isManager) return items;
    const isStockOwnerOnly = requester.roles.includes(Role.STOCK_OWNER) && !requester.roles.includes(Role.ACCOUNT_HOLDER);
    const seesBuy = requester.roles.includes(Role.THREE_PL);
    // An External buyer only ever gets its own orders, where each line's client price is what it paid.
    const seesClient = requester.roles.includes(Role.ACCOUNT_HOLDER) || requester.roles.includes(Role.EXTERNAL_BUYER);
    return items
      .filter((i) => !isStockOwnerOnly || i.stockOwnerId === requester.sub)
      .map((i) => ({
        ...i,
        ...(seesBuy ? {} : { buyTotalSnapshot: null, buyTotalOriginal: null }),
        ...(seesClient ? {} : { clientTotalSnapshot: null, clientTotalOriginal: null }),
      }));
  }

  async get(companyId: string, id: string) {
    const order = await this.orderModel.findOne({ where: { id, companyId } });
    if (!order) throw new NotFoundException("Order not found");
    return order;
  }

  private async staleOrderDays(companyId: string): Promise<number> {
    const company = await this.companyModel.findByPk(companyId);
    return company?.staleOrderDays ?? 3;
  }

  private withStaleness(order: Order, staleOrderDays: number, now: Date, isManager: boolean, requester: JwtPayload) {
    const json = order.toJSON() as Order;
    return this.forExternalBuyer({
      ...json,
      // A Stock Owner only sees their own items on an order that mixes Stock Owners.
      items: this.visibleItems(json.items, isManager, requester),
      daysInStatus: daysInStatus(order.statusChangedAt, now),
      stale: isOrderStale(order.status, order.statusChangedAt, staleOrderDays, now),
      comments: this.canSeeComments(isManager, requester) ? json.comments : null,
      threePlNotes: this.canSeeComments(isManager, requester) ? json.threePlNotes : null,
      // Same audience as the buy price: managers and the 3PL.
      threePlDiscountPercent: this.canSeeComments(isManager, requester) ? json.threePlDiscountPercent : null,
      // Company profit is a manager-only figure — Account Holders/Stock Owners/3PLs only ever see their own payout.
      companyProfit: isManager ? this.financeService.companyProfit(order) : undefined,
    }, isManager, requester);
  }

  // eBay order numbers are unique per company (DB index orders_company_id_ebay_order_ref_unique);
  // this pre-check just gives a friendly error before hitting the constraint.
  private async assertEbayOrderRefAvailable(companyId: string, ebayOrderRef: string, excludeOrderId?: string) {
    const existing = await this.orderModel.findOne({
      where: { companyId, ebayOrderRef, ...(excludeOrderId ? { id: { [Op.ne]: excludeOrderId } } : {}) },
    });
    if (existing) {
      throw new ConflictException(`eBay order number "${ebayOrderRef}" is already used by another order`);
    }
  }

  // Catches the race where two requests pass the pre-check at once and the DB index rejects the second.
  private async saveWithUniqueRef<T>(ebayOrderRef: string, save: () => Promise<T>): Promise<T> {
    try {
      return await save();
    } catch (err) {
      if (err instanceof UniqueConstraintError) {
        throw new ConflictException(`eBay order number "${ebayOrderRef}" is already used by another order`);
      }
      throw err;
    }
  }

  async create(companyId: string, dto: CreateOrderDto, requester: JwtPayload) {
    const ebayOrderRef = dto.ebayOrderRef.trim();
    if (!ebayOrderRef) throw new BadRequestException("eBay order number is required");
    await this.assertEbayOrderRefAvailable(companyId, ebayOrderRef);

    const lines = await this.resolveLines(companyId, dto.items);
    const fulfillmentType = lines[0].product.fulfillmentType;

    await this.assertCompanyUser(companyId, dto.accountHolderId, Role.ACCOUNT_HOLDER, "Account Holder");
    if (await this.subscriptions.isUserDisabled(dto.accountHolderId)) {
      throw new ForbiddenException("This Account Holder's account is deactivated");
    }
    const accountHolderProfile = await this.accountHolderProfileModel.findByPk(dto.accountHolderId);
    if (!accountHolderProfile) {
      throw new BadRequestException("Account Holder profile not found");
    }

    const threePlId = await this.resolveThreePlId(lines, dto.threePlId, null);
    if (threePlId) await this.assertCompanyUser(companyId, threePlId, Role.THREE_PL, "3PL");
    const threePlSnapshot = await this.snapshotThreePl(threePlId, fulfillmentType, accountHolderProfile, null);
    // Products the Account Holder owns are priced at cost (decided 2026-11-19).
    const isOwned = await this.ownerPricing.ownedChecker(companyId, dto.accountHolderId);
    const itemRows = await Promise.all(lines.map((line, position) => this.snapshotItem(line, position, isOwned(line.product))));
    if (fulfillmentType === ProductFulfillmentType.DROPSHIP) {
      assertDropshipTotalsAllowed(lines, threePlId);
      itemRows.forEach((row, i) => {
        row.buyTotalOriginal = lines[i].buyTotal ?? null;
        row.clientTotalOriginal = lines[i].clientTotal ?? null;
      });
    } else {
      // A manual client price on a stock line: Admin / partners only.
      if (lines.some((l) => l.clientTotal != null)) assertCanSetOrderPrices(requester);
      itemRows.forEach((row, i) => {
        row.clientTotalOriginal = lines[i].clientTotal ?? null;
      });
    }

    // Amounts are entered in each party's currency and converted to PKR with rates locked on the order.
    const amounts = {
      accountHolderCurrency: await this.currencyOf(dto.accountHolderId),
      ebayNetProceeds: 0,
      ebayNetProceedsOriginal: dto.ebayNetProceeds,
      shippingCost: 0,
      shippingCostOriginal: dto.shippingCost ?? 0,
      ...threePlSnapshot,
    };
    if (fulfillmentType === ProductFulfillmentType.DROPSHIP) syncDropshipPayout(amounts, itemRows);
    const rates = await this.exchangeRatesService.resolve(
      orderCurrencies(amounts, itemRows),
      cleanManualRates(dto.exchangeRates),
    );
    convertOrderAmounts(amounts, itemRows, rates);

    const sequelize = this.orderModel.sequelize!;
    const orderId = await this.saveWithUniqueRef(ebayOrderRef, () =>
      sequelize.transaction(async (transaction) => {
        const order = await this.orderModel.create(
          {
            companyId,
            accountHolderId: dto.accountHolderId,
            threePlId,
            status: OrderStatus.PENDING,
            statusChangedAt: new Date(),
            orderDate: dto.orderDate ?? new Date().toISOString().slice(0, 10),
            ebayOrderRef,
            trackingNumber: dto.trackingNumber ?? null,
            buyerDetails: dto.buyerDetails,
            supplierUrl: dto.supplierUrl ?? null,
            comments: dto.comments?.trim() || null,
            ...amounts,
            exchangeRates: rates,
            exchangeRatesAt: new Date(),
            accountHolderSharePercentSnapshot: accountHolderProfile.sharePercent,
          },
          { transaction },
        );
        await this.orderItemModel.bulkCreate(
          itemRows.map((row) => ({ ...row, orderId: order.id })),
          { transaction },
        );
        // Taken off the order's 3PL (which holds every product — resolveThreePlId). DROPSHIP products hold no stock.
        for (const line of lines) {
          await this.adjustStock(line.product, threePlId, -line.quantity, transaction, [], { order, reason: "Order placed" });
        }
        return order.id;
      }),
    );

    return this.get(companyId, orderId);
  }

  /**
   * An External buyer's order (decided 2026-12-09): resale STOCK products shipped by the 3PL it picked, paid from its
   * credit balance. Each line costs the product's sell price × qty and the order the 3PL's resale charge, both converted
   * into the buyer's currency at today's rates and locked on the order. Unlike company orders, it's refused when the 3PL
   * doesn't have enough units, or the balance doesn't cover the total.
   *
   * Mapped onto the usual order fields so FinanceService needs no special case: the buyer stands where the Account Holder
   * would (accountHolderCurrency = its currency, share 0%), each line's price is its client total, the resale charge is the
   * 3PL charge and the "payout" is the total paid — so the Account Holder profit is 0 and the company keeps the markup,
   * the Stock Owner cut and the charge less the 3PL's payout. The Stock Owner and the 3PL are invoiced as usual.
   * It starts PENDING; uploading its shipping label moves it to PROCESSING (uploadShippingLabel).
   */
  async createExternal(companyId: string, requester: JwtPayload, dto: CreateExternalOrderDto) {
    if (!isExternalBuyerOnly(requester)) throw new ForbiddenException("Only External users place orders from their credit");
    const buyerId = requester.sub;
    const ebayOrderRef = dto.ebayOrderRef.trim();
    if (!ebayOrderRef) throw new BadRequestException("Order ID is required");
    await this.assertEbayOrderRefAvailable(companyId, ebayOrderRef);

    const lines = await this.resolveLines(
      companyId,
      dto.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    );
    for (const { product } of lines) {
      if (product.fulfillmentType !== ProductFulfillmentType.STOCK || !product.resaleEnabled || product.sellPrice == null) {
        throw new BadRequestException(`"${stockLabel(product)}" isn't available for resale`);
      }
    }
    await this.assertCompanyUser(companyId, dto.threePlId, Role.THREE_PL, "3PL");
    // Only 3PLs the Shop offers: ACTIVE ones (an INVITED 3PL couldn't ship the order it's already paid for).
    const threePlUser = await this.userModel.findByPk(dto.threePlId, { attributes: ["id", "status"] });
    if (threePlUser?.status !== UserStatus.ACTIVE) throw new BadRequestException("This 3PL isn't taking orders right now — pick another");
    const threePlProfile = await this.assertThreePlHandles(dto.threePlId, ProductFulfillmentType.STOCK);

    const buyerCurrency = await this.currencyOf(buyerId);
    const threePlCurrency = await this.currencyOf(dto.threePlId);
    const itemRows = await Promise.all(lines.map((line, position) => this.snapshotItem(line, position, false)));
    const rates = await this.exchangeRatesService.resolve(orderCurrencies({ accountHolderCurrency: buyerCurrency, threePlCurrency } as never, itemRows));
    const toBuyer = (amount: number, from: Currency) => round2((amount * rates[from]!) / rates[buyerCurrency]!);
    // What the buyer pays per line, in its currency (sell price × qty), locked as the line's client price.
    itemRows.forEach((row, i) => {
      // The unit price is rounded first, exactly as the Shop shows it, so the total charged matches the one displayed.
      row.clientTotalOriginal = round2(toBuyer(row.sellPriceOriginal!, row.currency!) * lines[i].quantity);
    });
    const charge = toBuyer(threePlProfile.resaleCharge, threePlCurrency);
    const total = round2(itemRows.reduce((sum, r) => sum + r.clientTotalOriginal!, 0) + charge);

    const amounts = {
      accountHolderCurrency: buyerCurrency,
      ebayNetProceeds: 0,
      ebayNetProceedsOriginal: total,
      shippingCost: 0,
      shippingCostOriginal: 0,
      threePlCurrency,
      threePlPriceChargedOriginal: charge,
      threePlPayoutOriginal: threePlProfile.payoutPerOrder,
      threePlDiscountPercent: null,
      threePlPriceChargedSnapshot: null as number | null,
      threePlPayoutSnapshot: null as number | null,
    };
    convertOrderAmounts(amounts, itemRows, rates);

    const sequelize = this.orderModel.sequelize!;
    const orderId = await this.saveWithUniqueRef(ebayOrderRef, () =>
      sequelize.transaction(async (transaction) => {
        // Enough units at the chosen 3PL (rows locked so two orders can't both take the last ones).
        const stocks = await this.productStockModel.findAll({
          where: { productId: lines.map((l) => l.product.id), threePlId: dto.threePlId },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        for (const line of lines) {
          const available = stocks.find((s) => s.productId === line.product.id)?.quantity;
          if (available === undefined) {
            throw new BadRequestException(`The selected 3PL doesn't hold "${stockLabel(line.product)}" — pick another 3PL`);
          }
          if (line.quantity > available) {
            throw new BadRequestException(
              `Only ${Math.max(available, 0)} of "${stockLabel(line.product)}" left at the selected 3PL — lower the quantity`,
            );
          }
        }
        const now = new Date();
        const order = await this.orderModel.create(
          {
            companyId,
            accountHolderId: null,
            externalBuyerId: buyerId,
            threePlId: dto.threePlId,
            status: OrderStatus.PENDING,
            statusChangedAt: now,
            orderDate: now.toISOString().slice(0, 10),
            ebayOrderRef,
            trackingNumber: null,
            buyerDetails: dto.buyerDetails.trim(),
            supplierUrl: null,
            comments: null,
            ...amounts,
            exchangeRates: rates,
            exchangeRatesAt: now,
            accountHolderSharePercentSnapshot: 0,
          },
          { transaction },
        );
        await this.orderItemModel.bulkCreate(
          itemRows.map((row) => ({ ...row, orderId: order.id })),
          { transaction },
        );
        for (const line of lines) {
          await this.adjustStock(line.product, dto.threePlId, -line.quantity, transaction, [], { order, reason: "External order placed" });
        }
        await this.externalCredits.debitForOrder(companyId, buyerId, total, buyerCurrency, order.id, transaction);
        return order.id;
      }),
    );
    return this.getForRequester(companyId, requester, orderId);
  }

  /**
   * Returns the stock warnings (see adjustStock): lines whose stock should have moved at a 3PL that's no longer on the
   * product.
   */
  async update(companyId: string, id: string, dto: UpdateOrderDto, requester: JwtPayload): Promise<{ stockWarnings: string[] }> {
    const order = await this.get(companyId, id);
    const stockWarnings: string[] = [];
    assertNotExternal(order);
    assertNotInvoiced(order);
    // An order from before currencies holds plain PKR amounts. Treat them as entered in each party's
    // current currency; finalizeAmounts() converts them with today's rates.
    const legacy = !order.exchangeRates;
    if (legacy) await this.adoptLegacy(order, []);

    // An order's type (all-Stock or all-Dropship) is fixed once it's created — see changeItems.
    const dropship = await this.isDropshipOrder(order);
    if (dto.orderDate !== undefined) order.orderDate = dto.orderDate;
    if (dto.accountHolderId !== undefined && dto.accountHolderId !== order.accountHolderId) {
      await this.assertCompanyUser(companyId, dto.accountHolderId, Role.ACCOUNT_HOLDER, "Account Holder");
      await this.changeAccountHolder(order, dto.accountHolderId, dropship);
    }
    if (dto.ebayOrderRef !== undefined) {
      const ebayOrderRef = dto.ebayOrderRef.trim();
      if (!ebayOrderRef) throw new BadRequestException("eBay order number is required");
      await this.assertEbayOrderRefAvailable(companyId, ebayOrderRef, order.id);
      order.ebayOrderRef = ebayOrderRef;
    }
    if (dto.trackingNumber !== undefined) order.trackingNumber = dto.trackingNumber.trim() || null;
    if (dto.buyerDetails !== undefined) order.buyerDetails = dto.buyerDetails;
    // Entered in the Account Holder's currency; converted to PKR in finalizeAmounts().
    if (dto.ebayNetProceeds !== undefined) order.ebayNetProceedsOriginal = dto.ebayNetProceeds;
    if (dto.shippingCost !== undefined) order.shippingCostOriginal = dto.shippingCost;
    if (dto.supplierUrl !== undefined) order.supplierUrl = dto.supplierUrl;
    if (dto.comments !== undefined) order.comments = dto.comments.trim() || null;

    const sequelize = this.orderModel.sequelize!;
    await this.saveWithUniqueRef(order.ebayOrderRef, () =>
      sequelize.transaction(async (transaction) => {
        if (dto.items !== undefined || (dto.threePlId !== undefined && dto.threePlId !== order.threePlId)) {
          await this.changeItems(companyId, order, dto.items, dto.threePlId, transaction, stockWarnings, requester);
        }
        await this.finalizeAmounts(order, legacy, dto, dropship, transaction);
        await order.save({ transaction });
      }),
    );
    return { stockWarnings };
  }

  /**
   * Converts the order's entered amounts to PKR after an edit. Rates aren't locked until the order is invoiced
   * (decided 2026-10-08): every save by Admin/Staff re-converts everything with today's rates (the admin's typed-in
   * rates win, e.g. when the rate API is down). Once the order is on any invoice it can't be edited (assertNotInvoiced),
   * so the rates it had then stay frozen until that invoice is deleted or voided. A pre-currency order saved here has
   * its plain-PKR amounts read as each party's current currency and converted too.
   */
  private async finalizeAmounts(order: Order, legacy: boolean, dto: UpdateOrderDto, dropship: boolean, transaction: Transaction) {
    const items = await this.orderItemModel.findAll({ where: { orderId: order.id }, transaction });
    // Items kept from before currencies (new ones already carry their currency).
    if (legacy) await this.adoptLegacy(order, items);
    if (dropship) syncDropshipPayout(order, items);
    const currencies = orderCurrencies(order, items);
    const rates = await this.exchangeRatesService.resolve(currencies, cleanManualRates(dto.exchangeRates));
    convertOrderAmounts(order, items, rates);
    order.exchangeRates = Object.fromEntries([...currencies].map((c) => [c, rates[c]]));
    order.exchangeRatesAt = new Date();
    for (const item of items) if (item.changed()) await item.save({ transaction });
  }

  /**
   * Open orders where this user's currency on the order isn't their current one (decided 2026-10-14). Skips orders on
   * any invoice (their rates are frozen) and pre-currency ones (their next save takes the user's current currency).
   */
  private async ordersOffCurrency(companyId: string, userId: string, currency: Currency, transaction?: Transaction) {
    const stockOwnerOrderIds = (
      await this.orderItemModel.findAll({
        attributes: ["orderId"],
        where: { stockOwnerId: userId, currency: { [Op.ne]: currency } },
        transaction,
      })
    ).map((i) => i.orderId);
    const orders = await this.orderModel.findAll({
      where: {
        companyId,
        exchangeRates: { [Op.ne]: null },
        accountHolderInvoiceId: null,
        threePlInvoiceId: null,
        [Op.or]: [
          { accountHolderId: userId, accountHolderCurrency: { [Op.ne]: currency } },
          { threePlId: userId, threePlCurrency: { [Op.ne]: currency } },
          ...(stockOwnerOrderIds.length ? [{ id: [...new Set(stockOwnerOrderIds)] }] : []),
        ],
      },
      order: [["createdAt", "DESC"]],
      transaction,
    });
    return orders.filter((o) => !o.items.some((i) => i.stockOwnerInvoiceId));
  }

  /** For the confirm popup: each order with the currency this user's amounts are in on it now. */
  async listOrdersOffCurrency(companyId: string, userId: string) {
    const currency = await this.currencyOf(userId);
    const orders = (await this.ordersOffCurrency(companyId, userId, currency)).map((o) => ({
      id: o.id,
      ebayOrderRef: o.ebayOrderRef,
      from:
        o.accountHolderId === userId
          ? o.accountHolderCurrency
          : o.threePlId === userId
            ? o.threePlCurrency
            : (o.items.find((i) => i.stockOwnerId === userId && i.currency !== currency)?.currency ?? null),
    }));
    return { currency, orders };
  }

  /**
   * Puts the user's current currency on their open orders. The amounts as entered are kept and re-read in the new
   * currency (5.60 entered as USD becomes £5.60 — for fixing a currency that was set wrong), then converted to PKR.
   * Rates already on the order stay; only a currency new to the order gets today's rate.
   */
  async recomputeOrdersCurrency(companyId: string, userId: string) {
    const currency = await this.currencyOf(userId);
    const sequelize = this.orderModel.sequelize!;
    const updated = await sequelize.transaction(async (transaction) => {
      const orders = await this.ordersOffCurrency(companyId, userId, currency, transaction);
      for (const order of orders) {
        const items = order.items;
        if (order.accountHolderId === userId) order.accountHolderCurrency = currency;
        if (order.threePlId === userId) order.threePlCurrency = currency;
        // A dropship line's buy total is in the 3PL's currency.
        if (await this.isDropshipOrder(order)) syncDropshipPayout(order, items);
        for (const item of items) if (item.stockOwnerId === userId) item.currency = currency;
        const currencies = orderCurrencies(order, items);
        const rates = await this.exchangeRatesService.resolve(currencies, order.exchangeRates ?? {});
        convertOrderAmounts(order, items, rates);
        order.exchangeRates = Object.fromEntries([...currencies].map((c) => [c, rates[c]]));
        for (const item of items) if (item.changed()) await item.save({ transaction });
        await order.save({ transaction });
      }
      return orders.length;
    });
    return { currency, updated };
  }

  private async adoptLegacy(order: Order, items: OrderItem[]) {
    const stockOwnerIds = items.map((i) => i.stockOwnerId).filter((id): id is string => !!id);
    const users = await this.userModel.findAll({
      attributes: ["id", "currency"],
      where: { id: [...(order.accountHolderId ? [order.accountHolderId] : []), ...(order.threePlId ? [order.threePlId] : []), ...stockOwnerIds] },
    });
    const currencyById = new Map(users.map((u) => [u.id, u.currency]));
    adoptLegacyAmounts(order, items, (party) => {
      if (party === "accountHolder") return order.accountHolderId ? (currencyById.get(order.accountHolderId) ?? null) : null;
      if (party === "threePl") return order.threePlId ? (currencyById.get(order.threePlId) ?? null) : null;
      return currencyById.get(party.stockOwnerId) ?? null;
    });
  }

  private async isDropshipOrder(order: Order): Promise<boolean> {
    const first = order.items?.[0];
    const product = first ? await this.productModel.findByPk(first.productId, { attributes: ["id", "fulfillmentType"] }) : null;
    return product?.fulfillmentType === ProductFulfillmentType.DROPSHIP;
  }

  private async currencyOf(userId: string): Promise<Currency> {
    const user = await this.userModel.findByPk(userId, { attributes: ["id", "currency"] });
    if (!user) throw new BadRequestException("User not found");
    return user.currency;
  }

  /**
   * Like changeItems: swapping the Account Holder re-snapshots their share % and the 3PL price
   * they're charged from the new holder's current profile, at any status. Issued invoices aren't adjusted.
   */
  private async changeAccountHolder(order: Order, accountHolderId: string, dropship: boolean) {
    if (await this.subscriptions.isUserDisabled(accountHolderId)) {
      throw new ForbiddenException("This Account Holder's account is deactivated");
    }
    const profile = await this.accountHolderProfileModel.findByPk(accountHolderId);
    if (!profile) throw new BadRequestException("Account Holder profile not found");

    order.accountHolderId = accountHolderId;
    order.accountHolderSharePercentSnapshot = profile.sharePercent;
    // The order's Account Holder amounts (eBay proceeds, shipping, 3PL price) are now in the new holder's currency.
    order.accountHolderCurrency = await this.currencyOf(accountHolderId);
    // Dropship orders carry no 3PL service charge.
    if (order.threePlId) order.threePlPriceChargedOriginal = dropship ? 0 : (profile.threePlPriceCharged ?? 0);
  }

  /**
   * Replaces the order's items. A product that stays on the order keeps its snapshot (only its
   * quantity changes); a newly added product deliberately snapshots prices, Stock Owner + share terms
   * from its *current* rates. Stock moves by the difference per product. The 3PL fee (charged once
   * per order) is re-snapshotted only when the order's 3PL changes. Allowed at any status — invoices
   * already issued for this order are not rewritten, so they may no longer match it.
   */
  private async changeItems(
    companyId: string,
    order: Order,
    inputs: OrderItemInputDto[] | undefined,
    threePlIdOverride: string | null | undefined,
    transaction: Transaction,
    stockWarnings: string[],
    requester: JwtPayload,
  ) {
    const existing = order.items ?? [];
    const alreadyOnOrder = new Set(existing.map((i) => i.productId));
    const lines = await this.resolveLines(
      companyId,
      inputs ?? existing.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      alreadyOnOrder,
    );
    const fulfillmentType = lines[0].product.fulfillmentType;

    const oldProducts = await this.productModel.findAll({ where: { id: existing.map((i) => i.productId) } });
    const oldProductById = new Map(oldProducts.map((p) => [p.id, p]));
    const wasDropship = existing.some((i) => oldProductById.get(i.productId)?.fulfillmentType === ProductFulfillmentType.DROPSHIP);
    if (existing.length && wasDropship !== (fulfillmentType === ProductFulfillmentType.DROPSHIP)) {
      throw new BadRequestException("An order can't be switched between Stock and Dropship products once it's created");
    }

    // Keep the order's 3PL unless another one is picked (a Stock order's 3PL must hold every product added to it).
    const oldThreePlId = order.threePlId;
    const threePlId = await this.resolveThreePlId(lines, threePlIdOverride, order.threePlId, alreadyOnOrder);
    if (threePlId !== order.threePlId) {
      if (threePlId) await this.assertCompanyUser(companyId, threePlId, Role.THREE_PL, "3PL");
      const accountHolderProfile = order.accountHolderId ? await this.accountHolderProfileModel.findByPk(order.accountHolderId) : null;
      Object.assign(order, await this.snapshotThreePl(threePlId, fulfillmentType, accountHolderProfile, order.threePlId));
      order.threePlId = threePlId;
      // The notes are the old 3PL's own: the new one starts without them.
      order.threePlNotes = null;
    } else if (threePlId) {
      await this.assertThreePlHandles(threePlId, fulfillmentType);
    }
    if (wasDropship) assertDropshipTotalsAllowed(lines, threePlId);
    // A pre-currency order's amounts are plain PKR in the *Snapshot fields (adoptLegacy reads them from
    // there), so a dropship total typed in on one is written to both.
    const setBuyTotal = (item: { buyTotalOriginal: number | null; buyTotalSnapshot: number | null }, total: number | null) => {
      item.buyTotalOriginal = total;
      if (!order.exchangeRates) item.buyTotalSnapshot = total;
    };
    const setClientTotal = (item: { clientTotalOriginal: number | null; clientTotalSnapshot: number | null }, total: number | null) => {
      item.clientTotalOriginal = total;
      if (!order.exchangeRates) item.clientTotalSnapshot = total;
    };

    // Stock moves at the order's 3PL. Orders already restocked (cancelled, or refunded with the product back) hold no
    // stock, so there's nothing to move. A new 3PL: every unit goes back to the old one and comes off the new one.
    const threePlChanged = threePlId !== oldThreePlId;
    if (!order.restocked) {
      if (threePlChanged) {
        for (const item of existing) {
          const product = oldProductById.get(item.productId);
          if (product) {
            await this.adjustStock(product, oldThreePlId, item.quantity, transaction, stockWarnings, { order, reason: "Order moved to another 3PL" });
          }
        }
        for (const line of lines) {
          await this.adjustStock(line.product, threePlId, -line.quantity, transaction, stockWarnings, { order, reason: "Order moved to this 3PL" });
        }
      } else {
        const lineByProduct = new Map(lines.map((l) => [l.product.id, l]));
        for (const line of lines) {
          const delta = line.quantity - (existing.find((i) => i.productId === line.product.id)?.quantity ?? 0);
          await this.adjustStock(line.product, threePlId, -delta, transaction, stockWarnings, {
            order,
            reason: delta > 0 ? "Order quantity raised / product added" : "Order quantity lowered",
          });
        }
        for (const item of existing) {
          const product = oldProductById.get(item.productId);
          if (product && !lineByProduct.has(item.productId)) {
            await this.adjustStock(product, threePlId, item.quantity, transaction, stockWarnings, { order, reason: "Product taken off the order" });
          }
        }
      }
    }

    // Added products are priced at cost when the order's Account Holder owns them (decided 2026-11-19); kept ones keep
    // their snapshot. A manual client price on a stock line (STOCK: replaces sell × qty) is Admin / partners only.
    const isOwned = await this.ownerPricing.ownedChecker(companyId, order.accountHolderId!, transaction);
    const manualAllowed = canSetOrderPrices(requester);
    const assertManualChange = (before: number | null, after: number | null | undefined) => {
      if (!wasDropship && after !== undefined && (after ?? null) !== (before ?? null) && !manualAllowed) {
        throw new ForbiddenException("Only the company Admin and partners can set prices on an order");
      }
    };
    const existingByProduct = new Map(existing.map((i) => [i.productId, i]));
    const keptIds = new Set<string>();
    for (const [position, line] of lines.entries()) {
      const current = existingByProduct.get(line.product.id);
      if (current) {
        keptIds.add(current.id);
        current.quantity = line.quantity;
        current.position = position;
        if (wasDropship && line.buyTotal !== undefined) setBuyTotal(current, line.buyTotal);
        if (wasDropship && line.clientTotal !== undefined) setClientTotal(current, line.clientTotal);
        if (!wasDropship && line.clientTotal !== undefined) {
          assertManualChange(current.clientTotalOriginal ?? current.clientTotalSnapshot, line.clientTotal);
          setClientTotal(current, line.clientTotal);
        }
        await current.save({ transaction });
      } else {
        const row = await this.snapshotItem(line, position, isOwned(line.product));
        if (wasDropship) {
          setBuyTotal(row, line.buyTotal ?? null);
          setClientTotal(row, line.clientTotal ?? null);
        } else {
          assertManualChange(null, line.clientTotal);
          setClientTotal(row, line.clientTotal ?? null);
        }
        await this.orderItemModel.create({ ...row, orderId: order.id }, { transaction });
      }
    }
    for (const item of existing) {
      if (!keptIds.has(item.id)) await item.destroy({ transaction });
    }
  }

  /**
   * Loads and validates an order's products. Repeated products are merged. An order is all-STOCK or
   * all-DROPSHIP; only DROPSHIP lines take a buy total. The Stock Owner of every
   * product being added (i.e. not in `alreadyOnOrder`) must not be deactivated.
   */
  private async resolveLines(
    companyId: string,
    inputs: OrderItemInputDto[],
    alreadyOnOrder: Set<string> = new Set(),
  ): Promise<OrderLine[]> {
    if (!inputs.length) throw new BadRequestException("An order needs at least one product");
    const merged = new Map<string, { quantity: number; buyTotal?: number | null; clientTotal?: number | null }>();
    for (const input of inputs) {
      const prev = merged.get(input.productId);
      if (!prev) {
        merged.set(input.productId, { quantity: input.quantity, buyTotal: input.buyTotal, clientTotal: input.clientTotal });
        continue;
      }
      prev.quantity += input.quantity;
      if (input.buyTotal != null) prev.buyTotal = round2((prev.buyTotal ?? 0) + input.buyTotal);
      if (input.clientTotal != null) prev.clientTotal = round2((prev.clientTotal ?? 0) + input.clientTotal);
    }

    const products = await this.productModel.findAll({ where: { id: [...merged.keys()], companyId } });
    const productById = new Map(products.map((p) => [p.id, p]));
    const lines = [...merged.entries()].map(([productId, { quantity, buyTotal, clientTotal }]) => {
      const product = productById.get(productId);
      if (!product) throw new NotFoundException("Product not found");
      return { product, quantity, buyTotal, clientTotal };
    });

    if (new Set(lines.map((l) => l.product.fulfillmentType)).size > 1) {
      throw new BadRequestException("An order can't mix Stock and Dropship products");
    }
    // Stock lines may carry a manual client price (permission checked by the caller), never a buy total.
    if (lines.some((l) => l.product.fulfillmentType === ProductFulfillmentType.STOCK && l.buyTotal != null)) {
      throw new BadRequestException("Only dropship products take a buy price on the order");
    }
    const addedStockOwners = lines.filter((l) => !alreadyOnOrder.has(l.product.id)).map((l) => l.product.stockOwnerId);
    for (const stockOwnerId of new Set(addedStockOwners.filter((id): id is string => !!id))) {
      if (await this.subscriptions.isUserDisabled(stockOwnerId)) {
        throw new ForbiddenException("The Stock Owner of one of these products is deactivated");
      }
    }
    return lines;
  }

  /**
   * STOCK orders ship from one 3PL (its fee is charged once per order). A product can be held at several 3PLs
   * (decided 2026-11-03), so the order's 3PL is the one picked (`override`), else `keepExisting` (edit), else the only
   * 3PL holding every product. That 3PL must hold every product — on edit, every product being added (`alreadyOnOrder`
   * are kept as they are, even if the 3PL has since been taken off them), or all of them when the 3PL changes.
   * DROPSHIP orders take the override (null = no 3PL) or, when it's undefined, `keepExisting`.
   */
  private async resolveThreePlId(
    lines: OrderLine[],
    override: string | null | undefined,
    keepExisting: string | null,
    alreadyOnOrder: Set<string> = new Set(),
  ): Promise<string | null> {
    if (lines[0].product.fulfillmentType === ProductFulfillmentType.DROPSHIP) return override !== undefined ? override : keepExisting;

    const rows = await this.productStockModel.findAll({
      where: { productId: lines.map((l) => l.product.id) },
      attributes: ["productId", "threePlId"],
    });
    const holds = (threePlId: string, product: Product) => rows.some((r) => r.productId === product.id && r.threePlId === threePlId);
    const chosen = override ?? keepExisting;
    if (chosen) {
      const mustHold = lines.map((l) => l.product).filter((p) => chosen !== keepExisting || !alreadyOnOrder.has(p.id));
      const missing = mustHold.filter((p) => !holds(chosen, p));
      if (missing.length) {
        throw new BadRequestException(
          `The selected 3PL doesn't hold ${missing.map(stockLabel).join(", ")} — pick another 3PL or split the products into separate orders`,
        );
      }
      return chosen;
    }
    const candidates = [...new Set(rows.map((r) => r.threePlId))].filter((id) => lines.every((l) => holds(id, l.product)));
    if (!candidates.length) {
      throw new BadRequestException("No single 3PL holds all these products — split them into separate orders");
    }
    if (candidates.length > 1) throw new BadRequestException("These products are held at more than one 3PL — pick the 3PL to ship from");
    return candidates[0];
  }

  /**
   * An order's Account Holder / 3PL must be a user of the order's company holding that role (security audit
   * 2026-11-13: they used to be looked up by id alone, so another company's people and their terms could be used).
   */
  private async assertCompanyUser(companyId: string, userId: string, role: Role, label: string) {
    if (!(await isCompanyUserWithRole(this.userModel, companyId, userId, role))) throw new NotFoundException(`${label} not found`);
  }

  private async assertThreePlHandles(threePlId: string, fulfillmentType: ProductFulfillmentType) {
    const threePlProfile = await this.threePlProfileModel.findByPk(threePlId);
    if (!threePlProfile) throw new BadRequestException("3PL profile not found");
    if (threePlProfile.fulfillmentType !== fulfillmentType) {
      throw new BadRequestException(
        `The selected 3PL handles ${threePlProfile.fulfillmentType} fulfillment, but these products are ${fulfillmentType}`,
      );
    }
    return threePlProfile;
  }

  /**
   * The once-per-order 3PL fee: what the Account Holder is charged and what the 3PL is paid. DROPSHIP: no charge,
   * and the payout is replaced by the sum of the buy prices minus the 3PL's discount %, locked here (syncDropshipPayout).
   */
  private async snapshotThreePl(
    threePlId: string | null,
    fulfillmentType: ProductFulfillmentType,
    accountHolderProfile: AccountHolderProfile | null,
    previousThreePlId: string | null,
  ) {
    const none = { threePlCurrency: null, threePlPriceChargedOriginal: null, threePlPayoutOriginal: null, threePlDiscountPercent: null };
    if (!threePlId) return { ...none, threePlPriceChargedSnapshot: null, threePlPayoutSnapshot: null };
    if (threePlId !== previousThreePlId && (await this.subscriptions.isUserDisabled(threePlId))) {
      throw new ForbiddenException("This 3PL's account is deactivated");
    }
    const threePlProfile = await this.assertThreePlHandles(threePlId, fulfillmentType);
    // Originals only (Account Holder's / 3PL's currency) — the PKR snapshots are derived by convertOrderAmounts().
    return {
      threePlCurrency: await this.currencyOf(threePlId),
      // Dropship orders carry no 3PL service charge (the 3PL is only reimbursed the buy prices).
      threePlPriceChargedOriginal:
        fulfillmentType === ProductFulfillmentType.DROPSHIP ? 0 : (accountHolderProfile?.threePlPriceCharged ?? 0),
      threePlPayoutOriginal: threePlProfile.payoutPerOrder,
      // Locked here: a later change to the 3PL's % only reaches this order through "resync prices".
      threePlDiscountPercent: fulfillmentType === ProductFulfillmentType.DROPSHIP ? threePlProfile.dropshipDiscountPercent : null,
      threePlPriceChargedSnapshot: null as number | null,
      threePlPayoutSnapshot: null as number | null,
    };
  }

  /**
   * Per-item snapshot of the product's current prices and its Stock Owner's share terms.
   * DROPSHIP: no product-level price — the line's buy total is entered on the order by the admin
   * and/or the assigned 3PL (see setDropshipBuyPrice below).
   */
  private async snapshotItem(line: OrderLine, position: number, owned: boolean) {
    const { product, quantity } = line;
    const stockOwnerProfile = product.stockOwnerId ? await this.stockOwnerProfileModel.findByPk(product.stockOwnerId) : null;
    if (product.stockOwnerId && !stockOwnerProfile) {
      throw new BadRequestException("Stock Owner profile not found");
    }
    return {
      productId: product.id,
      stockOwnerId: product.stockOwnerId,
      position,
      quantity,
      // Product prices are in the Stock Owner's currency; the PKR snapshots are derived by convertOrderAmounts().
      currency: product.stockOwnerId ? await this.currencyOf(product.stockOwnerId) : null,
      ...productPrices(product, owned),
      sellPriceSnapshot: null as number | null,
      buyPriceSnapshot: null as number | null,
      stockOwnerCostSnapshot: null as number | null,
      stockOwnerPayoutModeSnapshot: stockOwnerProfile?.payoutMode ?? null,
      stockOwnerSharePercentSnapshot: stockOwnerProfile?.sharePercent ?? null,
      ownerPriced: owned,
      buyTotalOriginal: null as number | null,
      buyTotalSnapshot: null as number | null,
      clientTotalOriginal: null as number | null,
      clientTotalSnapshot: null as number | null,
    };
  }

  /** The order form's profit estimate: which products the Account Holder owns (priced at cost on new lines). */
  ownedProductIds(companyId: string, accountHolderId: string) {
    return this.ownerPricing.ownedProductIds(companyId, accountHolderId);
  }

  /**
   * "Resync prices" (decided 2026-11-19; Admin / partners only): re-reads every stock line's current product prices and
   * whether the Account Holder owns it (owned = priced at cost), and drops manual client prices. A dropship order instead
   * takes its 3PL's current discount % and recalculates the 3PL's payout (decided 2026-12-15); its buy and client prices
   * stay as typed. Stock Owner share terms, the Account Holder's share % and a STOCK 3PL's terms stay as snapshotted. Like
   * any admin save it re-converts the order at today's rates. One transaction for all the orders; orders on an invoice
   * and External orders are skipped.
   */
  async resyncPrices(companyId: string, requester: JwtPayload, orderIds: string[]) {
    assertCanSetOrderPrices(requester);
    const ids = [...new Set(orderIds)];
    return this.orderModel.sequelize!.transaction(async (transaction) => {
      const orders = await this.orderModel.findAll({ where: { id: ids, companyId }, transaction });
      if (orders.length !== ids.length) throw new NotFoundException("Some of the selected orders no longer exist — refresh and try again");
      const skipped: { ebayOrderRef: string; reason: string }[] = [];
      let updated = 0;
      for (const order of orders) {
        if (isOnInvoice(order)) skipped.push({ ebayOrderRef: order.ebayOrderRef, reason: "on an invoice" });
        else if (order.externalBuyerId) skipped.push({ ebayOrderRef: order.ebayOrderRef, reason: "External order" });
        else {
          if (await this.isDropshipOrder(order)) await this.resyncDropshipOrder(order, transaction);
          else await this.resyncOrder(companyId, order, transaction);
          updated++;
        }
      }
      return { updated, skipped };
    });
  }

  private async resyncOrder(companyId: string, order: Order, transaction: Transaction) {
    const legacy = !order.exchangeRates;
    if (legacy) await this.adoptLegacy(order, []);
    const isOwned = await this.ownerPricing.ownedChecker(companyId, order.accountHolderId!, transaction);
    const products = await this.productModel.findAll({ where: { id: order.items.map((i) => i.productId) }, transaction });
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const item of order.items) {
      const product = productById.get(item.productId);
      if (!product || product.fulfillmentType !== ProductFulfillmentType.STOCK) continue;
      const owned = isOwned(product);
      // Product prices are in the product's Stock Owner's currency.
      if (product.stockOwnerId) item.currency = await this.currencyOf(product.stockOwnerId);
      Object.assign(item, productPrices(product, owned));
      item.ownerPriced = owned;
      item.clientTotalOriginal = null;
      item.clientTotalSnapshot = null;
      await item.save({ transaction });
    }
    await this.finalizeAmounts(order, legacy, {}, false, transaction);
    await order.save({ transaction });
  }

  /** Re-reads the discount % of the order's 3PL; finalizeAmounts() works out the payout from it. */
  private async resyncDropshipOrder(order: Order, transaction: Transaction) {
    if (order.threePlId) {
      const profile = await this.threePlProfileModel.findByPk(order.threePlId, { transaction });
      // A 3PL since switched to STOCK has no discount to read: the order keeps its own.
      if (profile?.fulfillmentType === ProductFulfillmentType.DROPSHIP) order.threePlDiscountPercent = profile.dropshipDiscountPercent;
    }
    await this.finalizeAmounts(order, !order.exchangeRates, {}, true, transaction);
    await order.save({ transaction });
  }

  /**
   * Lets the assigned 3PL enter or correct the buy total of one line on a DROPSHIP order once they can
   * see it (status past PENDING), until it's invoiced. Their payout is the sum of the lines.
   */
  async setDropshipBuyPrice(companyId: string, requester: JwtPayload, id: string, itemId: string, buyTotal: number) {
    const order = await this.get(companyId, id);
    this.assertAssignedThreePl(order, requester);
    await this.applyDropshipBuyTotals(order, requester, [{ itemId, buyTotal }]);
    for (const i of order.items) if (i.changed()) await i.save();
    await order.save();
    return this.getForRequester(companyId, requester, id);
  }

  /**
   * A 3PL's own edits from the orders list (decided 2026-10-08). DROPSHIP 3PL (Edit popup): line buy totals (until
   * the order is invoiced) and the supplier URL on PROCESSING orders, its own notes at any status; it doesn't enter
   * tracking numbers. STOCK 3PL (Shipped tab): the tracking number, on PROCESSING or SHIPPED orders. One save, no status change.
   */
  async updateThreePlFulfillment(companyId: string, requester: JwtPayload, id: string, dto: ThreePlFulfillmentDto) {
    const order = await this.get(companyId, id);
    this.assertAssignedThreePl(order, requester);
    const dropship = await this.isDropshipOrder(order);
    if (dropship) {
      // Its notes can change at any status it sees; buy prices and the supplier URL only while PROCESSING.
      if (order.status !== OrderStatus.PROCESSING && (dto.buyTotals?.length || dto.supplierUrl !== undefined)) {
        throw new BadRequestException("Buy prices and the supplier URL can only be changed on PROCESSING orders");
      }
      if (dto.trackingNumber !== undefined) throw new BadRequestException("Tracking numbers on dropship orders are entered by the admin");
    } else {
      if (order.status !== OrderStatus.PROCESSING && order.status !== OrderStatus.SHIPPED) {
        throw new BadRequestException("Only PROCESSING or SHIPPED orders can be edited");
      }
      if (dto.buyTotals?.length || dto.supplierUrl !== undefined || dto.threePlNotes !== undefined) {
        throw new BadRequestException("A Stock order's 3PL can only change its tracking number");
      }
    }

    await this.orderModel.sequelize!.transaction(async (transaction) => {
      if (dto.buyTotals?.length) await this.applyDropshipBuyTotals(order, requester, dto.buyTotals);
      if (dto.supplierUrl !== undefined) order.supplierUrl = dto.supplierUrl.trim() || null;
      if (dto.trackingNumber !== undefined) order.trackingNumber = dto.trackingNumber.trim() || null;
      if (dto.threePlNotes !== undefined) order.threePlNotes = dto.threePlNotes.trim() || null;
      for (const i of order.items) if (i.changed()) await i.save({ transaction });
      await order.save({ transaction });
    });
    return this.getForRequester(companyId, requester, id);
  }

  private assertAssignedThreePl(order: Order, requester: JwtPayload) {
    if (order.threePlId !== requester.sub) {
      throw new ForbiddenException("This order is not assigned to you");
    }
    if (order.status === OrderStatus.PENDING) {
      throw new ForbiddenException("This order is not visible to 3PL users yet");
    }
  }

  /** Sets dropship line buy totals entered by the order's 3PL (in their currency) and re-syncs the payout. No save. */
  private async applyDropshipBuyTotals(order: Order, requester: JwtPayload, totals: { itemId: string; buyTotal: number }[]) {
    assertNotInvoiced(order);
    if (!(await this.isDropshipOrder(order))) {
      throw new BadRequestException("Buy price can only be entered for DROPSHIP orders");
    }
    const items = totals.map(({ itemId, buyTotal }) => {
      const item = order.items.find((i) => i.id === itemId);
      if (!item) throw new NotFoundException("Order item not found");
      return { item, buyTotal };
    });

    if (!order.exchangeRates) {
      // Pre-currency order: amounts stay plain PKR.
      for (const { item, buyTotal } of items) {
        item.buyTotalSnapshot = buyTotal;
        item.clientTotalSnapshot ??= buyTotal;
      }
      order.threePlPayoutSnapshot = sumNetBuyTotals(order.items.map((i) => i.buyTotalSnapshot), order.threePlDiscountPercent);
    } else {
      // Entered in the 3PL's own currency, converted with the order's locked rate for it.
      order.threePlCurrency = order.threePlCurrency ?? (await this.currencyOf(requester.sub));
      for (const { item, buyTotal } of items) item.buyTotalOriginal = buyTotal;
      syncDropshipPayout(order, order.items);
      const needed = [order.threePlCurrency, order.accountHolderCurrency].filter((c): c is Currency => !!c && !order.exchangeRates![c]);
      if (needed.length) {
        order.exchangeRates = { ...order.exchangeRates, ...(await this.exchangeRatesService.resolve(needed)) };
      }
      // An empty client buying price starts as the 3PL's full price (decided 2026-10-27), converted into the Account
      // Holder's currency with the order's rates; Admin/Staff can change it afterwards.
      const rates = order.exchangeRates!;
      for (const { item, buyTotal } of items) {
        if (item.clientTotalOriginal != null || !order.accountHolderCurrency) continue;
        item.clientTotalOriginal = round2((buyTotal * rates[order.threePlCurrency]!) / rates[order.accountHolderCurrency]!);
      }
      convertOrderAmounts(order, order.items, order.exchangeRates!);
    }
  }

  /**
   * The order's shipping label file (security audit 2026-11-13: labels used to be public files, and they carry the
   * buyer's address): for managers and the order's own 3PL once it can see the order.
   */
  async shippingLabel(companyId: string, requester: JwtPayload, id: string): Promise<{ buffer: Buffer; contentType: string }> {
    const order = await this.get(companyId, id);
    const isManager = requester.roles.some((r) => MANAGER_ROLES.includes(r));
    const ownExternal = requester.roles.includes(Role.EXTERNAL_BUYER) && order.externalBuyerId === requester.sub;
    if (!(isManager || ownExternal || this.isAssignedThreePl(order, requester)) || !order.shippingLabelUrl) {
      throw new NotFoundException("Shipping label not found");
    }
    const buffer = await readUpload(order.shippingLabelUrl);
    if (!buffer) throw new NotFoundException("The shipping label file is missing");
    return { buffer, contentType: uploadContentType(order.shippingLabelUrl) };
  }

  /**
   * A STOCK 3PL prints the labels of several of its orders at once (decided 2026-12-09): one merged PDF, in the order
   * selected, and every PROCESSING order printed moves to SHIPPED — printing the label is the 3PL shipping it. Only the
   * order's own 3PL triggers this (managers / External users opening a label through `shippingLabel` change nothing).
   * Already SHIPPED orders can be printed again without a change. Orders without a label (or a readable file), dropship
   * orders and orders it can't print are skipped and named; the rest still print. Returned as base64 + the lists, so the
   * portal can show what was skipped.
   */
  async printLabels(companyId: string, requester: JwtPayload, orderIds: string[]) {
    if (requester.realm !== "portal" || !requester.roles.includes(Role.THREE_PL)) {
      throw new ForbiddenException("Only the 3PL shipping these orders can print their labels here");
    }
    const ids = [...new Set(orderIds)];
    const found = await this.orderModel.findAll({ where: { id: ids, companyId, threePlId: requester.sub } });
    const byId = new Map(found.map((o) => [o.id, o]));
    const skipped: { orderId: string; ebayOrderRef: string | null; reason: string }[] = [];
    const merged = await PDFDocument.create();
    const printed: Order[] = [];

    for (const id of ids) {
      const order = byId.get(id);
      if (!order) {
        skipped.push({ orderId: id, ebayOrderRef: null, reason: "not one of your orders" });
        continue;
      }
      const skip = (reason: string) => skipped.push({ orderId: id, ebayOrderRef: order.ebayOrderRef, reason });
      if (order.status !== OrderStatus.PROCESSING && order.status !== OrderStatus.SHIPPED) {
        skip(`it is ${order.status.toLowerCase()}`);
        continue;
      }
      if (await this.isDropshipOrder(order)) {
        skip("it is a dropship order");
        continue;
      }
      if (!order.shippingLabelUrl) {
        skip("no label uploaded yet");
        continue;
      }
      const buffer = await readUpload(order.shippingLabelUrl).catch(() => null);
      if (!buffer) {
        skip("the label file is missing");
        continue;
      }
      try {
        const type = uploadContentType(order.shippingLabelUrl);
        if (type === "image/png" || type === "image/jpeg") {
          const image = type === "image/png" ? await merged.embedPng(buffer) : await merged.embedJpg(buffer);
          merged.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
        } else {
          const source = await PDFDocument.load(buffer, { ignoreEncryption: true });
          const pages = await merged.copyPages(source, source.getPageIndices());
          pages.forEach((page) => merged.addPage(page));
        }
        printed.push(order);
      } catch {
        skip("the label file can't be read as a PDF");
      }
    }

    if (!printed.length) {
      throw new BadRequestException(
        `Nothing to print: ${skipped.map((s) => `${s.ebayOrderRef ?? "an order"} (${s.reason})`).join(", ")}`,
      );
    }

    // Printing ships them: PROCESSING -> SHIPPED, re-checked under a row lock so a parallel print doesn't ship twice.
    const shipped: string[] = [];
    const stockWarnings: string[] = [];
    await this.orderModel.sequelize!.transaction(async (transaction) => {
      const toShip = printed.filter((o) => o.status === OrderStatus.PROCESSING).map((o) => o.id);
      if (!toShip.length) return;
      const locked = await this.orderModel.findAll({
        where: { id: toShip, companyId, threePlId: requester.sub, status: OrderStatus.PROCESSING },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      for (const order of locked) {
        this.assertStatusTransitionAllowed(order, requester, OrderStatus.SHIPPED);
        await this.applyStatus(order, OrderStatus.SHIPPED, transaction, {}, stockWarnings);
        shipped.push(order.ebayOrderRef);
      }
    });

    const pdf = Buffer.from(await merged.save()).toString("base64");
    return {
      pdf,
      printed: printed.map((o) => o.ebayOrderRef),
      shipped,
      skipped,
      stockWarnings,
    };
  }

  /**
   * Managers (canManageOrders, checked in the controller) and an External buyer on its own orders. A STOCK order still
   * PENDING moves to PROCESSING once it has its label (decided 2026-12-09), so its 3PL sees it.
   */
  async uploadShippingLabel(companyId: string, requester: JwtPayload, id: string, shippingLabelUrl: string) {
    const order = await this.get(companyId, id);
    const isManager = requester.roles.some((r) => MANAGER_ROLES.includes(r));
    if (!isManager && !(requester.roles.includes(Role.EXTERNAL_BUYER) && order.externalBuyerId === requester.sub)) {
      throw new NotFoundException("Order not found");
    }
    if (!isManager && order.status !== OrderStatus.PENDING && order.status !== OrderStatus.PROCESSING) {
      throw new BadRequestException("The label can't be changed once the order has shipped");
    }
    const stockWarnings: string[] = [];
    await this.orderModel.sequelize!.transaction(async (transaction) => {
      order.shippingLabelUrl = shippingLabelUrl;
      if (order.status === OrderStatus.PENDING && !(await this.isDropshipOrder(order))) {
        await this.applyStatus(order, OrderStatus.PROCESSING, transaction, {}, stockWarnings);
      } else {
        await order.save({ transaction });
      }
    });
    return this.getForRequester(companyId, requester, id);
  }

  async updateStatus(companyId: string, requester: JwtPayload, id: string, dto: UpdateOrderStatusDto) {
    const order = await this.get(companyId, id);
    const stockWarnings: string[] = [];
    this.assertStatusTransitionAllowed(order, requester, dto.status);
    if ((dto.refundAmount !== undefined || dto.restock !== undefined) && dto.status !== OrderStatus.REFUNDED) {
      throw new BadRequestException("A refund amount or restock choice only goes with the REFUNDED status");
    }
    // One transaction, so stock moves and the order change land together.
    await this.orderModel.sequelize!.transaction((transaction) =>
      this.applyStatus(order, dto.status, transaction, { amount: dto.refundAmount, restock: dto.restock }, stockWarnings),
    );
    const updated = await this.getForRequester(companyId, requester, id);
    return stockWarnings.length ? { ...updated, stockWarnings } : updated;
  }

  /**
   * Sets one status on many orders at once, all-or-nothing: any missing order or disallowed move rolls the whole
   * change back. Orders already in that status are left untouched. Managers need canManageOrders; a 3PL may use it
   * too, limited per order by assertStatusTransitionAllowed (its own orders, PROCESSING -> SHIPPED only).
   */
  async bulkUpdateStatus(companyId: string, requester: JwtPayload, dto: BulkUpdateOrderStatusDto) {
    await this.assertCanBulkUpdateStatus(requester);
    // Each refund has its own choices (full/partial, amount, product coming back), so it's one order at a time.
    if (dto.status === OrderStatus.REFUNDED) {
      throw new BadRequestException("Refund orders one at a time — each refund needs its own amount and restock choice");
    }
    const ids = [...new Set(dto.orderIds)];
    return this.orderModel.sequelize!.transaction(async (transaction) => {
      const orders = await this.orderModel.findAll({ where: { id: ids, companyId }, transaction });
      if (orders.length !== ids.length) {
        throw new NotFoundException("Some of the selected orders no longer exist — refresh and try again");
      }
      let updated = 0;
      const stockWarnings: string[] = [];
      for (const order of orders) {
        if (order.status === dto.status) continue;
        this.assertStatusTransitionAllowed(order, requester, dto.status);
        await this.applyStatus(order, dto.status, transaction, {}, stockWarnings);
        updated++;
      }
      return { updated, unchanged: orders.length - updated, stockWarnings };
    });
  }

  /** canManageOrders, as PermissionsGuard checks it (Admin, Staff with the flag, backoffice with the flag). */
  async canManageOrders(requester: JwtPayload): Promise<boolean> {
    if (requester.roles.includes(Role.SUPER_ADMIN)) return true;
    if (requester.realm === "backoffice") {
      const profile = await this.backofficeStaffProfileModel.findByPk(requester.sub);
      return requester.roles.includes(Role.PLATFORM_STAFF) && !!profile?.canManageOrders;
    }
    if (requester.roles.includes(Role.ADMIN)) return true;
    const flags = requester.roles.includes(Role.STAFF)
      ? (requester.staffPermissions ?? (await this.staffProfileModel.findByPk(requester.sub)))
      : null;
    return !!flags?.canManageOrders;
  }

  private async assertCanBulkUpdateStatus(requester: JwtPayload) {
    if (requester.roles.includes(Role.SUPER_ADMIN)) return;
    if (requester.realm === "backoffice") {
      const profile = await this.backofficeStaffProfileModel.findByPk(requester.sub);
      if (requester.roles.includes(Role.PLATFORM_STAFF) && profile?.canManageOrders) return;
    } else {
      if (requester.roles.includes(Role.ADMIN) || requester.roles.includes(Role.THREE_PL)) return;
      const profile = requester.roles.includes(Role.STAFF) ? await this.staffProfileModel.findByPk(requester.sub) : null;
      if (profile?.canManageOrders) return;
    }
    throw new ForbiddenException("You do not have permission to perform this action");
  }

  /**
   * `refund` (REFUNDED only): `amount` = a partial refund in the Account Holder's currency (omitted = the full payout);
   * `restock` = on a full STOCK refund, the product is coming back.
   */
  private async applyStatus(
    order: Order,
    status: OrderStatus,
    transaction?: Transaction,
    refund: { amount?: number; restock?: boolean } = {},
    stockWarnings: string[] = [],
  ) {
    await this.assertCanShip(order, status);
    // Every check comes before any stock moves.
    const refunding = status === OrderStatus.REFUNDED && order.status !== OrderStatus.REFUNDED;
    if (refunding && refund.restock && (refund.amount !== undefined || (await this.isDropshipOrder(order)))) {
      throw new BadRequestException(`Order ${order.ebayOrderRef}: only a full refund of a stock order can put the stock back`);
    }
    if (order.status === OrderStatus.REFUNDED && status !== OrderStatus.REFUNDED) this.clearRefund(order);
    if (refunding) await this.recordRefund(order, refund.amount);
    const restock = TERMINAL_RESTOCK_STATUSES.includes(status) || (refunding && !!refund.restock);

    // Leaving CANCELLED / REFUNDED undoes its restock: the units are taken off stock again, so the order holds its
    // stock like any other and a later cancel or refund can put it back.
    if (order.restocked && status !== order.status) {
      await this.moveStock(order, -1, transaction, stockWarnings, `Order reopened (${status.toLowerCase()})`);
      order.restocked = false;
    }
    if (status === OrderStatus.SHIPPED && order.status !== OrderStatus.SHIPPED) order.shippedAt = new Date();
    order.status = status;
    order.statusChangedAt = new Date();
    if (status === OrderStatus.DELIVERED) {
      order.deliveredAt = new Date();
    }

    if (restock && !order.restocked) {
      await this.moveStock(order, 1, transaction, stockWarnings, status === OrderStatus.CANCELLED ? "Order cancelled" : "Order refunded, product back");
      order.restocked = true;
    }

    await order.save({ transaction });
  }

  /**
   * Puts the order's units back at its 3PL (`direction` 1) or takes them off again (-1). DROPSHIP holds no stock.
   */
  private async moveStock(order: Order, direction: 1 | -1, transaction: Transaction | undefined, stockWarnings: string[], reason: string) {
    for (const item of order.items) {
      const product = await this.productModel.findByPk(item.productId, { transaction });
      if (product) await this.adjustStock(product, order.threePlId, direction * item.quantity, transaction, stockWarnings, { order, reason });
    }
  }

  /**
   * Moves a STOCK product's units at one 3PL by `delta` (negative = taken by an order; may go below zero) and its total
   * with it. DROPSHIP holds no stock. When that 3PL is no longer on the product (decided 2026-11-03), nothing moves and a
   * warning asking the admin to adjust the quantity by hand is added to `stockWarnings` instead.
   */
  private async adjustStock(
    product: Product,
    threePlId: string | null,
    delta: number,
    transaction: Transaction | undefined,
    stockWarnings: string[],
    ctx: { order: Pick<Order, "id" | "ebayOrderRef">; reason: string },
  ) {
    if (delta === 0 || product.fulfillmentType !== ProductFulfillmentType.STOCK) return;
    const orderRef = ctx.order.ebayOrderRef;
    // Recorded in the product's stock history (decided 2026-12-09), with the order and why.
    const after = threePlId
      ? await this.stockLedger.move(product, threePlId, delta, transaction, {
          type: delta < 0 ? StockMovementType.ORDER : StockMovementType.ORDER_RETURN,
          orderId: ctx.order.id,
          orderRef,
          note: ctx.reason,
        })
      : null;
    if (after === null) {
      const threePl = threePlId ? await this.userModel.findByPk(threePlId, { attributes: ["name", "email"], transaction }) : null;
      const units = Math.abs(delta);
      stockWarnings.push(
        `${orderRef ? `Order ${orderRef}: ` : ""}3PL "${threePl ? threePl.name || threePl.email : "unknown"}" is no longer attached to ` +
          `"${stockLabel(product)}", so ${units} unit${units === 1 ? " was" : "s were"} not ${delta > 0 ? "put back in stock" : "taken off stock"}. ` +
          "Please correct it with Add / Remove stock on the product's Stock & sales page.",
      );
    }
  }

  /**
   * 3PL auto-delivery (decided 2026-10-08, run by OrdersScheduler): for every 3PL with it switched on, its SHIPPED orders
   * shipped since it was switched on and at least `deliveryDays` ago become DELIVERED. A STOCK 3PL's order waits until it
   * has a tracking number; a DROPSHIP 3PL doesn't enter tracking numbers, so its orders don't. Returns how many moved.
   */
  async autoDeliver(now = new Date()): Promise<number> {
    const profiles = await this.threePlProfileModel.findAll({
      where: { autoDeliveryEnabled: true, deliveryDays: { [Op.gt]: 0 }, autoDeliveryEnabledAt: { [Op.ne]: null } },
    });
    let delivered = 0;
    for (const profile of profiles) {
      const cutoff = new Date(now.getTime() - profile.deliveryDays! * 24 * 60 * 60 * 1000);
      const orders = await this.orderModel.findAll({
        where: {
          threePlId: profile.userId,
          status: OrderStatus.SHIPPED,
          shippedAt: { [Op.lte]: cutoff, [Op.gte]: profile.autoDeliveryEnabledAt },
        },
      });
      for (const order of orders) {
        if (profile.fulfillmentType === ProductFulfillmentType.STOCK && !order.trackingNumber?.trim()) continue;
        await this.applyStatus(order, OrderStatus.DELIVERED);
        delivered++;
      }
    }
    return delivered;
  }

  /**
   * Stores how much of the eBay payout was refunded (decided 2026-10-08): the full payout unless a partial amount is
   * given, in the Account Holder's currency like the payout itself (plain PKR on orders from before currencies).
   * Dropship orders are always refunded in full.
   */
  private async recordRefund(order: Order, refundAmount?: number) {
    const payout = order.ebayNetProceedsOriginal ?? order.ebayNetProceeds;
    if (refundAmount !== undefined) {
      if (await this.isDropshipOrder(order)) {
        throw new BadRequestException(`Order ${order.ebayOrderRef}: dropship orders are always refunded in full`);
      }
      if (refundAmount > payout) {
        throw new BadRequestException(`Order ${order.ebayOrderRef}: the refund can't be more than the eBay payout (${payout})`);
      }
    }
    const amount = round2(refundAmount ?? payout);
    const rate = order.accountHolderCurrency ? order.exchangeRates?.[order.accountHolderCurrency] : undefined;
    order.refundAmountOriginal = order.ebayNetProceedsOriginal != null ? amount : null;
    order.refundAmount = rate && order.ebayNetProceedsOriginal != null ? round2(amount * rate) : amount;
  }

  /** Taking an order out of REFUNDED drops its refund — unless a refund adjustment for it is already on an invoice. */
  private clearRefund(order: Order) {
    if (order.accountHolderRefundInvoiceId || order.threePlRefundInvoiceId || order.items.some((i) => i.stockOwnerRefundInvoiceId)) {
      throw new BadRequestException(
        `Order ${order.ebayOrderRef}: its refund is already on an invoice — delete that invoice before changing the status`,
      );
    }
    order.refundAmount = null;
    order.refundAmountOriginal = null;
  }

  /**
   * A DROPSHIP order can't be marked SHIPPED (or DELIVERED) until every line has its buy price — for everyone,
   * Admin/Staff included (decided 2026-10-08): the 3PL's payout is those prices.
   */
  private async assertCanShip(order: Order, status: OrderStatus) {
    if (status !== OrderStatus.SHIPPED && status !== OrderStatus.DELIVERED) return;
    if (order.status === OrderStatus.SHIPPED || order.status === OrderStatus.DELIVERED) return;
    if (!(await this.isDropshipOrder(order))) return;
    if (order.items.some((i) => i.buyTotalSnapshot == null)) {
      throw new BadRequestException(`Order ${order.ebayOrderRef}: enter the buy price of every product before marking it shipped`);
    }
  }

  private assertStatusTransitionAllowed(order: Order, requester: JwtPayload, next: OrderStatus) {
    // External orders are paid from the buyer's credit and can't be cancelled or refunded (decided 2026-12-09):
    // corrections go through a balance adjustment.
    if (order.externalBuyerId && (next === OrderStatus.CANCELLED || next === OrderStatus.REFUNDED) && next !== order.status) {
      throw new BadRequestException(
        `Order ${order.ebayOrderRef} was placed by an External user from their credit and can't be cancelled or refunded — adjust their balance instead`,
      );
    }
    const isManager = requester.roles.some(
      (r) => r === Role.ADMIN || r === Role.STAFF || r === Role.SUPER_ADMIN || r === Role.PLATFORM_STAFF,
    );
    if (isManager) return;

    const isAssignedThreePl = requester.roles.includes(Role.THREE_PL) && order.threePlId === requester.sub;
    if (isAssignedThreePl && THREE_PL_ALLOWED_FORWARD[order.status] === next) {
      return;
    }

    throw new ForbiddenException("You do not have permission to make this status change");
  }
}

/**
 * An order on any invoice (Account Holder, Stock Owner or 3PL) is locked: the invoice was drawn from
 * its figures. To change it, delete (or void) the invoice first. Status changes stay allowed.
 */
function assertNotInvoiced(order: Order) {
  if (isOnInvoice(order)) {
    throw new BadRequestException("This order is on an invoice and can't be edited — delete that invoice first");
  }
}

/** External orders are fixed once placed (paid from the buyer's credit; decided 2026-12-09). */
function assertNotExternal(order: Order) {
  if (order.externalBuyerId) {
    throw new BadRequestException("This order was placed by an External user from their credit and can't be edited");
  }
}

/** An External buyer account (not also a manager / another partner role). */
function isExternalBuyerOnly(requester: JwtPayload): boolean {
  return (
    requester.roles.includes(Role.EXTERNAL_BUYER) &&
    !requester.roles.some((r) => MANAGER_ROLES.includes(r) || r === Role.ACCOUNT_HOLDER || r === Role.STOCK_OWNER || r === Role.THREE_PL)
  );
}

function isOnInvoice(order: Order): boolean {
  return !!(order.accountHolderInvoiceId || order.threePlInvoiceId || order.items.some((i) => i.stockOwnerInvoiceId));
}

function assertCanSetOrderPrices(requester: JwtPayload) {
  if (!canSetOrderPrices(requester)) throw new ForbiddenException("Only the company Admin and partners can set prices on an order");
}

/**
 * A stock line's prices as entered (the Stock Owner's currency). Owned by the Account Holder (decided 2026-11-19): sell
 * = buy = cost, so the Account Holder pays the cost and the Stock Owner is paid the cost — no markup, no profit-share cut.
 */
function productPrices(product: Product, owned: boolean) {
  const cost = product.stockOwnerCost;
  return {
    sellPriceOriginal: owned ? cost : product.sellPrice,
    buyPriceOriginal: owned ? cost : product.buyPrice,
    stockOwnerCostOriginal: cost,
  };
}

/** "Title (Red / M)", for stock messages. */
function stockLabel(product: Product): string {
  const name = variationName(product);
  return `${product.title}${name ? ` (${name})` : ""}`;
}

/** A dropship line's buy total is in the 3PL's currency, so it can only be entered once a 3PL is picked. */
function assertDropshipTotalsAllowed(lines: OrderLine[], threePlId: string | null) {
  if (!threePlId && lines.some((l) => l.buyTotal != null)) {
    throw new BadRequestException("Pick a 3PL before entering dropship buy prices — they're in the 3PL's currency");
  }
}

/**
 * DROPSHIP: every line's buy total is in the order's 3PL's currency, and the 3PL's payout is their sum
 * (not the per-order fee) once every line has one. Works on the as-entered (*Original) amounts; the
 * caller converts to PKR. Without a 3PL there's no currency, so totals are cleared.
 */
function syncDropshipPayout(
  order: { threePlCurrency: Currency | null; threePlPayoutOriginal: number | null; threePlDiscountPercent: number | null },
  items: { currency: Currency | null; buyTotalOriginal: number | null; buyTotalSnapshot: number | null }[],
) {
  for (const item of items) {
    item.currency = order.threePlCurrency;
    if (!order.threePlCurrency) {
      item.buyTotalOriginal = null;
      item.buyTotalSnapshot = null;
    }
  }
  order.threePlPayoutOriginal = order.threePlCurrency
    ? sumNetBuyTotals(items.map((i) => i.buyTotalOriginal), order.threePlDiscountPercent)
    : null;
}

/** What the 3PL is paid: the lines' buy totals minus its discount %. Null while any line still lacks a buy total. */
function sumNetBuyTotals(totals: (number | null)[], discountPercent: number | null): number | null {
  if (!totals.length || totals.some((t) => t == null)) return null;
  return round2(totals.reduce<number>((sum, t) => sum + dropshipNetBuy(t!, discountPercent), 0));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
