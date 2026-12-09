import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Op, Sequelize, type Transaction } from "sequelize";
import { InjectModel } from "@nestjs/sequelize";
import { Currency, OrderStatus, PRODUCT_MAX_IMAGES, ProductFulfillmentType, Role, StockMovementType, UserStatus } from "@ebay-order-management/shared";
import { Product } from "../database/models/product.model";
import { ProductStock } from "../database/models/product-stock.model";
import { ThreePlProfile } from "../database/models/three-pl-profile.model";
import { Order } from "../database/models/order.model";
import { OrderItem } from "../database/models/order-item.model";
import { User } from "../database/models/user.model";
import type { JwtPayload } from "../auth/jwt.strategy";
import { likeContains, type Paging } from "../common/pagination.util";
import { CreateProductDto, ProductStockInputDto, ProductVariationDto, UpdateProductDto } from "./dto/product.dto";
import { variationName } from "./product-label.util";
import { isCompanyUserWithRole } from "../common/company-user.util";
import { OwnerPricingService } from "../owner-pricing/owner-pricing.service";
import { ExchangeRatesService } from "../exchange-rates/exchange-rates.service";
import { StockLedgerService, type StockActor } from "../stock/stock-ledger.service";

// A main product's variations, in order.
const VARIATION_ORDER: [string, string][] = [
  ["position", "ASC"],
  ["createdAt", "ASC"],
];

// Prices are in the Stock Owner's currency, so every product response carries it (and the owner's name, for lists).
const WITH_CURRENCY = { include: [{ model: User, as: "stockOwner", attributes: ["id", "currency", "name", "email"] }] };

// Each product's 3PL rows, oldest first (the order they were added on the form).
const STOCK_INCLUDE = {
  include: [{ model: User, as: "threePl", attributes: ["id", "name", "email"] }],
  order: [
    ["createdAt", "ASC"],
    ["id", "ASC"],
  ] as [string, string][],
};

type StockRows = Map<string, ProductStock[]>;

function withCurrency(product: Product, stocks: StockRows) {
  const { stockOwner, ...json } = product.toJSON() as Product & { stockOwner?: User | null };
  return {
    ...json,
    currency: stockOwner?.currency ?? null,
    stockOwnerName: stockOwner ? stockOwner.name || stockOwner.email : null,
    stocks: (stocks.get(product.id) ?? []).map((row) => ({
      threePlId: row.threePlId,
      threePlName: row.threePl ? row.threePl.name || row.threePl.email : "",
      quantity: row.quantity,
    })),
  };
}

type ProductJson = ReturnType<typeof withCurrency>;

export interface ProductListFilters {
  stockOwnerId?: string;
  fulfillmentType?: ProductFulfillmentType;
  /** Case-insensitive partial matches. */
  title?: string;
  sku?: string;
  /** Products held at this 3PL (managers only). */
  threePlId?: string;
}

/**
 * Same test OrdersService uses to show a Stock Owner only their own order items: a portal Stock Owner account that
 * isn't also a manager or Account Holder (an Account Holder needs every product on their orders).
 */
function isStockOwnerOnly(requester: JwtPayload) {
  const roles = requester.roles;
  return (
    requester.realm !== "backoffice" &&
    roles.includes(Role.STOCK_OWNER) &&
    !roles.some((r) => r === Role.ADMIN || r === Role.STAFF || r === Role.ACCOUNT_HOLDER)
  );
}

/** A Stock Owner sees their cost and buy price, never the price the company charges the Account Holder. */
function forStockOwner<T extends { sellPrice?: unknown }>(product: T) {
  return { ...product, sellPrice: null };
}

/**
 * A portal 3PL account that isn't also a manager, Account Holder or Stock Owner (decided 2026-11-03): it only receives
 * the products it holds stock of, with its own quantity only and no prices.
 */
function isThreePlOnly(requester: JwtPayload) {
  const roles = requester.roles;
  return (
    requester.realm !== "backoffice" &&
    roles.includes(Role.THREE_PL) &&
    !roles.some((r) => r === Role.ADMIN || r === Role.STAFF || r === Role.ACCOUNT_HOLDER || r === Role.STOCK_OWNER)
  );
}

/** An Account Holder (not also a manager) sees the total stock only, not where it's held. */
function isAccountHolderOnly(requester: JwtPayload) {
  const roles = requester.roles;
  return requester.realm !== "backoffice" && roles.includes(Role.ACCOUNT_HOLDER) && !roles.some((r) => r === Role.ADMIN || r === Role.STAFF);
}

function forThreePl(product: ProductJson, threePlId: string): ProductJson {
  const own = product.stocks.filter((s) => s.threePlId === threePlId);
  return {
    ...product,
    stockOwnerCost: null,
    buyPrice: null,
    sellPrice: null,
    stockQuantity: own.reduce((sum, s) => sum + s.quantity, 0),
    stocks: own,
  };
}

/** A portal External buyer account (decided 2026-12-09) that isn't also a manager or another partner role. */
export function isExternalBuyerOnly(requester: JwtPayload) {
  const roles = requester.roles;
  return (
    requester.realm !== "backoffice" &&
    roles.includes(Role.EXTERNAL_BUYER) &&
    !roles.some((r) => r === Role.ADMIN || r === Role.STAFF || r === Role.ACCOUNT_HOLDER || r === Role.STOCK_OWNER || r === Role.THREE_PL)
  );
}

/**
 * What an External buyer sees of a resale product: the sale price (the product's sell price) converted into its own
 * currency, and per 3PL the units available (never below 0) and that 3PL's resale charge, also converted. No Stock Owner,
 * cost or buy price.
 */
export interface ExternalView {
  currency: Currency;
  /** PKR per unit, for every currency involved. */
  rates: Partial<Record<Currency, number>>;
  /** 3PL id → its currency and resale charge (STOCK 3PLs that aren't deactivated). */
  threePls: Map<string, { currency: Currency; resaleCharge: number }>;
}

function forExternalBuyer(product: ProductJson, view: ExternalView): ProductJson {
  const convert = (amount: number | null, from: Currency | null) => {
    if (amount == null || !from || !view.rates[from] || !view.rates[view.currency]) return null;
    return Math.round(((amount * view.rates[from]!) / view.rates[view.currency]!) * 100) / 100;
  };
  const stocks = product.stocks
    .filter((s) => view.threePls.has(s.threePlId))
    .map((s) => {
      const tpl = view.threePls.get(s.threePlId)!;
      return { ...s, quantity: Math.max(s.quantity, 0), resaleCharge: convert(tpl.resaleCharge, tpl.currency) ?? 0 };
    });
  return {
    ...product,
    stockOwnerId: null,
    stockOwnerName: null,
    stockOwnerCost: null,
    buyPrice: null,
    sellPrice: convert(product.sellPrice, product.currency),
    currency: view.currency,
    stocks,
    stockQuantity: stocks.reduce((sum, s) => sum + s.quantity, 0),
  };
}

/** The product as this requester may see it (prices and per-3PL stock depend on the role). */
function forViewer(product: ProductJson, requester: JwtPayload): ProductJson {
  if (isThreePlOnly(requester)) return forThreePl(product, requester.sub);
  if (isStockOwnerOnly(requester)) return forStockOwner(product);
  if (isAccountHolderOnly(requester)) return { ...product, stocks: [] };
  return product;
}

/**
 * Subquery: ids of the products this 3PL holds stock of (a row, even at 0). With `orAssigned`, also the products on
 * its own orders (a dropship 3PL holds none; a stock 3PL may have been taken off a product since).
 */
function heldBy(sequelize: Sequelize, threePlId: string, orAssigned = false) {
  const id = sequelize.escape(threePlId);
  const held = `SELECT product_id FROM product_stocks WHERE three_pl_id = ${id}`;
  const assigned = `SELECT oi.product_id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.three_pl_id = ${id}`;
  return Sequelize.literal(`(${held}${orAssigned ? ` UNION ${assigned}` : ""})`);
}

@Injectable()
export class ProductsService {
  constructor(
    @InjectModel(Product) private readonly productModel: typeof Product,
    @InjectModel(OrderItem) private readonly orderItemModel: typeof OrderItem,
    @InjectModel(ProductStock) private readonly productStockModel: typeof ProductStock,
    @InjectModel(User) private readonly userModel: typeof User,
    private readonly ownerPricing: OwnerPricingService,
    private readonly exchangeRates: ExchangeRatesService,
    @InjectModel(ThreePlProfile) private readonly threePlProfileModel: typeof ThreePlProfile,
    private readonly stockLedger: StockLedgerService,
  ) {}

  /** The rates and 3PL charges an External buyer's product view needs (see forExternalBuyer). */
  private async externalView(companyId: string, buyerId: string, products: Product[]): Promise<ExternalView> {
    const buyer = await this.userModel.findByPk(buyerId, { attributes: ["id", "currency"] });
    const profiles = await this.threePlProfileModel.findAll({
      where: { fulfillmentType: ProductFulfillmentType.STOCK },
      include: [{ model: User, required: true, where: { companyId, status: UserStatus.ACTIVE }, attributes: ["id", "currency"] }],
    });
    const threePls = new Map(profiles.map((p) => [p.userId, { currency: p.user.currency, resaleCharge: p.resaleCharge }]));
    const currency = buyer?.currency ?? Currency.GBP;
    const currencies = new Set<Currency>([currency, ...[...threePls.values()].map((t) => t.currency)]);
    for (const p of products) {
      const c = (p as Product & { stockOwner?: User | null }).stockOwner?.currency;
      if (c) currencies.add(c);
    }
    let rates: Partial<Record<Currency, number>> = {};
    try {
      rates = await this.exchangeRates.resolve(currencies);
    } catch {
      // No rate at all: prices show as unavailable rather than failing the page; ordering re-checks the rates.
    }
    return { currency, rates, threePls };
  }

  /** The 3PL rows of these products, by product id. */
  private async stocksOf(productIds: string[], transaction?: Transaction): Promise<StockRows> {
    const rows = productIds.length
      ? await this.productStockModel.findAll({ where: { productId: productIds }, ...STOCK_INCLUDE, transaction })
      : [];
    const byProduct: StockRows = new Map();
    for (const row of rows) byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);
    return byProduct;
  }

  /** Whole list (pickers) when `paging` is null, otherwise one page with the total. */
  async list(companyId: string, requester: JwtPayload, filters: ProductListFilters = {}, paging: Paging | null = null) {
    // A Stock Owner only ever sees their own products, whatever filter is passed.
    const ownerOnly = isStockOwnerOnly(requester);
    const owner = ownerOnly ? requester.sub : filters.stockOwnerId;
    const where: Record<string | symbol, unknown> = { companyId, ...(owner ? { stockOwnerId: owner } : {}) };
    if (filters.fulfillmentType && Object.values(ProductFulfillmentType).includes(filters.fulfillmentType))
      where.fulfillmentType = filters.fulfillmentType;
    // Variations share their main product's title, type, Stock Owner and 3PLs, so those filters match whole families.
    if (filters.title?.trim()) where.title = { [Op.iLike]: likeContains(filters.title.trim()) };
    // A 3PL's Products page lists only the products it holds; its whole list (orders list / dashboard labels) also has
    // the products on its own orders. Managers can filter by 3PL.
    const threePlOnly = isThreePlOnly(requester);
    // External buyers only see the STOCK products marked for resale (decided 2026-12-09).
    const externalOnly = isExternalBuyerOnly(requester);
    if (externalOnly) {
      const resale = { fulfillmentType: ProductFulfillmentType.STOCK, resaleEnabled: true };
      if (paging) Object.assign(where, resale);
      else {
        // The whole list (order labels) also has the products on its own orders, even if no longer for resale.
        const me = this.productModel.sequelize!.escape(requester.sub);
        where[Op.and] = [
          {
            [Op.or]: [
              resale,
              {
                id: {
                  [Op.in]: Sequelize.literal(
                    `(SELECT oi.product_id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.external_buyer_id = ${me})`,
                  ),
                },
              },
            ],
          },
        ];
      }
    }
    const heldAt = threePlOnly ? requester.sub : filters.threePlId;
    if (heldAt) where.id = { [Op.in]: heldBy(this.productModel.sequelize!, heldAt, threePlOnly && !paging) };
    const sku = filters.sku?.trim();
    if (paging) {
      // Paged lists show main products, each with its variations; a SKU search also finds a main product through one
      // of its variations' SKUs.
      where.parentProductId = null;
      if (sku) {
        const pattern = this.productModel.sequelize!.escape(likeContains(sku));
        where[Op.or] = [
          { sku: { [Op.iLike]: likeContains(sku) } },
          {
            id: {
              [Op.in]: Sequelize.literal(
                `(SELECT parent_product_id FROM products WHERE parent_product_id IS NOT NULL AND sku ILIKE ${pattern})`,
              ),
            },
          },
        ];
      }
    } else if (sku) where.sku = { [Op.iLike]: likeContains(sku) };

    // id breaks createdAt ties so pages never overlap.
    const query = {
      where,
      order: [
        ["createdAt", "DESC"],
        ["id", "ASC"],
      ] as [string, string][],
      ...WITH_CURRENCY,
    };
    const { rows: products, count } = paging
      ? await this.productModel.findAndCountAll({ ...query, limit: paging.pageSize, offset: paging.offset })
      : { rows: await this.productModel.findAll(query), count: 0 };
    const variations = paging ? await this.variationsOf(products.map((p) => p.id)) : [];
    const stocks = await this.stocksOf([...products, ...variations].map((p) => p.id));
    // Variations share their main product's 3PLs; this only guards against a family that drifted apart.
    const visibleVariations = heldAt ? variations.filter((v) => stocks.get(v.id)?.some((s) => s.threePlId === heldAt)) : variations;

    const sold = ownerOnly ? await this.unitsSold(companyId, requester.sub) : null;
    const external = externalOnly ? await this.externalView(companyId, requester.sub, [...products, ...variations]) : null;
    const shape = (p: Product) => {
      const json = external ? forExternalBuyer(withCurrency(p, stocks), external) : forViewer(withCurrency(p, stocks), requester);
      return sold ? { ...json, unitsSold: sold.get(p.id) ?? 0 } : json;
    };
    const data = products.map((p) =>
      paging ? { ...shape(p), variations: visibleVariations.filter((v) => v.parentProductId === p.id).map(shape) } : shape(p),
    );
    return paging ? { data, total: count, page: paging.page, pageSize: paging.pageSize } : data;
  }

  private variationsOf(parentIds: string[], transaction?: Transaction) {
    if (!parentIds.length) return Promise.resolve([] as Product[]);
    return this.productModel.findAll({
      where: { parentProductId: parentIds },
      order: VARIATION_ORDER,
      ...WITH_CURRENCY,
      transaction,
    });
  }

  /**
   * Units of each product sold on this Stock Owner's own order lines, leaving out CANCELLED / REFUNDED orders (same
   * rule as the dashboard's "items sold").
   */
  private async unitsSold(companyId: string, stockOwnerId: string): Promise<Map<string, number>> {
    const items = await this.orderItemModel.findAll({
      attributes: ["productId", "quantity"],
      where: { stockOwnerId },
      include: [
        {
          model: Order,
          attributes: [],
          where: { companyId, status: { [Op.notIn]: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] } },
        },
      ],
    });
    const sold = new Map<string, number>();
    for (const i of items) sold.set(i.productId, (sold.get(i.productId) ?? 0) + i.quantity);
    return sold;
  }

  async get(companyId: string, id: string) {
    const product = await this.productModel.findOne({ where: { id, companyId }, ...WITH_CURRENCY });
    if (!product) throw new NotFoundException("Product not found");
    return product;
  }

  /** One product; a main product also carries its `variations`, in order. */
  async getWithCurrency(companyId: string, requester: JwtPayload, id: string) {
    const found = await this.get(companyId, id);
    const variations = found.parentProductId ? [] : await this.variationsOf([found.id]);
    const stocks = await this.stocksOf([found.id, ...variations.map((v) => v.id)]);
    const product = withCurrency(found, stocks);
    if (isStockOwnerOnly(requester) && product.stockOwnerId !== requester.sub) throw new NotFoundException("Product not found");
    if (isThreePlOnly(requester) && !product.stocks.some((s) => s.threePlId === requester.sub)) {
      throw new NotFoundException("Product not found");
    }
    if (isExternalBuyerOnly(requester)) {
      if (!found.resaleEnabled || found.fulfillmentType !== ProductFulfillmentType.STOCK) throw new NotFoundException("Product not found");
      const view = await this.externalView(companyId, requester.sub, [found, ...variations]);
      return { ...forExternalBuyer(product, view), variations: variations.map((v) => forExternalBuyer(withCurrency(v, stocks), view)) };
    }
    return {
      ...forViewer(product, requester),
      variations: variations.map((v) => forViewer(withCurrency(v, stocks), requester)),
    };
  }

  /**
   * Creates the product and its variations in one go; the response lists the variations in the order sent. The units
   * entered at each 3PL are recorded as INITIAL stock movements by `actor`.
   */
  async create(companyId: string, dto: CreateProductDto, actor: StockActor | null = null) {
    const variations = dto.variations ?? [];
    this.assertVariationsValid(dto, variations);
    // A STOCK product's starting units (left out = 0).
    dto.stocks = dto.stocks?.map((s) => ({ ...s, quantity: s.quantity ?? 0 }));
    await this.assertStockOwner(companyId, dto);
    const stocks = await this.validStocks(companyId, dto, variations);
    await this.assertSkusAvailable(companyId, [dto.sku, ...variations.map((v) => v.sku.trim())]);
    const product = await this.productModel.sequelize!.transaction(async (transaction) => {
      const created = await this.productModel.create({ companyId, ...this.toProductFields(dto) }, { transaction });
      await this.syncStocks(created, stocks, transaction, { initial: true, actor });
      await this.syncVariations(companyId, created, variations, transaction, actor);
      // Joins the owned products of Account Holders linked to its Stock Owner with auto-add on (decided 2026-11-19).
      await this.ownerPricing.onProductSaved(companyId, created, null, transaction);
      return created;
    });
    return this.withVariations(companyId, product.id);
  }

  /**
   * Full replacement of the product's fields. With `variations`, also replaces its list of variations; without, the
   * existing ones are kept and just follow the main product's title, type, Stock Owner and 3PLs (keeping their
   * quantities at 3PLs that stay; a 3PL taken off the product drops its rows, whatever stock they held).
   */
  async update(companyId: string, id: string, dto: UpdateProductDto, actor: StockActor | null = null) {
    const product = await this.get(companyId, id);
    if (product.parentProductId) {
      throw new BadRequestException("This is a variation. Edit it from its main product.");
    }
    // Stock history (decided 2026-12-09): on edit, quantities change only through recorded movements, so a quantity
    // for the product or an existing variation is refused rather than silently dropped. New variations may send theirs.
    if (dto.stocks?.some((s) => s.quantity !== undefined) || dto.variations?.some((v) => v.id && v.stocks?.some((s) => s.quantity !== undefined))) {
      throw new BadRequestException(
        "Stock quantities can't be set when editing a product — use Add / Remove stock (POST /stock/movements) so the change is recorded",
      );
    }
    const existing = await this.variationsOf([product.id]);
    const kept = dto.variations ?? existing.map((v) => ({ ...v.get({ plain: true }), id: v.id }) as ProductVariationDto);
    this.assertVariationsValid(dto, kept);
    await this.assertStockOwner(companyId, dto);
    const stocks = await this.validStocks(companyId, dto, dto.variations ?? []);
    await this.assertSkusAvailable(
      companyId,
      [dto.sku, ...(dto.variations ?? []).map((v) => v.sku.trim())],
      [product.id, ...existing.map((v) => v.id)],
    );
    // A product moved to another Stock Owner is treated like a new one for its Account Holders' auto-add.
    const previousStockOwnerId = product.fulfillmentType === ProductFulfillmentType.STOCK ? product.stockOwnerId : null;
    await this.productModel.sequelize!.transaction(async (transaction) => {
      product.set(this.toProductFields(dto));
      await product.save({ transaction });
      await this.ownerPricing.onProductSaved(companyId, product, previousStockOwnerId, transaction);
      // Existing quantities are kept (they change only through stock movements); a 3PL new to the product starts at 0.
      await this.syncStocks(product, stocks, transaction, { initial: false, actor });
      if (dto.variations) await this.syncVariations(companyId, product, dto.variations, transaction, actor);
      else await this.syncVariationsToMain(product, transaction, actor);
    });
    return this.withVariations(companyId, product.id);
  }

  private async withVariations(companyId: string, id: string) {
    const product = await this.get(companyId, id);
    const variations = await this.variationsOf([id]);
    const stocks = await this.stocksOf([id, ...variations.map((v) => v.id)]);
    return { ...withCurrency(product, stocks), variations: variations.map((v) => withCurrency(v, stocks)) };
  }

  /**
   * A STOCK product's 3PL rows: at least one, each 3PL once, every one a STOCK 3PL of this company. A variation may only
   * list the main product's 3PLs. DROPSHIP products hold no stock (an empty list).
   */
  private async validStocks(companyId: string, dto: CreateProductDto, variations: ProductVariationDto[]) {
    if (dto.fulfillmentType !== ProductFulfillmentType.STOCK) return [];
    const stocks = dto.stocks ?? [];
    if (!stocks.length) throw new BadRequestException("Add at least one 3PL holding this product");
    const ids = stocks.map((s) => s.threePlId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException("Each 3PL can only be added once");
    const threePls = await this.userModel.findAll({
      where: { id: ids, companyId },
      attributes: ["id"],
      include: [{ model: ThreePlProfile, required: true, attributes: ["fulfillmentType"] }],
    });
    const byId = new Map(threePls.map((u) => [u.id, u]));
    for (const id of ids) {
      const profile = (byId.get(id) as (User & { threePlProfile?: ThreePlProfile }) | undefined)?.threePlProfile;
      if (!profile) throw new BadRequestException("One of the selected 3PLs isn't a 3PL of this company");
      if (profile.fulfillmentType !== ProductFulfillmentType.STOCK) {
        throw new BadRequestException("Stock products can only be held at 3PLs set up for Stock fulfillment");
      }
    }
    for (const v of variations) {
      if (v.stocks?.some((s) => !ids.includes(s.threePlId))) {
        throw new BadRequestException(`Variation "${variationName(v) || v.sku}" lists a 3PL that isn't on the main product`);
      }
    }
    return stocks;
  }

  /**
   * Makes the product's 3PL rows exactly the 3PLs in `list` and sets its total. Rows of 3PLs left out are deleted,
   * whatever they held (decided 2026-11-03: a 3PL can be taken off a product at any time), recorded as
   * THREE_PL_REMOVED. Stock history (decided 2026-12-09): quantities are only taken from `list` when `initial` (a new
   * product or variation; recorded as INITIAL) — otherwise existing rows keep theirs and new 3PLs start at 0.
   */
  private async syncStocks(
    product: Product,
    list: Array<{ threePlId: string; quantity?: number }>,
    transaction: Transaction,
    ctx: { initial: boolean; actor: StockActor | null },
  ) {
    const existing = await this.productStockModel.findAll({ where: { productId: product.id }, transaction });
    const wanted = new Map(list.map((s) => [s.threePlId, ctx.initial ? (s.quantity ?? 0) : 0]));
    let total = 0;
    for (const row of existing) {
      if (!wanted.has(row.threePlId)) {
        if (row.quantity !== 0) {
          await this.stockLedger.record(product, row.threePlId, -row.quantity, 0, transaction, {
            type: StockMovementType.THREE_PL_REMOVED,
            note: "3PL taken off the product",
            actor: ctx.actor,
          });
        }
        await row.destroy({ transaction });
      } else total += row.quantity;
      wanted.delete(row.threePlId);
    }
    // Created in list order, so the rows come back in the order they were entered.
    for (const [threePlId, quantity] of wanted) {
      await this.productStockModel.create({ productId: product.id, threePlId, quantity }, { transaction });
      if (quantity !== 0) {
        await this.stockLedger.record(product, threePlId, quantity, quantity, transaction, {
          type: StockMovementType.INITIAL,
          note: "Initial stock",
          actor: ctx.actor,
        });
      }
      total += quantity;
    }
    if (product.stockQuantity !== total) {
      product.stockQuantity = total;
      await product.save({ transaction });
    }
  }

  /**
   * A variation's rows: the main product's 3PLs, each with the quantity sent (`stocks`), else what the variation already
   * has there (0 for a 3PL new to it).
   */
  private async syncVariationStocks(
    main: Product,
    variation: Product,
    sent: ProductStockInputDto[] | undefined,
    transaction: Transaction,
    ctx: { initial: boolean; actor: StockActor | null },
  ) {
    if (main.fulfillmentType !== ProductFulfillmentType.STOCK) return this.syncStocks(variation, [], transaction, ctx);
    const mainRows = await this.productStockModel.findAll({ where: { productId: main.id }, order: STOCK_INCLUDE.order, transaction });
    const current = await this.productStockModel.findAll({ where: { productId: variation.id }, transaction });
    await this.syncStocks(
      variation,
      mainRows.map((m) => ({
        threePlId: m.threePlId,
        quantity:
          sent?.find((s) => s.threePlId === m.threePlId)?.quantity ?? current.find((c) => c.threePlId === m.threePlId)?.quantity ?? 0,
      })),
      transaction,
      ctx,
    );
  }

  /**
   * Every variation needs a color or a size, and so does the main product once it has variations; no two of them may
   * share both (they'd look identical on orders and invoices).
   */
  private assertVariationsValid(main: CreateProductDto, variations: Array<Pick<ProductVariationDto, "color" | "size">>) {
    if (!variations.length) return;
    const all = [main, ...variations];
    if (all.some((v) => !variationName(v))) {
      throw new BadRequestException("Give the main product and every variation a color or a size, so they can be told apart.");
    }
    const seen = new Set<string>();
    for (const v of all) {
      const key = `${v.color?.trim().toLowerCase() ?? ""}|${v.size?.trim().toLowerCase() ?? ""}`;
      if (seen.has(key)) throw new BadRequestException(`Two variations are both "${variationName(v)}". Each needs its own color or size.`);
      seen.add(key);
    }
  }

  /**
   * Makes the product's variations exactly `list` (in that order): updates the ones with an id, creates the rest and
   * deletes the ones left out — refused while a left-out variation is on an order. Title, type, Stock Owner and the list
   * of 3PLs always come from the main product.
   */
  private async syncVariations(
    companyId: string,
    main: Product,
    list: ProductVariationDto[],
    transaction: Transaction,
    actor: StockActor | null,
  ) {
    const existing = await this.variationsOf([main.id], transaction);
    const byId = new Map(existing.map((v) => [v.id, v]));
    if (list.some((v) => v.id && !byId.has(v.id))) throw new BadRequestException("Unknown variation");

    const keep = new Set(list.map((v) => v.id).filter(Boolean));
    const removed = existing.filter((v) => !keep.has(v.id));
    if (removed.length) {
      const onOrders = await this.orderItemModel.findAll({
        attributes: ["productId"],
        where: { productId: removed.map((v) => v.id) },
        transaction,
      });
      if (onOrders.length) {
        const used = removed.filter((v) => onOrders.some((i) => i.productId === v.id));
        throw new ConflictException(
          `Variation ${used.map((v) => `"${variationName(v) || v.sku}"`).join(", ")} is already on orders, so it can't be removed.`,
        );
      }
      await this.productModel.destroy({ where: { id: removed.map((v) => v.id) }, transaction });
    }

    const isStock = main.fulfillmentType === ProductFulfillmentType.STOCK;
    for (const [index, v] of list.entries()) {
      const fields = {
        ...this.sharedFields(main),
        sku: v.sku.trim(),
        color: v.color?.trim() || null,
        size: v.size?.trim() || null,
        position: index + 1,
        stockOwnerCost: isStock ? (v.stockOwnerCost ?? 0) : null,
        buyPrice: isStock ? (v.buyPrice ?? 0) : null,
        sellPrice: isStock ? (v.sellPrice ?? 0) : null,
      };
      const current = v.id ? byId.get(v.id) : undefined;
      const saved = current
        ? await current.update(fields, { transaction })
        : await this.productModel.create({ companyId, parentProductId: main.id, ...fields }, { transaction });
      // A new variation's units are its initial stock; an existing one keeps its quantities.
      await this.syncVariationStocks(main, saved, isStock ? v.stocks : undefined, transaction, { initial: !current, actor });
    }
  }

  /** Copies the main product's shared fields and 3PLs onto its variations (a dropship family has no prices or stock). */
  private async syncVariationsToMain(main: Product, transaction: Transaction, actor: StockActor | null) {
    const dropship = main.fulfillmentType === ProductFulfillmentType.DROPSHIP;
    await this.productModel.update(
      {
        ...this.sharedFields(main),
        ...(dropship ? { stockOwnerCost: null, buyPrice: null, sellPrice: null } : {}),
      },
      { where: { parentProductId: main.id }, transaction },
    );
    for (const variation of await this.variationsOf([main.id], transaction)) {
      await this.syncVariationStocks(main, variation, undefined, transaction, { initial: false, actor });
    }
  }

  private sharedFields(main: Product) {
    return {
      title: main.title,
      fulfillmentType: main.fulfillmentType,
      stockOwnerId: main.stockOwnerId,
      resaleEnabled: main.resaleEnabled,
    };
  }

  /** The products list's "Resale" switch (decided 2026-12-09): STOCK main products only; variations follow. */
  async setResale(companyId: string, id: string, resaleEnabled: boolean) {
    const product = await this.get(companyId, id);
    if (product.parentProductId) throw new BadRequestException("This is a variation. Change it on its main product.");
    if (product.fulfillmentType !== ProductFulfillmentType.STOCK) {
      throw new BadRequestException("Only stock products can be offered for resale");
    }
    await this.productModel.sequelize!.transaction(async (transaction) => {
      product.resaleEnabled = resaleEnabled;
      await product.save({ transaction });
      await this.productModel.update({ resaleEnabled }, { where: { parentProductId: product.id }, transaction });
    });
    return this.withVariations(companyId, product.id);
  }

  // SKUs are unique per company (products_company_id_sku_unique); this pre-check just gives a friendly error before
  // hitting the constraint (DatabaseExceptionFilter covers the race). `excludeIds` = the product family being saved.
  private async assertSkusAvailable(companyId: string, skus: string[], excludeIds: string[] = []) {
    const seen = new Set<string>();
    for (const sku of skus) {
      if (!sku) throw new BadRequestException("Every variation needs a SKU");
      if (seen.has(sku)) throw new BadRequestException(`SKU "${sku}" is used twice. Each variation needs its own SKU.`);
      seen.add(sku);
    }
    const existing = await this.productModel.findOne({
      where: { companyId, sku: skus, ...(excludeIds.length ? { id: { [Op.notIn]: excludeIds } } : {}) },
      attributes: ["id", "title", "sku"],
    });
    if (existing) {
      throw new ConflictException(`SKU "${existing.sku}" is already used by "${existing.title}". Use a different SKU.`);
    }
  }

  /**
   * A STOCK product's Stock Owner must be a Stock Owner of this company (security audit 2026-11-13: any user id used
   * to be accepted). Dropship products have none; toProductFields reports a missing one.
   */
  private async assertStockOwner(companyId: string, dto: CreateProductDto) {
    if (dto.fulfillmentType !== ProductFulfillmentType.STOCK || !dto.stockOwnerId) return;
    if (!(await isCompanyUserWithRole(this.userModel, companyId, dto.stockOwnerId, Role.STOCK_OWNER))) {
      throw new NotFoundException("Stock Owner not found");
    }
  }

  private toProductFields(dto: CreateProductDto) {
    const isStock = dto.fulfillmentType === ProductFulfillmentType.STOCK;

    if (!isStock && dto.stocks?.length) {
      throw new BadRequestException("Dropship products don't hold stock at a 3PL");
    }
    if (isStock && (!dto.stockOwnerId || dto.stockOwnerCost === undefined || dto.buyPrice === undefined || dto.sellPrice === undefined)) {
      throw new BadRequestException("stockOwnerId, stockOwnerCost, buyPrice and sellPrice are required for STOCK fulfillment products");
    }

    return {
      // DROPSHIP products carry no Stock Owner, no prices, and no stock — the 3PL enters the buy price per order at
      // fulfillment time instead (see orders.service dropship pricing). Stock per 3PL is saved by syncStocks.
      stockOwnerId: isStock ? dto.stockOwnerId : null,
      fulfillmentType: dto.fulfillmentType,
      sku: dto.sku,
      title: dto.title,
      color: dto.color?.trim() || null,
      size: dto.size?.trim() || null,
      stockOwnerCost: isStock ? dto.stockOwnerCost : null,
      buyPrice: isStock ? dto.buyPrice : null,
      sellPrice: isStock ? dto.sellPrice : null,
      // Omitted = keep (edit) / off (create); a dropship product is never for resale.
      ...(!isStock ? { resaleEnabled: false } : dto.resaleEnabled !== undefined ? { resaleEnabled: dto.resaleEnabled } : {}),
    };
  }

  async setImages(companyId: string, id: string, layoutJson: string, uploadedUrls: string[]) {
    const product = await this.get(companyId, id);

    let layout: unknown;
    try {
      layout = JSON.parse(layoutJson);
    } catch {
      throw new BadRequestException("layout must be a JSON array");
    }
    if (!Array.isArray(layout) || !layout.every((entry) => typeof entry === "string")) {
      throw new BadRequestException("layout must be a JSON array of strings");
    }
    if (product.fulfillmentType === ProductFulfillmentType.DROPSHIP && layout.length === 0) {
      throw new BadRequestException("A dropship product needs at least one image");
    }
    if (layout.length > PRODUCT_MAX_IMAGES) {
      throw new BadRequestException(`A product can have at most ${PRODUCT_MAX_IMAGES} images`);
    }

    const existing = new Set(product.imageUrls ?? []);
    const imageUrls = layout.map((entry: string) => {
      const match = /^new:(\d+)$/.exec(entry);
      if (match) {
        const url = uploadedUrls[Number(match[1])];
        if (!url) throw new BadRequestException(`layout references missing upload ${entry}`);
        return url;
      }
      // Only URLs already on this product may be kept — never let a client point at arbitrary URLs.
      if (!existing.has(entry)) throw new BadRequestException("layout references an unknown image");
      return entry;
    });
    if (new Set(imageUrls).size !== imageUrls.length) {
      throw new BadRequestException("layout contains duplicate images");
    }

    product.imageUrls = imageUrls;
    product.imageUrl = imageUrls[0] ?? null;
    await product.save();
    return product;
  }
}
