import { randomUUID } from "node:crypto";
import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from "typeorm";

function nowUtc(): Date {
  return new Date();
}

@Entity({ name: "dukcapil_applications" })
@Index("ix_dukcapil_applications_ticket_number", ["ticketNumber"], {
  unique: true,
})
@Index("ix_dukcapil_applications_service_code", ["serviceCode"])
@Index("ix_dukcapil_applications_nik", ["nik"])
@Index("ix_dukcapil_applications_status", ["status"])
@Index("ix_dukcapil_applications_idempotency_key", ["idempotencyKey"], {
  unique: true,
})
export class Application {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string = randomUUID();

  @Column({ name: "ticket_number", type: "varchar", length: 40 })
  ticketNumber!: string;

  @Column({ name: "service_code", type: "varchar", length: 80 })
  serviceCode!: string;

  @Column({ type: "varchar", length: 16, nullable: true })
  nik!: string | null;

  @Column({ type: "varchar", length: 32, default: "submitted" })
  status: string = "submitted";

  @Column({ name: "request_hash", type: "varchar", length: 64 })
  requestHash!: string;

  @Column({ name: "idempotency_key", type: "varchar", length: 100 })
  idempotencyKey!: string;

  @Column({ name: "payload_json", type: "text" })
  payloadJson!: string;

  @Column({ name: "documents_json", type: "text" })
  documentsJson: string = "[]";

  @CreateDateColumn({ name: "created_at", type: "datetime" })
  createdAt: Date = nowUtc();

  @UpdateDateColumn({ name: "updated_at", type: "datetime" })
  updatedAt: Date = nowUtc();
}

@Entity({ name: "dukcapil_application_events" })
@Index("ix_dukcapil_application_events_application_id", ["applicationId"])
@Index("ix_dukcapil_application_events_actor_admin_id", ["actorAdminId"])
export class ApplicationEvent {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string = randomUUID();

  @Column({ name: "application_id", type: "varchar", length: 36 })
  applicationId!: string;

  @Column({ type: "varchar", length: 32 })
  status!: string;

  @Column({ type: "varchar", length: 1000, default: "" })
  reason: string = "";

  @Column({
    name: "actor_admin_id",
    type: "varchar",
    length: 36,
    nullable: true,
  })
  actorAdminId!: string | null;

  @CreateDateColumn({ name: "created_at", type: "datetime" })
  createdAt: Date = nowUtc();
}

@Entity({ name: "dukcapil_admin_users" })
@Index("ix_dukcapil_admin_users_username", ["username"], { unique: true })
export class AdminUser {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string = randomUUID();

  @Column({ type: "varchar", length: 100 })
  username!: string;

  @Column({ name: "hashed_password", type: "varchar", length: 255 })
  hashedPassword!: string;

  @Column({ name: "is_active", type: "boolean", default: true })
  isActive: boolean = true;

  @CreateDateColumn({ name: "created_at", type: "datetime" })
  createdAt: Date = nowUtc();

  @UpdateDateColumn({ name: "updated_at", type: "datetime" })
  updatedAt: Date = nowUtc();
}
