import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from "typeorm";

@Entity({ name: "integration_idempotency", schema: "ppid" })
@Unique("uq_integration_idempotency_key", ["operation", "idempotency_key"])
@Index("ix_integration_idempotency_operation", ["operation"])
@Index("ix_integration_idempotency_permohonan_id", ["permohonan_id"])
export class IntegrationIdempotencyEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 50 })
  operation!: string;

  @Column({ type: "varchar", length: 36 })
  idempotency_key!: string;

  @Column({ type: "varchar", length: 64 })
  request_sha256!: string;

  @Column({ type: "integer", nullable: true })
  permohonan_id!: number | null;

  @CreateDateColumn({ type: "timestamptz" })
  created_at!: Date;
}
