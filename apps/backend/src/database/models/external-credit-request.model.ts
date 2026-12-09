import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from "sequelize-typescript";
import { ExternalCreditMethod, ExternalCreditRequestStatus } from "@ebay-order-management/shared";
import { toDecimal } from "../decimal.util";
import { Company } from "./company.model";
import { User } from "./user.model";

/** A top-up an External buyer asked for (decided 2026-12-09): approved or rejected by the Admin / a partner. */
@Table({ tableName: "external_credit_requests", underscored: true, timestamps: true })
export class ExternalCreditRequest extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  declare id: string;

  @ForeignKey(() => Company)
  @Column({ type: DataType.UUID, allowNull: false, field: "company_id" })
  declare companyId: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: false, field: "user_id" })
  declare userId: string;

  @BelongsTo(() => User, "userId")
  declare user: User;

  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    get(this: ExternalCreditRequest) {
      return toDecimal(this.getDataValue("amount" as keyof ExternalCreditRequest));
    },
  })
  declare amount: number;

  @Column({ type: DataType.STRING(3), allowNull: false })
  declare currency: string;

  @Column({ type: DataType.ENUM(...Object.values(ExternalCreditMethod)), allowNull: false })
  declare method: ExternalCreditMethod;

  /** Private upload ref (never public). */
  @Column({ type: DataType.STRING(512), allowNull: true, field: "receipt_url" })
  declare receiptUrl: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @Column({
    type: DataType.ENUM(...Object.values(ExternalCreditRequestStatus)),
    allowNull: false,
    defaultValue: ExternalCreditRequestStatus.SUBMITTED,
  })
  declare status: ExternalCreditRequestStatus;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: true, field: "reviewed_by_user_id" })
  declare reviewedByUserId: string | null;

  @BelongsTo(() => User, "reviewedByUserId")
  declare reviewedBy: User | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "reviewed_at" })
  declare reviewedAt: Date | null;

  @Column({ type: DataType.TEXT, allowNull: true, field: "review_note" })
  declare reviewNote: string | null;

  declare createdAt: Date;
}
