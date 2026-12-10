import { Column, Entity, Index, PrimaryColumn } from "typeorm";

let lastDatabaseTimestamp = 0;

export function nowUtcDatabaseString(date = new Date()): string {
  const timestamp = Math.max(date.getTime(), lastDatabaseTimestamp + 1);
  lastDatabaseTimestamp = timestamp;
  return new Date(timestamp).toISOString().replace("T", " ").replace("Z", "");
}

export function parseDatabaseDate(value: string | Date | undefined): Date {
  if (value instanceof Date) return value;
  if (!value) return new Date(0);
  const raw = value.trim();
  if (!raw) return new Date(0);
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) return new Date(raw);
  return new Date(`${raw.replace(" ", "T")}Z`);
}

export function databaseDateIso(value: string | Date | undefined): string {
  return parseDatabaseDate(value).toISOString();
}

@Entity({ name: "dpmptsp_applications" })
export class ApplicationEntity {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id!: string;

  @Index("ix_dpmptsp_applications_ticket_number", { unique: true })
  @Column({ name: "ticket_number", type: "varchar", length: 40 })
  ticketNumber!: string;

  @Index("ix_dpmptsp_applications_service_code")
  @Column({ name: "service_code", type: "varchar", length: 80 })
  serviceCode!: string;

  @Index("ix_dpmptsp_applications_nik")
  @Column({ type: "varchar", length: 16, nullable: true })
  nik!: string | null;

  @Index("ix_dpmptsp_applications_status")
  @Column({ type: "varchar", length: 32, default: "submitted" })
  status!: string;

  @Column({ name: "request_hash", type: "varchar", length: 64 })
  requestHash!: string;

  @Index("ix_dpmptsp_applications_idempotency_key", { unique: true })
  @Column({ name: "idempotency_key", type: "varchar", length: 100 })
  idempotencyKey!: string;

  @Column({ name: "payload_json", type: "text" })
  payloadJson!: string;

  @Column({ name: "documents_json", type: "text" })
  documentsJson!: string;

  @Column({ name: "created_at", type: "varchar" })
  createdAt!: string;

  @Column({ name: "updated_at", type: "varchar" })
  updatedAt!: string;
}
