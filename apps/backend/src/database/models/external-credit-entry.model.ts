import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from "sequelize-typescript";
import { ExternalCreditEntryType } from "@ebay-order-management/shared";
import { toDecimal } from "../decimal.util";
import { Company } from "./company.model";
import { User } from "./user.model";
import { Order } from "./order.model";
import { ExternalCreditRequest } from "./external-credit-request.model";

/** One movement of an External buyer's balance (decided 2026-12-09); append-only. */
@Table({ tableName: "external_credit_ledger", underscored: true, timestamps: true })
export class ExternalCreditEntry extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  declare id: string;

  @ForeignKey(() => Company)
  @Column({ type: DataType.UUID, allowNull: false, field: "company_id" })
  declare companyId: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: false, field: "user_id" })
  declare userId: string;

  @Column({ type: DataType.ENUM(...Object.values(ExternalCreditEntryType)), allowNull: false })
  declare type: ExternalCreditEntryType;

  /** Signed: + added to the balance, − taken from it. */
  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    get(this: ExternalCreditEntry) {
      return toDecimal(this.getDataValue("amount" as keyof ExternalCreditEntry));
    },
  })
  declare amount: number;

  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    field: "balance_after",
    get(this: ExternalCreditEntry) {
      return toDecimal(this.getDataValue("balanceAfter" as keyof ExternalCreditEntry));
    },
  })
  declare balanceAfter: number;

  @Column({ type: DataType.STRING(3), allowNull: false })
  declare currency: string;

  @ForeignKey(() => ExternalCreditRequest)
  @Column({ type: DataType.UUID, allowNull: true, field: "request_id" })
  declare requestId: string | null;

  @ForeignKey(() => Order)
  @Column({ type: DataType.UUID, allowNull: true, field: "order_id" })
  declare orderId: string | null;

  @BelongsTo(() => Order, "orderId")
  declare order: Order | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: string | null;

  @BelongsTo(() => User, "createdByUserId")
  declare createdBy: User | null;

  declare createdAt: Date;
}
