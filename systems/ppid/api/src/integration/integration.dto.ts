import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export class IntegrationLookupDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  ticket_number?: string | undefined;

  @IsOptional()
  @IsString()
  @Matches(/^\d{16}$/)
  nik?: string | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  page_size?: number | undefined;
}

export class IntegrationReconcileDto {
  @IsString()
  @IsNotEmpty()
  idempotency_key!: string;
}

export class IntegrationPublicInformationSearchDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  search?: string | null | undefined;

  @IsOptional()
  @IsIn(["all", "approved", "rejected"])
  decision: "all" | "approved" | "rejected" = "all";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page_size: number = 10;

  @IsOptional()
  @IsString()
  @MaxLength(4)
  year?: string | null | undefined;
}
