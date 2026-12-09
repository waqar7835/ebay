import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from "sequelize-typescript";
import { toDecimal } from "../decimal.util";
import { User } from "./user.model";

/**
 * An External buyer's account (decided 2026-12-09). `balance` is its credit in its own currency; it only changes in a
 * transaction that locks this row and writes an `external_credit_ledger` entry with the balance after it.
 */
@Table({ tableName: "external_buyer_profiles", underscored: true, timestamps: true })
export class ExternalBuyerProfile extends Model {
  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, primaryKey: true, field: "user_id" })
  declare userId: string;

  @BelongsTo(() => User)
  declare user: User;

  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0,
    get(this: ExternalBuyerProfile) {
      return toDecimal(this.getDataValue("balance" as keyof ExternalBuyerProfile));
    },
  })
  declare balance: number;
}
