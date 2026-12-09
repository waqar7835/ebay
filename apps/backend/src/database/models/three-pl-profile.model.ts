import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from "sequelize-typescript";
import { ProductFulfillmentType } from "@ebay-order-management/shared";
import { toDecimal } from "../decimal.util";
import { User } from "./user.model";

@Table({ tableName: "three_pl_profiles", underscored: true, timestamps: true })
export class ThreePlProfile extends Model {
  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, primaryKey: true, field: "user_id" })
  declare userId: string;

  @BelongsTo(() => User)
  declare user: User;

  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0,
    field: "payout_per_order",
    get(this: ThreePlProfile) {
      return toDecimal(this.getDataValue("payoutPerOrder" as keyof ThreePlProfile));
    },
  })
  declare payoutPerOrder: number;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 1, field: "billing_cycle_start_day" })
  declare billingCycleStartDay: number;

  @Column({
    type: DataType.ENUM(...Object.values(ProductFulfillmentType)),
    allowNull: false,
    defaultValue: ProductFulfillmentType.STOCK,
    field: "fulfillment_type",
  })
  declare fulfillmentType: ProductFulfillmentType;

  /**
   * DROPSHIP 3PLs (decided 2026-10-27): the % taken off the buy price they enter — they're paid the rest. Locked on each
   * order when its 3PL is set (`orders.three_pl_discount_percent`).
   */
  @Column({
    type: DataType.DECIMAL(5, 2),
    allowNull: false,
    defaultValue: 10,
    field: "dropship_discount_percent",
    get(this: ThreePlProfile) {
      return toDecimal(this.getDataValue("dropshipDiscountPercent" as keyof ThreePlProfile));
    },
  })
  declare dropshipDiscountPercent: number;

  /**
   * Auto-delivery (decided 2026-10-08): when on, an order this 3PL marks shipped after `autoDeliveryEnabledAt` moves to
   * DELIVERED once `deliveryDays` have passed (a STOCK order also needs its tracking number first). Off by default.
   */
  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false, field: "auto_delivery_enabled" })
  declare autoDeliveryEnabled: boolean;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "delivery_days" })
  declare deliveryDays: number | null;

  /** When auto-delivery was last switched on — orders shipped before then are never auto-delivered. */
  @Column({ type: DataType.DATE, allowNull: true, field: "auto_delivery_enabled_at" })
  declare autoDeliveryEnabledAt: Date | null;

  /** STOCK 3PLs (decided 2026-12-09): what an External buyer pays per order this 3PL ships, in the 3PL's currency. */
  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 1,
    field: "resale_charge",
    get(this: ThreePlProfile) {
      return toDecimal(this.getDataValue("resaleCharge" as keyof ThreePlProfile));
    },
  })
  declare resaleCharge: number;
}
