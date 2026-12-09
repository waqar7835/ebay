import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { Op } from "sequelize";
import { OrderStatus, ProductFulfillmentType, Role, UserStatus } from "@ebay-order-management/shared";
import { Company } from "../database/models/company.model";
import { Order } from "../database/models/order.model";
import { OrderItem } from "../database/models/order-item.model";
import { Product } from "../database/models/product.model";
import { User } from "../database/models/user.model";
import { UserRoleAssignment } from "../database/models/user-role.model";
import { AccountHolderProfile } from "../database/models/account-holder-profile.model";
import { StockOwnerProfile } from "../database/models/stock-owner-profile.model";
import { ThreePlProfile } from "../database/models/three-pl-profile.model";
import { StaffProfile } from "../database/models/staff-profile.model";
import { FinanceService } from "../finance/finance.service";
import type { JwtPayload } from "../auth/jwt.strategy";
import { currentCycle, toDateOnly } from "../invoices/billing-cycle.util";
import { daysInStatus, isOrderStale } from "../orders/order-staleness.util";

const NON_COUNTABLE = [OrderStatus.CANCELLED, OrderStatus.REFUNDED];
const OPEN_STATUSES = [OrderStatus.PENDING, OrderStatus.PROCESSING, OrderStatus.SHIPPED];

export interface DashboardOrderFilters {
  status?: OrderStatus;
  startDate?: string;
  endDate?: string;
}

@Injectable()
export class DashboardService {
  constructor(
    @InjectModel(Company) private readonly companyModel: typeof Company,
    @InjectModel(Order) private readonly orderModel: typeof Order,
    @InjectModel(OrderItem) private readonly orderItemModel: typeof OrderItem,
    @InjectModel(Product) private readonly productModel: typeof Product,
    @InjectModel(AccountHolderProfile) private readonly accountHolderProfileModel: typeof AccountHolderProfile,
    @InjectModel(StockOwnerProfile) private readonly stockOwnerProfileModel: typeof StockOwnerProfile,
    @InjectModel(ThreePlProfile) private readonly threePlProfileModel: typeof ThreePlProfile,
    @InjectModel(StaffProfile) private readonly staffProfileModel: typeof StaffProfile,
    @InjectModel(User) private readonly userModel: typeof User,
    private readonly finance: FinanceService,
  ) {}

  async accountHolder(companyId: string, userId: string, filters: DashboardOrderFilters = {}) {
    const profile = await this.accountHolderProfileModel.findByPk(userId);
    if (!profile) throw new NotFoundException("Account Holder profile not found");

    const cycle = await this.cycle(companyId, profile.billingCycleStartDay);
    const cycleOrders = await this.orderModel.findAll({
      where: { companyId, accountHolderId: userId, createdAt: { [Op.gte]: cycle.start, [Op.lt]: cycle.end } },
    });
    const countable = cycleOrders.filter((o) => !NON_COUNTABLE.includes(o.status));
    const totalProfit = round2(countable.reduce((sum, o) => sum + this.finance.compute(o).accountHolderPayout, 0));
    const payoutByDay = buildDailySeries(cycle.start, cycle.end, countable, (o) => this.finance.compute(o).accountHolderPayout);
    const ordersByDay = buildDailySeries(cycle.start, cycle.end, cycleOrders, () => 1);

    const range = resolveRange(filters, cycle);
    const listWhere: Record<string, unknown> = {
      companyId,
      accountHolderId: userId,
      createdAt: { [Op.gte]: range.start, [Op.lt]: range.end },
    };
    if (filters.status) listWhere.status = filters.status;
    const listOrders = await this.orderModel.findAll({ where: listWhere, order: [["createdAt", "DESC"]] });

    const rows = listOrders.map((order) => ({
      orderId: order.id,
      ebayOrderRef: order.ebayOrderRef,
      status: order.status,
      items: itemSummary(order),
      quantity: totalUnits(order),
      profit: this.finance.compute(order).accountHolderProfit,
      payout: this.finance.compute(order).accountHolderPayout,
    }));

    const uninvoiced = await this.uninvoiced(companyId, { role: "AH", userId });
    return {
      uninvoiced,
      cycleStart: toDateOnly(cycle.start),
      cycleEnd: toDateOnly(cycle.end),
      listStart: toDateOnly(range.start),
      listEnd: toDateOnly(lastInclusiveDay(range.end)),
      orderCount: cycleOrders.length,
      orders: rows,
      totalProfit,
      payoutByDay,
      ordersByDay,
    };
  }

  async stockOwner(companyId: string, userId: string, filters: DashboardOrderFilters = {}) {
    const profile = await this.stockOwnerProfileModel.findByPk(userId);
    if (!profile) throw new NotFoundException("Stock Owner profile not found");

    const cycle = await this.cycle(companyId, profile.billingCycleStartDay);
    // Orders can mix Stock Owners — only this owner's items count here.
    const ownOrderIds = await this.orderIdsForStockOwner(userId);
    const ownItems = (o: Order) => o.items.filter((i) => i.stockOwnerId === userId);
    const ownUnits = (o: Order) => ownItems(o).reduce((sum, i) => sum + i.quantity, 0);
    const cycleOrders = await this.orderModel.findAll({
      where: { companyId, id: ownOrderIds, createdAt: { [Op.gte]: cycle.start, [Op.lt]: cycle.end } },
    });
    const countable = cycleOrders.filter((o) => !NON_COUNTABLE.includes(o.status));
    const itemsSold = countable.reduce((sum, o) => sum + ownUnits(o), 0);
    const totalProfit = round2(countable.reduce((sum, o) => sum + this.finance.compute(o, userId).stockOwnerNet, 0));
    const itemsSoldByDay = buildDailySeries(cycle.start, cycle.end, countable, ownUnits);

    const byProductMap = new Map<string, { productId: string; quantity: number; net: number }>();
    for (const item of countable.flatMap(ownItems)) {
      const entry = byProductMap.get(item.productId) ?? { productId: item.productId, quantity: 0, net: 0 };
      entry.quantity += item.quantity;
      entry.net = round2(entry.net + this.finance.stockOwnerItemNet(item));
      byProductMap.set(item.productId, entry);
    }
    const byProduct = Array.from(byProductMap.values()).sort((a, b) => b.quantity - a.quantity);

    const range = resolveRange(filters, cycle);
    const listWhere: Record<string, unknown> = {
      companyId,
      id: ownOrderIds,
      createdAt: { [Op.gte]: range.start, [Op.lt]: range.end },
    };
    if (filters.status) listWhere.status = filters.status;
    const listOrders = await this.orderModel.findAll({ where: listWhere, order: [["createdAt", "DESC"]] });

    const rows = listOrders.map((order) => {
      const f = this.finance.compute(order, userId);
      return {
        orderId: order.id,
        ebayOrderRef: order.ebayOrderRef,
        status: order.status,
        items: ownItems(order).map((i) => ({ productId: i.productId, quantity: i.quantity })),
        quantity: ownUnits(order),
        net: f.stockOwnerNet,
      };
    });

    const uninvoiced = await this.uninvoiced(companyId, { role: "SO", userId });
    return {
      uninvoiced,
      cycleStart: toDateOnly(cycle.start),
      cycleEnd: toDateOnly(cycle.end),
      listStart: toDateOnly(range.start),
      listEnd: toDateOnly(lastInclusiveDay(range.end)),
      itemsSold,
      orders: rows,
      totalProfit,
      itemsSoldByDay,
      byProduct,
    };
  }

  async threePl(companyId: string, userId: string, filters: DashboardOrderFilters = {}) {
    const profile = await this.threePlProfileModel.findByPk(userId);
    if (!profile) throw new NotFoundException("3PL profile not found");

    const cycle = await this.cycle(companyId, profile.billingCycleStartDay);
    const range = resolveRange(filters, cycle);

    const cycleFulfilled = await this.orderModel.findAll({
      where: {
        companyId,
        threePlId: userId,
        status: { [Op.in]: [OrderStatus.SHIPPED, OrderStatus.DELIVERED] },
        createdAt: { [Op.gte]: cycle.start, [Op.lt]: cycle.end },
      },
    });
    const totalEarnings = round2(cycleFulfilled.reduce((sum, o) => sum + this.finance.compute(o).threePlPayout, 0));
    const fulfilledByDay = buildDailySeries(cycle.start, cycle.end, cycleFulfilled, () => 1);

    const toProcessStatuses = filters.status
      ? [OrderStatus.PENDING, OrderStatus.PROCESSING].filter((s) => s === filters.status)
      : [OrderStatus.PENDING, OrderStatus.PROCESSING];
    const toProcess = toProcessStatuses.length
      ? await this.orderModel.findAll({
          where: {
            companyId,
            threePlId: userId,
            status: { [Op.in]: toProcessStatuses },
            createdAt: { [Op.gte]: range.start, [Op.lt]: range.end },
          },
          order: [["createdAt", "DESC"]],
        })
      : [];

    const fulfilledStatuses = filters.status
      ? [OrderStatus.SHIPPED, OrderStatus.DELIVERED].filter((s) => s === filters.status)
      : [OrderStatus.SHIPPED, OrderStatus.DELIVERED];
    const fulfilled = fulfilledStatuses.length
      ? await this.orderModel.findAll({
          where: {
            companyId,
            threePlId: userId,
            status: { [Op.in]: fulfilledStatuses },
            createdAt: { [Op.gte]: range.start, [Op.lt]: range.end },
          },
          order: [["createdAt", "DESC"]],
        })
      : [];

    const now = new Date();
    const mapRow = (o: Order) => ({
      orderId: o.id,
      ebayOrderRef: o.ebayOrderRef,
      status: o.status,
      items: itemSummary(o),
      quantity: totalUnits(o),
      shippingLabelUrl: o.shippingLabelUrl,
      daysInStatus: daysInStatus(o.statusChangedAt, now),
      stale: isOrderStale(o.status, o.statusChangedAt, cycle.staleOrderDays, now),
    });

    const uninvoiced = await this.uninvoiced(companyId, { role: "3PL", userId });
    return {
      uninvoiced,
      cycleStart: toDateOnly(cycle.start),
      cycleEnd: toDateOnly(cycle.end),
      listStart: toDateOnly(range.start),
      listEnd: toDateOnly(lastInclusiveDay(range.end)),
      toProcess: toProcess.map(mapRow),
      fulfilled: fulfilled.map(mapRow),
      totalEarnings,
      fulfilledByDay,
    };
  }

  /**
   * Company dashboard. `showMoney` (decided 2026-11-13, security audit): the Admin (incl. a partner with Admin access),
   * the backoffice and Staff with canViewFinancials get the money figures; other Staff only the counts — company profit,
   * the profit chart and profit per Account Holder come back null / empty with `financialsHidden: true`.
   */
  async canSeeCompanyMoney(requester: JwtPayload): Promise<boolean> {
    if (requester.realm === "backoffice" || requester.roles.includes(Role.ADMIN)) return true;
    if (requester.staffPermissions !== undefined) return !!requester.staffPermissions?.canViewFinancials;
    return !!(await this.staffProfileModel.findByPk(requester.sub))?.canViewFinancials;
  }

  async staff(companyId: string, showMoney = true) {
    const company = await this.companyModel.findByPk(companyId);
    if (!company) throw new NotFoundException("Company not found");

    const { start, end } = currentCycle(company.billingAnchorDay, new Date());
    // Includes CANCELLED/REFUNDED here — the status board needs to show every order this cycle.
    const allOrders = await this.orderModel.findAll({
      where: { companyId, createdAt: { [Op.gte]: start, [Op.lt]: end } },
      order: [["createdAt", "ASC"]],
    });
    const orders = allOrders.filter((o) => !NON_COUNTABLE.includes(o.status));

    const salesByAccountHolder = new Map<string, { orderCount: number; profit: number }>();
    for (const order of orders) {
      const entry = salesByAccountHolder.get(clientOf(order)) ?? { orderCount: 0, profit: 0 };
      entry.orderCount += 1;
      entry.profit = round2(entry.profit + this.finance.companyProfit(order));
      salesByAccountHolder.set(clientOf(order), entry);
    }

    const totalCompanyProfit = round2(orders.reduce((sum, o) => sum + this.finance.companyProfit(o), 0));

    // Fetched once, company-wide, so it covers every possible order participant plus the user-roster stats below.
    const allCompanyUsers = await this.userModel.findAll({ where: { companyId }, include: [UserRoleAssignment] });
    const userById = new Map(allCompanyUsers.map((u) => [u.id, u]));
    const nameOf = (id: string) => userById.get(id)?.name || userById.get(id)?.email || id;

    const userStats = {
      active: allCompanyUsers.filter((u) => u.status === UserStatus.ACTIVE).length,
      disabled: allCompanyUsers.filter((u) => u.status === UserStatus.DISABLED).length,
      invited: allCompanyUsers.filter((u) => u.status === UserStatus.INVITED).length,
      byRole: Object.fromEntries(
        Object.values(Role).map((role) => [
          role,
          allCompanyUsers.filter((u) => u.roleAssignments.some((ra) => ra.role === role)).length,
        ]),
      ),
    };

    const products = await this.productModel.findAll({ where: { companyId } });
    const productsPerStockOwnerMap = new Map<string, { stockOwnerId: string; productCount: number; totalStockQuantity: number }>();
    for (const product of products) {
      // DROPSHIP products carry no Stock Owner — they don't participate in this breakdown.
      if (!product.stockOwnerId) continue;
      const entry = productsPerStockOwnerMap.get(product.stockOwnerId) ?? {
        stockOwnerId: product.stockOwnerId,
        productCount: 0,
        totalStockQuantity: 0,
      };
      entry.productCount += 1;
      entry.totalStockQuantity += product.stockQuantity;
      productsPerStockOwnerMap.set(product.stockOwnerId, entry);
    }
    const productsPerStockOwner = Array.from(productsPerStockOwnerMap.values()).map((entry) => ({
      ...entry,
      name: nameOf(entry.stockOwnerId),
    }));

    // Every currently-open order company-wide (not just this cycle) that's sat in status too long.
    const openOrders = await this.orderModel.findAll({
      where: { companyId, status: { [Op.in]: OPEN_STATUSES } },
      order: [["statusChangedAt", "ASC"]],
    });
    const now = new Date();
    const agingOrders = openOrders
      .filter((o) => isOrderStale(o.status, o.statusChangedAt, company.staleOrderDays, now))
      .map((o) => ({
        orderId: o.id,
        ebayOrderRef: o.ebayOrderRef,
        status: o.status,
        items: itemSummary(o),
        daysInStatus: daysInStatus(o.statusChangedAt, now),
        accountHolderName: nameOf(clientOf(o)),
        stockOwnerName: stockOwnerIds(o).map(nameOf).join(", ") || null,
        threePlName: o.threePlId ? nameOf(o.threePlId) : null,
      }));

    const statuses = Object.values(OrderStatus);
    const ordersPerUser = new Map<
      string,
      { userId: string; name: string; role: Role; byStatus: Record<string, number> }
    >();
    const addRow = (userId: string, role: Role, status: OrderStatus) => {
      const key = `${userId}:${role}`;
      const row =
        ordersPerUser.get(key) ??
        {
          userId,
          name: nameOf(userId),
          role,
          byStatus: Object.fromEntries(statuses.map((s) => [s, 0])),
        };
      row.byStatus[status] += 1;
      ordersPerUser.set(key, row);
    };
    for (const o of allOrders) {
      addRow(clientOf(o), o.externalBuyerId ? Role.EXTERNAL_BUYER : Role.ACCOUNT_HOLDER, o.status);
      for (const stockOwnerId of stockOwnerIds(o)) addRow(stockOwnerId, Role.STOCK_OWNER, o.status);
      if (o.threePlId) addRow(o.threePlId, Role.THREE_PL, o.status);
    }

    const ordersByStatus = Object.fromEntries(
      statuses.map((s) => [s, allOrders.filter((o) => o.status === s).length]),
    );

    // Cumulative profit-to-date, split by source, one point per day from cycle start through today.
    const today = new Date();
    const lastDay = today < end ? today : new Date(end.getTime() - 1);
    const profitSeries: { date: string; accountHolders: number; threePl: number; stockOwners: number }[] = [];
    let cAh = 0;
    let c3pl = 0;
    let cStock = 0;
    for (let d = new Date(start); d <= lastDay; d.setDate(d.getDate() + 1)) {
      const dayEnd = new Date(d);
      dayEnd.setDate(dayEnd.getDate() + 1);
      const dayOrders = orders.filter((o) => o.createdAt >= d && o.createdAt < dayEnd);
      for (const o of dayOrders) {
        const f = this.finance.compute(o);
        cAh = round2(cAh + f.companyRemainderFromOrder);
        c3pl = round2(c3pl + f.threePlMarkup);
        cStock = round2(cStock + f.stockOwnerShareCut + f.productMarkup);
      }
      profitSeries.push({ date: d.toISOString().slice(0, 10), accountHolders: cAh, threePl: c3pl, stockOwners: cStock });
    }

    // Orders placed per day this cycle (not cumulative), overall and split per account holder.
    const ordersPerDay = buildDailySeries(start, end, allOrders, () => 1);
    const accountHolderIds = Array.from(new Set(orders.map(clientOf)));
    const ordersPerDayByAccountHolder = accountHolderIds.map((accountHolderId) => ({
      accountHolderId,
      name: nameOf(accountHolderId),
      series: buildDailySeries(
        start,
        end,
        allOrders.filter((o) => clientOf(o) === accountHolderId),
        () => 1,
      ),
    }));

    const uninvoiced = await this.uninvoiced(companyId, { role: "COMPANY" });
    return {
      uninvoiced,
      financialsHidden: !showMoney,
      cycleStart: start,
      cycleEnd: end,
      totalCompanyProfit: showMoney ? totalCompanyProfit : null,
      orderCount: orders.length,
      ordersByStatus,
      ordersPerUser: Array.from(ordersPerUser.values()),
      profitSeries: showMoney ? profitSeries : [],
      ordersPerDay,
      ordersPerDayByAccountHolder,
      userStats,
      productsPerStockOwner,
      agingOrders,
      staleOrderDays: company.staleOrderDays,
      salesByAccountHolder: Array.from(salesByAccountHolder.entries()).map(([accountHolderId, v]) => ({
        accountHolderId,
        name: nameOf(accountHolderId),
        orderCount: v.orderCount,
        profit: showMoney ? v.profit : null,
      })),
    };
  }

  /** Orders with at least one item from this Stock Owner. */
  /**
   * Not-yet-invoiced orders for one user, all time, counted per status (decided 2026-10-08). Per role, "invoiced" is
   * that role's own invoice id: the AH / 3PL id on the order, a Stock Owner's id on each of their items. For Admin/Staff
   * an order is open while any part of it is: the AH side, the 3PL side (if it has a 3PL) or any Stock Owner item.
   */
  private async uninvoiced(companyId: string, who: { role: "AH" | "SO" | "3PL" | "COMPANY"; userId?: string }) {
    let where: Record<string | symbol, unknown>;
    if (who.role === "AH") {
      where = { companyId, accountHolderId: who.userId, accountHolderInvoiceId: null };
    } else if (who.role === "3PL") {
      // 3PLs never see PENDING orders.
      where = { companyId, threePlId: who.userId, threePlInvoiceId: null, status: { [Op.ne]: OrderStatus.PENDING } };
    } else if (who.role === "SO") {
      const items = await this.orderItemModel.findAll({
        attributes: ["orderId"],
        where: { stockOwnerId: who.userId, stockOwnerInvoiceId: null },
      });
      where = { companyId, id: [...new Set(items.map((i) => i.orderId))] };
    } else {
      const openItems = await this.orderItemModel.findAll({
        attributes: ["orderId"],
        where: { stockOwnerId: { [Op.ne]: null }, stockOwnerInvoiceId: null },
        include: [{ model: Order, attributes: [], where: { companyId } }],
      });
      where = {
        companyId,
        [Op.or]: [
          // External orders have no Account Holder side (paid from the buyer's credit; decided 2026-12-09).
          { accountHolderId: { [Op.ne]: null }, accountHolderInvoiceId: null },
          { threePlId: { [Op.ne]: null }, threePlInvoiceId: null },
          { id: [...new Set(openItems.map((i) => i.orderId))] },
        ],
      };
    }
    const rows = (await this.orderModel.unscoped().count({ where, group: ["status"] })) as unknown as {
      status: OrderStatus;
      count: number;
    }[];
    const byStatus = Object.fromEntries(Object.values(OrderStatus).map((st) => [st, 0])) as Record<OrderStatus, number>;
    for (const r of rows) byStatus[r.status] = Number(r.count);
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
    if (who.role !== "3PL") return { total, byStatus };
    // STOCK 3PLs also get a "No tracking #" card: shipped/delivered with no tracking number entered yet. A DROPSHIP 3PL
    // doesn't enter tracking numbers (decided 2026-10-08), so it doesn't.
    const profile = await this.threePlProfileModel.findByPk(who.userId);
    if (profile?.fulfillmentType === ProductFulfillmentType.DROPSHIP) return { total, byStatus };
    const noTracking = await this.orderModel.unscoped().count({
      where: {
        ...where,
        status: [OrderStatus.SHIPPED, OrderStatus.DELIVERED],
        [Op.or]: [{ trackingNumber: null }, { trackingNumber: "" }],
      },
    });
    return { total, byStatus, noTracking };
  }

  private async orderIdsForStockOwner(stockOwnerId: string): Promise<string[]> {
    const items = await this.orderItemModel.findAll({ attributes: ["orderId"], where: { stockOwnerId } });
    return [...new Set(items.map((i) => i.orderId))];
  }

  private async cycle(companyId: string, billingCycleStartDay: number) {
    const company = await this.companyModel.findByPk(companyId);
    const anchor = billingCycleStartDay ?? company?.billingAnchorDay ?? 1;
    return { ...currentCycle(anchor, new Date()), staleOrderDays: company?.staleOrderDays ?? 3 };
  }
}

function itemSummary(order: Order): { productId: string; quantity: number }[] {
  return order.items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
}

function totalUnits(order: Order): number {
  return order.items.reduce((sum, i) => sum + i.quantity, 0);
}

function stockOwnerIds(order: Order): string[] {
  return [...new Set(order.items.map((i) => i.stockOwnerId).filter((id): id is string => !!id))];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Resolves the active list range: explicit filter dates win, otherwise the billing cycle. `endDate` is inclusive. */
function resolveRange(filters: DashboardOrderFilters, cycle: { start: Date; end: Date }): { start: Date; end: Date } {
  const start = filters.startDate ? new Date(`${filters.startDate}T00:00:00`) : cycle.start;
  const end = filters.endDate ? inclusiveEnd(new Date(`${filters.endDate}T00:00:00`)) : cycle.end;
  return { start, end };
}

/** Converts an inclusive calendar date into the exclusive upper bound covering that whole day. */
function inclusiveEnd(date: Date): Date {
  return new Date(date.getTime() + 24 * 60 * 60 * 1000);
}

/** Converts an exclusive upper bound back into the last inclusive calendar date it covers, for display. */
function lastInclusiveDay(exclusiveEnd: Date): Date {
  return new Date(exclusiveEnd.getTime() - 24 * 60 * 60 * 1000);
}

/** Buckets `orders` by calendar day (by createdAt) from `start` through `end` (exclusive) or today, whichever is sooner. */
function buildDailySeries(start: Date, end: Date, orders: Order[], valueFn: (o: Order) => number): { date: string; value: number }[] {
  const today = new Date();
  const lastDay = today < end ? today : new Date(end.getTime() - 1);
  const series: { date: string; value: number }[] = [];
  for (let d = new Date(start); d <= lastDay; d.setDate(d.getDate() + 1)) {
    const dayEnd = new Date(d);
    dayEnd.setDate(dayEnd.getDate() + 1);
    const dayOrders = orders.filter((o) => o.createdAt >= d && o.createdAt < dayEnd);
    const value = round2(dayOrders.reduce((sum, o) => sum + valueFn(o), 0));
    series.push({ date: d.toISOString().slice(0, 10), value });
  }
  return series;
}

/**
 * Who the order was sold to: its Account Holder, or the External buyer that placed it (decided 2026-12-09) — External
 * buyers appear in the company dashboard's per-client figures next to Account Holders.
 */
function clientOf(order: { accountHolderId: string | null; externalBuyerId: string | null }): string {
  return order.accountHolderId ?? order.externalBuyerId ?? "";
}
