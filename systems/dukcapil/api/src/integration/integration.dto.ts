import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

export class DocumentInputDto {
  @IsString()
  @Length(1, 80)
  field_key!: string;

  @IsString()
  @Length(1, 255)
  filename!: string;

  @IsString()
  @Length(1, 127)
  mime_type!: string;

  @IsInt()
  @Min(1)
  @Max(10_485_760)
  size_bytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(14_000_000)
  data?: string | null | undefined;

  @IsOptional()
  @IsString()
  @Length(64, 64)
  @Matches(/^[0-9a-fA-F]{64}$/)
  sha256?: string | null | undefined;
}

export class DraftRequestDto {
  @IsObject()
  payload: Record<string, unknown> = {};

  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => DocumentInputDto)
  documents: DocumentInputDto[] = [];
}

export class StatusRequestDto {
  @IsOptional()
  @IsString()
  @Length(1, 40)
  ticket_number?: string | undefined;

  @IsOptional()
  @IsString()
  @Matches(/^\d{16}$/)
  nik?: string | undefined;

  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number | undefined;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  page_size?: number | undefined;
}

export class AdminDecisionDto {
  @IsString()
  @Matches(/^(under_review|approved|rejected)$/)
  status!: "under_review" | "approved" | "rejected";

  @IsString()
  @Length(3, 1000)
  reason!: string;
}
