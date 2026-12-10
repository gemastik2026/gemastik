import { Column, Entity, Index, PrimaryColumn } from "typeorm";

@Entity({ name: "dpmptsp_admin_users" })
export class AdminUserEntity {
  @PrimaryColumn({ type: "varchar", length: 36 })
  id!: string;

  @Index("ix_dpmptsp_admin_users_username", { unique: true })
  @Column({ type: "varchar", length: 100 })
  username!: string;

  @Column({ name: "hashed_password", type: "varchar", length: 255 })
  hashedPassword!: string;

  @Column({ name: "is_active", type: "boolean", default: true })
  isActive!: boolean;

  @Column({ name: "created_at", type: "varchar" })
  createdAt!: string;

  @Column({ name: "updated_at", type: "varchar" })
  updatedAt!: string;
}
