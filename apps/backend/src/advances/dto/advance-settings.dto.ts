import { IsNumber, Max, Min } from "class-validator";

/** The company's "Low balance" limit for Account Holder advances (read in each holder's own currency). */
export class AdvanceSettingsDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999)
  lowBalanceThreshold!: number;
}
