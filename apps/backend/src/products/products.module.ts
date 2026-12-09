import { OwnerPricingModule } from "../owner-pricing/owner-pricing.module";
import { Module } from "@nestjs/common";
import { ExchangeRatesModule } from "../exchange-rates/exchange-rates.module";
import { ThreePlProfile } from "../database/models/three-pl-profile.model";
import { SequelizeModule } from "@nestjs/sequelize";
import { Product } from "../database/models/product.model";
import { OrderItem } from "../database/models/order-item.model";
import { ProductStock } from "../database/models/product-stock.model";
import { User } from "../database/models/user.model";
import { StaffProfile } from "../database/models/staff-profile.model";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { ProductsController } from "./products.controller";
import { ProductsService } from "./products.service";
import { StockModule } from "../stock/stock.module";

@Module({
  imports: [
    OwnerPricingModule,
    StockModule,
    ExchangeRatesModule,
    SequelizeModule.forFeature([Product, ProductStock, OrderItem, User, StaffProfile, BackofficeStaffProfile, ThreePlProfile]),
  ],
  controllers: [ProductsController],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
