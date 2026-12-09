import { Module } from "@nestjs/common";
import { SequelizeModule } from "@nestjs/sequelize";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { BackofficeUser } from "../database/models/backoffice-user.model";
import { Product } from "../database/models/product.model";
import { ProductStock } from "../database/models/product-stock.model";
import { StockMovement } from "../database/models/stock-movement.model";
import { User } from "../database/models/user.model";
import { StockController } from "./stock.controller";
import { StockLedgerService } from "./stock-ledger.service";
import { StockService } from "./stock.service";

/** Stock history (every change to a 3PL's units is a recorded movement) and sales trends (decided 2026-12-09). */
@Module({
  imports: [SequelizeModule.forFeature([StockMovement, ProductStock, Product, User, BackofficeUser, BackofficeStaffProfile])],
  controllers: [StockController],
  providers: [StockLedgerService, StockService],
  exports: [StockLedgerService],
})
export class StockModule {}
