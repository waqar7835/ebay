import { Module } from "@nestjs/common";
import { SequelizeModule } from "@nestjs/sequelize";
import { ExternalBuyerProfile } from "../database/models/external-buyer-profile.model";
import { ExternalCreditRequest } from "../database/models/external-credit-request.model";
import { ExternalCreditEntry } from "../database/models/external-credit-entry.model";
import { Order } from "../database/models/order.model";
import { User } from "../database/models/user.model";
import { MailerModule } from "../mailer/mailer.module";
import { ExternalCreditsController } from "./external-credits.controller";
import { ExternalCreditsService } from "./external-credits.service";

@Module({
  imports: [SequelizeModule.forFeature([ExternalBuyerProfile, ExternalCreditRequest, ExternalCreditEntry, Order, User]), MailerModule],
  controllers: [ExternalCreditsController],
  providers: [ExternalCreditsService],
  exports: [ExternalCreditsService],
})
export class ExternalCreditsModule {}
