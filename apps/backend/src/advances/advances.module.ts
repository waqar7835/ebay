import { Module } from "@nestjs/common";
import { SequelizeModule } from "@nestjs/sequelize";
import { AccountHolderAdvance } from "../database/models/account-holder-advance.model";
import { AccountHolderAdvanceUsage } from "../database/models/account-holder-advance-usage.model";
import { AccountHolderAdvanceEntry } from "../database/models/account-holder-advance-entry.model";
import { Company } from "../database/models/company.model";
import { Order } from "../database/models/order.model";
import { User } from "../database/models/user.model";
import { ExchangeRatesModule } from "../exchange-rates/exchange-rates.module";
import { AdvancesController } from "./advances.controller";
import { AdvancesService } from "./advances.service";

@Module({
  imports: [
    SequelizeModule.forFeature([AccountHolderAdvance, AccountHolderAdvanceUsage, AccountHolderAdvanceEntry, User, Company, Order]),
    ExchangeRatesModule,
  ],
  controllers: [AdvancesController],
  providers: [AdvancesService],
  exports: [AdvancesService],
})
export class AdvancesModule {}
