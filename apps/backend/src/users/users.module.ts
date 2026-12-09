import { ExternalBuyerProfile } from "../database/models/external-buyer-profile.model";
import { ExternalCreditEntry } from "../database/models/external-credit-entry.model";
import { ExternalCreditRequest } from "../database/models/external-credit-request.model";
import { OwnerPricingModule } from "../owner-pricing/owner-pricing.module";
import { Module } from "@nestjs/common";
import { SequelizeModule } from "@nestjs/sequelize";
import { User } from "../database/models/user.model";
import { Company } from "../database/models/company.model";
import { UserRoleAssignment } from "../database/models/user-role.model";
import { StaffProfile } from "../database/models/staff-profile.model";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { AccountHolderProfile } from "../database/models/account-holder-profile.model";
import { StockOwnerProfile } from "../database/models/stock-owner-profile.model";
import { ThreePlProfile } from "../database/models/three-pl-profile.model";
import { Order } from "../database/models/order.model";
import { OrderItem } from "../database/models/order-item.model";
import { Product } from "../database/models/product.model";
import { Invoice } from "../database/models/invoice.model";
import { Expense } from "../database/models/expense.model";
import { ProfitStatement } from "../database/models/profit-statement.model";
import { AccountHolderAdvance } from "../database/models/account-holder-advance.model";
import { TokensModule } from "../tokens/tokens.module";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module";
import { OrdersModule } from "../orders/orders.module";
import { AuthModule } from "../auth/auth.module";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

@Module({
  imports: [
    OwnerPricingModule,
    SequelizeModule.forFeature([
      User,
      UserRoleAssignment,
      StaffProfile,
      BackofficeStaffProfile,
      AccountHolderProfile,
      StockOwnerProfile,
      ThreePlProfile,
      Company,
      Order,
      OrderItem,
      Product,
      Invoice,
      Expense,
      ProfitStatement,
      AccountHolderAdvance,
      ExternalBuyerProfile,
      ExternalCreditEntry,
      ExternalCreditRequest,
    ]),
    TokensModule,
    SubscriptionsModule,
    OrdersModule,
    AuthModule,
  ],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
