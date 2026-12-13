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
import { InformationRequestEntity } from "../information-requests/information-request.entity";

export type ObjectionStatus = "pending" | "in_progress" | "responded";

export const JENIS_KEBERATAN = [
  "Penolakan atas permintaan informasi berdasarkan alasan pengecualian",
  "Tidak disediakannya informasi berkala",
  "Tidak ditanggapinya permintaan informasi",
  "Permintaan informasi ditanggapi tidak sebagaimana yang diminta",
  "Tidak dipenuhinya permintaan informasi",
  "Pengenaan biaya yang tidak wajar",
  "Penyampaian informasi yang melebihi waktu yang diatur",
] as const;

export type JenisKeberatan = (typeof JENIS_KEBERATAN)[number];

@Entity({ name: "keberatan_informasi", schema: "ppid" })
export class ObjectionEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 50, unique: true })
  ticket_number!: string;

  @Column({ type: "integer", unique: true })
  permohonan_id!: number;

  @ManyToOne(() => InformationRequestEntity, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "permohonan_id" })
  permohonan!: InformationRequestEntity;

  @Column({ type: "varchar", length: 50 })
  nomor_permohonan!: string;

  @Column({ type: "varchar", length: 255 })
  nama_lengkap!: string;

  @Column({ type: "text" })
  alamat!: string;

  @Column({ type: "varchar", length: 30 })
  no_telpon!: string;

  @Column({ type: "varchar", length: 255 })
  email!: string;

  @Column({ type: "varchar", length: 100 })
  jenis_keberatan!: string;

  @Column({ type: "text" })
  alasan_keberatan!: string;

  @Column({ type: "text" })
  kasus_posisi!: string;

  @Column({ type: "boolean" })
  pernyataan_disetujui!: boolean;

  @Column({ type: "varchar", length: 20, default: "pending" })
  status!: ObjectionStatus;

  @Column({ type: "text", nullable: true })
  admin_response!: string | null;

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

  @OneToMany(() => ObjectionDocumentEntity, (file) => file.keberatan)
  berkas_items!: ObjectionDocumentEntity[];

  get berkas(): ObjectionDocumentEntity | null {
    const items = this.berkas_items as ObjectionDocumentEntity[] | undefined;
    const supporting = items?.find((item) => item.jenis_berkas === "dokumen_pendukung");
    return supporting ?? items?.[0] ?? null;
  }
}

export type ObjectionFileType = "ktp" | "dokumen_pendukung";

@Entity({ name: "berkas_keberatan", schema: "ppid" })
export class ObjectionDocumentEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "integer" })
  keberatan_id!: number;

  @ManyToOne(() => ObjectionEntity, (objection) => objection.berkas_items, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "keberatan_id" })
  keberatan!: ObjectionEntity;

  @Column({ type: "varchar", length: 30 })
  jenis_berkas!: ObjectionFileType;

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
