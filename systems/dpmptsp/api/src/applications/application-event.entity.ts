import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity({ name: "dpmptsp_application_events" })
export class ApplicationEventEntity {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id!: string;

  @Index("ix_dpmptsp_application_events_application_id")
  @Column({ name: "application_id", type: "varchar", length: 36 })
  applicationId!: string;

  @Column({ type: "varchar", length: 32 })
  status!: string;

  @Column({ type: "varchar", length: 1000, default: "" })
  reason!: string;

  @Index("ix_dpmptsp_application_events_actor_admin_id")
  @Column({ name: "actor_admin_id", type: "varchar", length: 36, nullable: true })
  actorAdminId!: string | null;

  @Column({ name: "created_at", type: "varchar" })
  createdAt!: string;
}
