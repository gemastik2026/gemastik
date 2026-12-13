import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { UserEntity } from "../users/user.entity";

export type InformationRequestStatus = "pending" | "in_progress" | "approved" | "rejected";

@Entity({ name: "permohonan_informasi", schema: "ppid" })
export class InformationRequestEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 50, unique: true })
  ticket_number!: string;

  @Column({ type: "varchar", length: 255 })
  nama_lengkap!: string;

  @Column({ type: "varchar", length: 16 })
  nik!: string;

  @Column({ type: "text" })
  alamat!: string;

  @Column({ type: "varchar", length: 255 })
  pekerjaan!: string;

  @Column({ type: "varchar", length: 30 })
  no_telpon!: string;

  @Column({ type: "varchar", length: 255 })
  email!: string;

  @Column({ type: "text" })
  rincian_informasi!: string;

  @Column({ type: "text" })
  tujuan_penggunaan!: string;

  @Column({ type: "varchar", length: 100 })
  cara_memperoleh!: string;

  @Column({ type: "varchar", length: 100 })
  cara_mendapatkan_salinan!: string;

  @Column({ type: "varchar", length: 20, default: "pending" })
  status!: InformationRequestStatus;

  @Column({ type: "text", nullable: true })
  admin_response!: string | null;

  @Column({ type: "text", nullable: true })
  rejection_reason!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  first_responded_at!: Date | null;

  @Column({ type: "integer", nullable: true })
  first_responded_by_user_id!: number | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "first_responded_by_user_id" })
  first_responded_by!: UserEntity | null;

  @Column({ type: "timestamptz", nullable: true })
  processed_at!: Date | null;

  @Column({ type: "integer", nullable: true })
  processed_by_user_id!: number | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "processed_by_user_id" })
  processed_by!: UserEntity | null;

  @CreateDateColumn({ type: "timestamptz" })
  created_at!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updated_at!: Date;

  @OneToMany(() => InformationRequestDocumentEntity, (file) => file.permohonan)
  berkas!: InformationRequestDocumentEntity[];
}

export type InformationRequestFileType = "ktp" | "tor" | "result";

@Entity({ name: "berkas_dokumen", schema: "ppid" })
export class InformationRequestDocumentEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "integer" })
  permohonan_id!: number;

  @ManyToOne(() => InformationRequestEntity, (request) => request.berkas, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "permohonan_id" })
  permohonan!: InformationRequestEntity;

  @Column({ type: "varchar", length: 20 })
  jenis_berkas!: InformationRequestFileType;

  @Column({ type: "varchar", length: 255 })
  nama_file_asli!: string;

  @Column({ type: "varchar", length: 1024 })
  storage_path!: string;

  @Column({ type: "varchar", length: 255 })
  tipe_mime!: string;

  @Column({ type: "bigint" })
  ukuran_file!: string;

  @CreateDateColumn({ type: "timestamptz" })
  uploaded_at!: Date;
}
