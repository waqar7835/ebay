import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from "class-validator";

export class CreateStockMovementDto {
  @IsUUID()
  productId!: string;

  @IsUUID()
  threePlId!: string;

  @IsIn(["ADD", "REMOVE"])
  direction!: "ADD" | "REMOVE";

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
