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
  MinLength,
  ValidateNested,
} from "class-validator";

export class DocumentInputDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  field_key!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(127)
  mime_type!: string;

  @IsInt()
  @Min(1)
  @Max(10_485_760)
  size_bytes!: number;

  @IsOptional()
  @IsString()
  @MaxLength(14_000_000)
  data?: string | undefined;

  @IsOptional()
  @IsString()
  @Length(64, 64)
  @Matches(/^[0-9a-fA-F]{64}$/)
  sha256?: string | undefined;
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
  @MinLength(1)
  @MaxLength(40)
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

export class AdminApplicationsQueryDto {
  @IsOptional()
  @IsString()
  status?: string | undefined;

  @IsOptional()
  @IsString()
  service_code?: string | undefined;

  @IsOptional()
  @IsString()
  search?: string | undefined;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page_size = 25;
}
