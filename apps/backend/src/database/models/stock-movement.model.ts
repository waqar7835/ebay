import { StockMovementType } from "@ebay-order-management/shared";
import { Column, CreatedAt, DataType, Model, Table } from "sequelize-typescript";

/**
 * One change to a STOCK product's units at one 3PL (decided 2026-12-09): manual add / remove, initial stock, orders,
 * a 3PL taken off the product, or the OPENING figure when history started. Append-only; `quantityAfter` is that 3PL's
 * quantity right after it, so the history always adds up to `product_stocks.quantity`.
 */
@Table({ tableName: "stock_movements", underscored: true, updatedAt: false })
export class StockMovement extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  declare id: string;

  @Column({ type: DataType.UUID, allowNull: false, field: "company_id" })
  declare companyId: string;

  @Column({ type: DataType.UUID, allowNull: false, field: "product_id" })
  declare productId: string;

  @Column({ type: DataType.UUID, allowNull: true, field: "three_pl_id" })
  declare threePlId: string | null;

  @Column({ type: DataType.ENUM(...Object.values(StockMovementType)), allowNull: false })
  declare type: StockMovementType;

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare delta: number;

  @Column({ type: DataType.INTEGER, allowNull: false, field: "quantity_after" })
  declare quantityAfter: number;

  @Column({ type: DataType.UUID, allowNull: true, field: "order_id" })
  declare orderId: string | null;

  @Column({ type: DataType.STRING, allowNull: true, field: "order_ref" })
  declare orderRef: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_id" })
  declare createdById: string | null;

  @Column({ type: DataType.STRING, allowNull: true, field: "created_by_name" })
  declare createdByName: string | null;

  @CreatedAt
  @Column({ field: "created_at" })
  declare createdAt: Date;
}
