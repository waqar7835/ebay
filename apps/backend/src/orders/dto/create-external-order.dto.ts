import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsInt, IsPositive, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from "class-validator";

export class ExternalOrderItemDto {
  @IsUUID()
  productId!: string;

  @IsInt()
  @IsPositive()
  quantity!: number;
}

/** POST /orders/external — an External buyer's order, paid from its credit (decided 2026-12-09). */
export class CreateExternalOrderDto {
  /** The 3PL to ship from: must hold every product, with enough units. */
  @IsUUID()
  threePlId!: string;

  /** The buyer's own order ID (required; unique per company like every order). */
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  ebayOrderRef!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  buyerDetails!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ExternalOrderItemDto)
  items!: ExternalOrderItemDto[];
}
