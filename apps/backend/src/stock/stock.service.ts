import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import {
  Role,
  StockMovementType,
  ProductFulfillmentType,
  type PaginatedResult,
  type ProductSalesDto,
  type StockMovementDto,
  type TopProductDto,
  type TopProductsPeriod,
} from "@ebay-order-management/shared";
import { Op, QueryTypes, type WhereOptions } from "sequelize";
import type { JwtPayload } from "../auth/jwt.strategy";
import type { Paging } from "../common/pagination.util";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { Product } from "../database/models/product.model";
import { ProductStock } from "../database/models/product-stock.model";
import { StockMovement } from "../database/models/stock-movement.model";
import { User } from "../database/models/user.model";
import { productLabel } from "../products/product-label.util";
import type { CreateStockMovementDto } from "./dto/stock-movement.dto";
import { StockLedgerService } from "./stock-ledger.service";

const MANAGER_ROLES = [Role.ADMIN, Role.STAFF, Role.SUPER_ADMIN, Role.PLATFORM_STAFF];
/** A unit counts as sold unless its order was cancelled or refunded before it shipped (by the order date). */
const SOLD_SQL = `o.status <> 'CANCELLED' AND NOT (o.status = 'REFUNDED' AND o.shipped_at IS NULL)`;

/** What a requester may do with one product family's stock. */
interface FamilyAccess {
  /** Every 3PL's movements + sales (managers, the product's Stock Owner). */
  full: boolean;
  /** A 3PL viewer: only its own warehouse. */
  ownThreePlId: string | null;
  canManage: boolean;
}

/**
 * Stock history and sales trends (decided 2026-12-09). Adding / removing stock: Admin and Staff with canManageStock
 * (any 3PL), the product's Stock Owner (any 3PL holding it), a 3PL (its own warehouse only); removing needs a note. Who
 * sees: managers and the Stock Owner everything incl. monthly sales; a 3PL its own warehouse's movements only.
 */
@Injectable()
export class StockService {
  constructor(
    @InjectModel(Product) private readonly productModel: typeof Product,
    @InjectModel(ProductStock) private readonly stockModel: typeof ProductStock,
    @InjectModel(StockMovement) private readonly movementModel: typeof StockMovement,
    @InjectModel(User) private readonly userModel: typeof User,
    @InjectModel(BackofficeStaffProfile) private readonly backofficeStaffModel: typeof BackofficeStaffProfile,
    private readonly ledger: StockLedgerService,
  ) {}

  async addMovement(companyId: string, requester: JwtPayload, dto: CreateStockMovementDto) {
    const product = await this.productModel.findOne({ where: { id: dto.productId, companyId } });
    if (!product) throw new NotFoundException("Product not found");
    if (product.fulfillmentType !== ProductFulfillmentType.STOCK) throw new BadRequestException("Dropship products hold no stock");
    const main = product.parentProductId ? await this.productModel.findByPk(product.parentProductId) : product;
    const access = await this.access(requester, main!);
    if (!access.canManage || (access.ownThreePlId && access.ownThreePlId !== dto.threePlId)) {
      throw new ForbiddenException("You can't change this product's stock at that 3PL");
    }
    const removing = dto.direction === "REMOVE";
    if (removing && !dto.note?.trim()) throw new BadRequestException("Say why the stock is removed (e.g. damaged, recount)");
    const actor = await this.ledger.actorOf(requester);

    return this.productModel.sequelize!.transaction(async (transaction) => {
      const row = await this.stockModel.findOne({
        where: { productId: product.id, threePlId: dto.threePlId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!row) throw new BadRequestException("That 3PL doesn't hold this product — add the 3PL on the product first");
      if (removing && dto.quantity > row.quantity) {
        throw new BadRequestException(`Only ${Math.max(row.quantity, 0)} unit${row.quantity === 1 ? " is" : "s are"} in stock at that 3PL`);
      }
      const after = await this.ledger.move(product, dto.threePlId, removing ? -dto.quantity : dto.quantity, transaction, {
        type: removing ? StockMovementType.REMOVED : StockMovementType.ADDED,
        note: dto.note,
        actor,
      });
      return { productId: product.id, threePlId: dto.threePlId, quantity: after };
    });
  }

  /** The family's movements, newest first. A 3PL viewer only gets its own warehouse's. */
  async movements(
    companyId: string,
    requester: JwtPayload,
    id: string,
    paging: Paging,
    filter: { threePlId?: string; productId?: string },
  ): Promise<PaginatedResult<StockMovementDto>> {
    const { main, family } = await this.family(companyId, id);
    const access = await this.access(requester, main);
    const where: WhereOptions = { productId: family.map((p) => p.id) };
    if (filter.productId) {
      if (!family.some((p) => p.id === filter.productId)) throw new NotFoundException("Product not found");
      Object.assign(where, { productId: filter.productId });
    }
    const threePlId = access.ownThreePlId ?? filter.threePlId;
    if (threePlId) Object.assign(where, { threePlId });

    const { rows, count } = await this.movementModel.findAndCountAll({
      where,
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
      limit: paging.pageSize,
      offset: paging.offset,
    });
    const threePlIds = [...new Set(rows.map((r) => r.threePlId).filter((v): v is string => !!v))];
    const threePls = threePlIds.length ? await this.userModel.findAll({ where: { id: threePlIds }, attributes: ["id", "name", "email"] }) : [];
    const threePlName = new Map(threePls.map((u) => [u.id, u.name || u.email]));
    const inFamily = family.length > 1;
    const labelOf = new Map(family.map((p) => [p.id, productLabel(p, inFamily)]));
    return {
      data: rows.map((r) => ({
        id: r.id,
        productId: r.productId,
        productLabel: labelOf.get(r.productId) ?? "",
        threePlId: r.threePlId,
        threePlName: r.threePlId ? (threePlName.get(r.threePlId) ?? null) : null,
        type: r.type,
        delta: r.delta,
        quantityAfter: r.quantityAfter,
        orderId: r.orderId,
        orderRef: r.orderRef,
        note: r.note,
        createdByName: r.createdByName,
        createdAt: r.createdAt.toISOString(),
      })),
      total: count,
      page: paging.page,
      pageSize: paging.pageSize,
    };
  }

  /** Units sold per month over the last `months` months (this month included), for the whole family and each product. */
  async sales(companyId: string, requester: JwtPayload, id: string, months: number): Promise<ProductSalesDto> {
    const { main, family } = await this.family(companyId, id);
    const access = await this.access(requester, main);
    if (!access.full) throw new ForbiddenException("Only managers and the product's Stock Owner see its sales");
    const count = Math.min(Math.max(Math.floor(months) || 12, 1), 36);
    const keys = monthKeys(count);
    const rows = await this.productModel.sequelize!.query<{ product_id: string; m: string; units: number }>(
      `SELECT oi.product_id, to_char(o.order_date, 'YYYY-MM') AS m, SUM(oi.quantity)::int AS units
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.company_id = :companyId AND oi.product_id IN (:ids) AND o.order_date >= :from AND ${SOLD_SQL}
       GROUP BY 1, 2`,
      { replacements: { companyId, ids: family.map((p) => p.id), from: `${keys[0]}-01` }, type: QueryTypes.SELECT },
    );
    const inFamily = family.length > 1;
    const series = family.map((p) => ({
      productId: p.id,
      label: productLabel(p, inFamily),
      units: keys.map((k) => rows.filter((r) => r.product_id === p.id && r.m === k).reduce((s, r) => s + Number(r.units), 0)),
    }));
    return { months: keys, total: keys.map((_, i) => series.reduce((s, x) => s + x.units[i], 0)), series };
  }

  /** The 10 best sellers by units (variations count toward their main product): the company, or a Stock Owner's own. */
  async topProducts(companyId: string, requester: JwtPayload, period: TopProductsPeriod): Promise<TopProductDto[]> {
    const isManager = requester.roles.some((r) => MANAGER_ROLES.includes(r));
    const stockOwnerId = isManager ? null : requester.roles.includes(Role.STOCK_OWNER) ? requester.sub : undefined;
    if (stockOwnerId === undefined) throw new ForbiddenException("Only managers and Stock Owners see the best sellers");
    const months = { MONTH: 1, "3M": 3, "6M": 6, "12M": 12, ALL: 0 }[period] ?? 3;
    const from = months ? `${monthKeys(months)[0]}-01` : null;
    const rows = await this.productModel.sequelize!.query<{ main_id: string; units: number }>(
      `SELECT COALESCE(p.parent_product_id, p.id) AS main_id, SUM(oi.quantity)::int AS units
       FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
       WHERE o.company_id = :companyId AND ${SOLD_SQL}
         ${from ? "AND o.order_date >= :from" : ""}
         ${stockOwnerId ? "AND p.stock_owner_id = :stockOwnerId" : ""}
       GROUP BY 1 ORDER BY units DESC LIMIT 10`,
      { replacements: { companyId, from, stockOwnerId }, type: QueryTypes.SELECT },
    );
    if (!rows.length) return [];
    const products = await this.productModel.findAll({ where: { id: rows.map((r) => r.main_id) } });
    const byId = new Map(products.map((p) => [p.id, p]));
    return rows
      .filter((r) => byId.has(r.main_id))
      .map((r) => {
        const p = byId.get(r.main_id)!;
        return { productId: p.id, title: p.title, sku: p.sku, imageUrl: p.imageUrl, units: Number(r.units) };
      });
  }

  private async family(companyId: string, id: string) {
    const product = await this.productModel.findOne({ where: { id, companyId } });
    if (!product) throw new NotFoundException("Product not found");
    const main = product.parentProductId ? await this.productModel.findByPk(product.parentProductId) : product;
    if (!main) throw new NotFoundException("Product not found");
    const variations = await this.productModel.findAll({
      where: { parentProductId: main.id },
      order: [
        ["position", "ASC"],
        ["createdAt", "ASC"],
      ],
    });
    return { main, family: [main, ...variations] };
  }

  private async access(requester: JwtPayload, main: Product): Promise<FamilyAccess> {
    // The product's Stock Owner may always add / remove (even when its account is also Staff without canManageStock).
    const isOwner = requester.realm === "portal" && requester.roles.includes(Role.STOCK_OWNER) && main.stockOwnerId === requester.sub;
    if (requester.roles.some((r) => MANAGER_ROLES.includes(r))) {
      return { full: true, ownThreePlId: null, canManage: isOwner || (await this.canManageStock(requester)) };
    }
    if (requester.roles.includes(Role.STOCK_OWNER) && main.stockOwnerId === requester.sub) {
      return { full: true, ownThreePlId: null, canManage: true };
    }
    if (requester.roles.includes(Role.THREE_PL)) {
      const held = await this.stockModel.count({
        where: { threePlId: requester.sub, productId: { [Op.in]: await this.familyIds(main) } },
      });
      const moved = held ? 0 : await this.movementModel.count({ where: { threePlId: requester.sub, productId: await this.familyIds(main) } });
      if (held || moved) return { full: false, ownThreePlId: requester.sub, canManage: held > 0 };
    }
    throw new NotFoundException("Product not found");
  }

  private async familyIds(main: Product) {
    const variations = await this.productModel.findAll({ where: { parentProductId: main.id }, attributes: ["id"] });
    return [main.id, ...variations.map((v) => v.id)];
  }

  /** canManageStock, as PermissionsGuard reads it. */
  private async canManageStock(requester: JwtPayload) {
    if (requester.roles.includes(Role.SUPER_ADMIN)) return true;
    if (requester.realm === "backoffice") {
      const profile = await this.backofficeStaffModel.findByPk(requester.sub);
      return requester.roles.includes(Role.PLATFORM_STAFF) && !!profile?.canManageStock;
    }
    if (requester.roles.includes(Role.ADMIN)) return true;
    return !!requester.staffPermissions?.canManageStock;
  }
}

/** The last `count` months as "YYYY-MM", oldest first, ending with the current month. */
function monthKeys(count: number): string[] {
  const now = new Date();
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return keys;
}
