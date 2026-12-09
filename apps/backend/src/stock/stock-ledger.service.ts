import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { StockMovementType } from "@ebay-order-management/shared";
import type { Transaction } from "sequelize";
import type { JwtPayload } from "../auth/jwt.strategy";
import { BackofficeUser } from "../database/models/backoffice-user.model";
import { Product } from "../database/models/product.model";
import { ProductStock } from "../database/models/product-stock.model";
import { StockMovement } from "../database/models/stock-movement.model";
import { User } from "../database/models/user.model";

/** Who made a movement: kept as id + name at the time (portal or backoffice account). */
export interface StockActor {
  id: string;
  name: string;
}

export interface MovementEntry {
  type: StockMovementType;
  orderId?: string | null;
  orderRef?: string | null;
  note?: string | null;
  actor?: StockActor | null;
}

/**
 * The only way a STOCK product's units at a 3PL change (decided 2026-12-09): every change updates `product_stocks`,
 * the product's total and appends a `stock_movements` row with the quantity after it, in the caller's transaction.
 */
@Injectable()
export class StockLedgerService {
  constructor(
    @InjectModel(StockMovement) private readonly movementModel: typeof StockMovement,
    @InjectModel(ProductStock) private readonly stockModel: typeof ProductStock,
    @InjectModel(User) private readonly userModel: typeof User,
    @InjectModel(BackofficeUser) private readonly backofficeUserModel: typeof BackofficeUser,
  ) {}

  async actorOf(requester: JwtPayload | null | undefined): Promise<StockActor | null> {
    if (!requester) return null;
    const account =
      requester.realm === "backoffice"
        ? await this.backofficeUserModel.findByPk(requester.sub, { attributes: ["name", "email"] })
        : await this.userModel.findByPk(requester.sub, { attributes: ["name", "email"] });
    return { id: requester.sub, name: account?.name || account?.email || requester.email };
  }

  /**
   * Moves the units at the product's row for that 3PL by `delta` (may go below zero) and records it. Returns the
   * quantity after, or null when the 3PL doesn't hold the product (nothing moves, nothing is recorded).
   */
  async move(product: Product, threePlId: string, delta: number, transaction: Transaction | undefined, entry: MovementEntry) {
    if (delta === 0) return null;
    const row = await this.stockModel.findOne({
      where: { productId: product.id, threePlId },
      transaction,
      ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
    });
    if (!row) return null;
    row.quantity += delta;
    await row.save({ transaction });
    await product.increment("stockQuantity", { by: delta, transaction });
    await this.record(product, threePlId, delta, row.quantity, transaction, entry);
    return row.quantity;
  }

  /** Appends one movement (for changes already applied to product_stocks by the caller). */
  async record(
    product: Pick<Product, "id" | "companyId">,
    threePlId: string | null,
    delta: number,
    quantityAfter: number,
    transaction: Transaction | undefined,
    entry: MovementEntry,
  ) {
    await this.movementModel.create(
      {
        companyId: product.companyId,
        productId: product.id,
        threePlId,
        type: entry.type,
        delta,
        quantityAfter,
        orderId: entry.orderId ?? null,
        orderRef: entry.orderRef ?? null,
        note: entry.note?.trim() || null,
        createdById: entry.actor?.id ?? null,
        createdByName: entry.actor?.name ?? null,
      },
      { transaction },
    );
  }
}
