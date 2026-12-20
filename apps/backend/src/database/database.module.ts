import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { SequelizeModule } from "@nestjs/sequelize";
import { ConnectionError } from "sequelize";
import { connectFinished, connectStarted, recordQuery } from "../common/request-timing";
import { Company } from "./models/company.model";
import { User } from "./models/user.model";
import { UserRoleAssignment } from "./models/user-role.model";
import { StaffProfile } from "./models/staff-profile.model";
import { BackofficeUser } from "./models/backoffice-user.model";
import { BackofficeStaffProfile } from "./models/backoffice-staff-profile.model";
import { AccountHolderProfile } from "./models/account-holder-profile.model";
import { StockOwnerProfile } from "./models/stock-owner-profile.model";
import { ThreePlProfile } from "./models/three-pl-profile.model";
import { VerificationToken } from "./models/verification-token.model";
import { Product } from "./models/product.model";
import { Order } from "./models/order.model";
import { OrderItem } from "./models/order-item.model";
import { ProductStock } from "./models/product-stock.model";
import { Invoice } from "./models/invoice.model";
import { InvoiceLineItem } from "./models/invoice-line-item.model";
import { SubscriptionPlan } from "./models/subscription-plan.model";
import { SubscriptionBillingPeriod } from "./models/subscription-billing-period.model";
import { SubscriptionPayment } from "./models/subscription-payment.model";
import { ExchangeRate } from "./models/exchange-rate.model";
import { InvoiceTemplate } from "./models/invoice-template.model";
import { PlatformSetting } from "./models/platform-setting.model";
import { ExpenseCategory } from "./models/expense-category.model";
import { Expense } from "./models/expense.model";
import { ProfitStatement } from "./models/profit-statement.model";
import { AccountHolderOwnedProduct } from "./models/account-holder-owned-product.model";
import { AccountHolderAdvance } from "./models/account-holder-advance.model";
import { AccountHolderAdvanceUsage } from "./models/account-holder-advance-usage.model";
import { AccountHolderAdvanceEntry } from "./models/account-holder-advance-entry.model";
import { ExternalBuyerProfile } from "./models/external-buyer-profile.model";
import { StockMovement } from "./models/stock-movement.model";
import { ExternalCreditRequest } from "./models/external-credit-request.model";
import { ExternalCreditEntry } from "./models/external-credit-entry.model";

export const ALL_MODELS = [
  Company,
  User,
  UserRoleAssignment,
  StaffProfile,
  BackofficeUser,
  BackofficeStaffProfile,
  AccountHolderProfile,
  StockOwnerProfile,
  ThreePlProfile,
  VerificationToken,
  Product,
  Order,
  OrderItem,
  ProductStock,
  Invoice,
  InvoiceLineItem,
  InvoiceTemplate,
  SubscriptionPlan,
  SubscriptionBillingPeriod,
  SubscriptionPayment,
  ExchangeRate,
  PlatformSetting,
  ExpenseCategory,
  Expense,
  ProfitStatement,
  AccountHolderOwnedProduct,
  AccountHolderAdvance,
  AccountHolderAdvanceUsage,
  AccountHolderAdvanceEntry,
  ExternalBuyerProfile,
  StockMovement,
  ExternalCreditRequest,
  ExternalCreditEntry,
];

@Module({
  imports: [
    SequelizeModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        dialect: "postgres",
        uri: config.get<string>("DATABASE_URL"),
        dialectOptions: {
          ...(config.get<string>("DB_SSL") === "true" ? { ssl: { require: true, rejectUnauthorized: false } } : {}),
          // Neon wakes a scaled-to-zero compute on the first connection, which can take a few seconds: wait for it.
          connectionTimeoutMillis: 15_000,
          keepAlive: true,
        },
        // Sequelize's default pool closes a connection after 10 s idle, so a request after any short pause paid a new
        // TCP + TLS + auth handshake with Neon. Idle connections are now kept 4 minutes — under Neon's 5-minute scale
        // to zero, which closes idle connections itself (an idle connection doesn't keep the compute awake), so the
        // pool never hands out one Neon has already dropped. min stays 0 for the same reason.
        pool: {
          max: Number(config.get<string>("DB_POOL_MAX") ?? 10) || 10,
          min: 0,
          idle: 240_000,
          evict: 30_000,
          acquire: 30_000,
        },
        // A failure while opening a connection (Neon waking up, a dropped handshake) is retried. Only connection-setup
        // errors: these happen before the query is sent, so a retry can't run a write twice. Errors in a running
        // query (DatabaseError) are never retried.
        retry: {
          max: 3,
          match: [ConnectionError, /is not queryable/],
          backoffBase: 300,
          backoffExponent: 2,
        },
        models: ALL_MODELS,
        autoLoadModels: true,
        synchronize: false,
        // Time every query for the per-request Server-Timing header and the slow-query log (common/request-timing.ts).
        // This also replaces Sequelize's default of console.log-ing every SQL statement.
        benchmark: true,
        logging: recordQuery,
        hooks: { beforeConnect: connectStarted, afterConnect: connectFinished },
      }),
    }),
    SequelizeModule.forFeature(ALL_MODELS),
  ],
  exports: [SequelizeModule],
})
export class DatabaseModule {}
