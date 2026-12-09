import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from "sequelize-typescript";
import { AccountHolderAdvanceEntryType } from "@ebay-order-management/shared";
import { toDecimal } from "../decimal.util";
import { Company } from "./company.model";
import { User } from "./user.model";
import { AccountHolderAdvance } from "./account-holder-advance.model";
import { Invoice } from "./invoice.model";

/**
 * One movement of an Account Holder's advance balance (ledger, decided 2026-12-09); append-only. Written by
 * AdvancesService in the same transaction as the change, with the holder's user row locked.
 */
@Table({ tableName: "account_holder_advance_ledger", underscored: true, timestamps: true })
export class AccountHolderAdvanceEntry extends Model {
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4, primaryKey: true })
  declare id: string;

  @ForeignKey(() => Company)
  @Column({ type: DataType.UUID, allowNull: false, field: "company_id" })
  declare companyId: string;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: false, field: "account_holder_id" })
  declare accountHolderId: string;

  @Column({ type: DataType.ENUM(...Object.values(AccountHolderAdvanceEntryType)), allowNull: false })
  declare type: AccountHolderAdvanceEntryType;

  /** Signed: + added to the balance, − taken from it. */
  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    get(this: AccountHolderAdvanceEntry) {
      return toDecimal(this.getDataValue("amount" as keyof AccountHolderAdvanceEntry));
    },
  })
  declare amount: number;

  @Column({
    type: DataType.DECIMAL(12, 2),
    allowNull: false,
    field: "balance_after",
    get(this: AccountHolderAdvanceEntry) {
      return toDecimal(this.getDataValue("balanceAfter" as keyof AccountHolderAdvanceEntry));
    },
  })
  declare balanceAfter: number;

  @Column({ type: DataType.STRING(3), allowNull: false })
  declare currency: string;

  @ForeignKey(() => AccountHolderAdvance)
  @Column({ type: DataType.UUID, allowNull: true, field: "advance_id" })
  declare advanceId: string | null;

  @ForeignKey(() => Invoice)
  @Column({ type: DataType.UUID, allowNull: true, field: "invoice_id" })
  declare invoiceId: string | null;

  /** Snapshot: the invoice may be deleted later. */
  @Column({ type: DataType.STRING, allowNull: true, field: "invoice_number" })
  declare invoiceNumber: string | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @ForeignKey(() => User)
  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: string | null;

  /** Snapshot of the name (or email) of who made the change. */
  @Column({ type: DataType.STRING, allowNull: true, field: "created_by_name" })
  declare createdByName: string | null;

  declare createdAt: Date;
}
