import { Type } from "class-transformer";
import { IsBoolean, IsEnum, IsNumber, IsOptional, IsString, MaxLength, Min, NotEquals } from "class-validator";
import { ExternalCreditMethod } from "@ebay-order-management/shared";

/** Multipart form: numbers arrive as strings. */
export class CreateCreditRequestDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsEnum(ExternalCreditMethod)
  method!: ExternalCreditMethod;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ReviewCreditRequestDto {
  @IsBoolean()
  approve!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reviewNote?: string;
}

export class CreditAdjustmentDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @NotEquals(0)
  amount!: number;

  @IsString()
  @MaxLength(1000)
  note!: string;
}
