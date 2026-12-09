import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from "class-validator";

/** The orders whose labels a STOCK 3PL prints at once (decided 2026-12-09). */
export class PrintLabelsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID("all", { each: true })
  orderIds!: string[];
}
