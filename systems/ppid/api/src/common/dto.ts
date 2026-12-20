import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { JENIS_KEBERATAN } from "../objections/objection.entity";

export const ACQUISITION_METHODS = ["melihat_membaca", "mendengarkan", "salinan"] as const;
export const COPY_METHODS = ["ambil_langsung", "email", "pos", "kurir"] as const;

export class InformationRequestDraftDto {
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  nama_lengkap!: string;

  @IsString()
  @Matches(/^\d{16}$/)
  nik!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  alamat!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  pekerjaan!: string;

  @IsString()
  @Matches(/^\d{8,15}$/)
  no_telpon!: string;

  @IsString()
  @MaxLength(255)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  rincian_informasi!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  tujuan_penggunaan!: string;

  @IsIn(ACQUISITION_METHODS)
  cara_memperoleh!: "melihat_membaca" | "mendengarkan" | "salinan";

  @IsIn(COPY_METHODS)
  cara_mendapatkan_salinan!: "ambil_langsung" | "email" | "pos" | "kurir";
}

export class ObjectionDraftDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  nomor_permohonan!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(255)
  nama_lengkap!: string;

  @IsString()
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @IsString()
  @MinLength(5)
  @MaxLength(5000)
  alamat!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(30)
  @Matches(/^\+?[0-9][0-9\s().-]{7,24}$/)
  no_telpon!: string;

  @IsIn(JENIS_KEBERATAN)
  jenis_keberatan!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(20_000)
  alasan_keberatan!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(20_000)
  kasus_posisi!: string;
}

export class PublicObjectionSubmissionDto extends ObjectionDraftDto {
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value.trim().toLowerCase() === "true";
    return value;
  })
  @IsBoolean()
  pernyataan_disetujui!: boolean;
}

export class StatusLookupDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  ticket_number!: string;

  @IsString()
  @Matches(/^\d{16}$/)
  nik!: string;
}

export class RejectRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  rejection_reason!: string;
}

export class RespondObjectionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  admin_response!: string;
}

export class AdminRequestListQueryDto {
  @IsOptional()
  @IsString()
  status_filter?: string | undefined;

  @IsOptional()
  @IsString()
  status?: string | undefined;

  @IsOptional()
  @IsIn(["newest", "oldest"])
  sort: "newest" | "oldest" = "newest";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page_size: number = 10;

  @IsOptional()
  @IsString()
  search?: string | undefined;
}

export class AdminObjectionListQueryDto {
  @IsOptional()
  @IsString()
  status: string = "pending";

  @IsOptional()
  @IsIn(["newest", "oldest"])
  sort: "newest" | "oldest" = "newest";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page_size: number = 10;

  @IsOptional()
  @IsString()
  search?: string | undefined;
}

export class PublicArchiveQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  page_size: number = 10;

  @IsOptional()
  @IsString()
  search?: string | undefined;

  @IsOptional()
  @IsString()
  decision: string = "all";

  @IsOptional()
  @IsString()
  year?: string | undefined;
}

export class DashboardActivityQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days: number = 30;
}

export class DashboardPerformanceQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([7, 30, 90])
  days: number = 30;
}

export class RecentQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit: number = 5;
}

export class LoginDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password!: string;
}
