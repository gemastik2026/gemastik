import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, QueryFailedError, type EntityManager, type SelectQueryBuilder } from "typeorm";
import { escapeLike, objectionTicketNumber, utcNow } from "../common/date-ticket";
import { PpidHttpError } from "../common/errors";
import type { ValidationResult } from "../common/serializers";
import type { ObjectionDraftDto } from "../common/dto";
import type { ValidatedUpload } from "../uploads/upload-policies";
import { UploadsService } from "../uploads/uploads.service";
import { InformationRequestEntity } from "../information-requests/information-request.entity";
import { ObjectionDocumentEntity, ObjectionEntity } from "./objection.entity";

export type CreateObjectionCommand = {
  draft: ObjectionDraftDto;
  ktp_upload?: ValidatedUpload | null | undefined;
  supporting_upload?: ValidatedUpload | null | undefined;
};

function normalizedName(value: string): string {
  return value.trim().split(/\s+/).join(" ").toLowerCase();
}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driver = (error as QueryFailedError & { driverError: { code?: string | undefined } })
    .driverError;
  return driver.code === "23505";
}

@Injectable()
export class ObjectionsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly uploads: UploadsService,
  ) {}

  async validate(draft: ObjectionDraftDto): Promise<ValidationResult> {
    const request = await this.findParent(draft.nomor_permohonan);
    if (!this.identityMatches(draft, request)) {
      const issue = "Permohonan tidak ditemukan atau data pengaju tidak sesuai";
      return { valid: false, missing_fields: ["nomor_permohonan"], issues: [issue] };
    }

    const existing = await this.dataSource
      .getRepository(ObjectionEntity)
      .findOne({ where: { permohonan_id: request.id } });
    if (existing) {
      return {
        valid: false,
        missing_fields: ["nomor_permohonan"],
        issues: ["Keberatan untuk permohonan ini sudah terdaftar"],
      };
    }

    return { valid: true, missing_fields: [], issues: [] };
  }

  async create(command: CreateObjectionCommand, manager?: EntityManager): Promise<ObjectionEntity> {
    if (manager) return this.createInTransaction(manager, command);
    return this.dataSource.transaction((transaction) =>
      this.createInTransaction(transaction, command),
    );
  }

  private async createInTransaction(
    manager: EntityManager,
    command: CreateObjectionCommand,
  ): Promise<ObjectionEntity> {
    const draft = command.draft;
    const request = await this.findParent(draft.nomor_permohonan, manager);
    if (!this.identityMatches(draft, request)) {
      throw new PpidHttpError(404, "Permohonan tidak ditemukan atau data pengaju tidak sesuai");
    }

    const objectionRepository = manager.getRepository(ObjectionEntity);
    const existing = await objectionRepository.findOne({
      where: { permohonan_id: request.id },
    });
    if (existing) {
      throw new PpidHttpError(409, "Keberatan untuk permohonan ini sudah terdaftar");
    }

    const createdAt = utcNow();
    const objection = objectionRepository.create({
      ticket_number: `PENDING-${randomUUID()}`,
      permohonan_id: request.id,
      nomor_permohonan: request.ticket_number,
      nama_lengkap: draft.nama_lengkap,
      alamat: draft.alamat,
      no_telpon: draft.no_telpon,
      email: draft.email,
      jenis_keberatan: draft.jenis_keberatan,
      alasan_keberatan: draft.alasan_keberatan,
      kasus_posisi: draft.kasus_posisi,
      pernyataan_disetujui: true,
      status: "pending",
      admin_response: null,
      first_responded_at: null,
      first_responded_by_user_id: null,
      processed_at: null,
      processed_by_user_id: null,
      created_at: createdAt,
      updated_at: createdAt,
    });

    const writtenPaths: string[] = [];
    try {
      const saved = await objectionRepository.save(objection);
      saved.ticket_number = objectionTicketNumber(saved.id, createdAt);
      await objectionRepository.save(saved);

      const documentRepository = manager.getRepository(ObjectionDocumentEntity);
      const documents: ObjectionDocumentEntity[] = [];
      const attachments = [
        ["ktp", "ktp", command.ktp_upload],
        ["dokumen_pendukung", "pendukung", command.supporting_upload],
      ] as const;
      for (const [fieldKey, storagePrefix, upload] of attachments) {
        if (!upload) continue;
        const stored = await this.uploads.saveUpload(upload, saved.id, storagePrefix, "objections");
        writtenPaths.push(stored.physicalPath);
        const document = documentRepository.create({
          keberatan_id: saved.id,
          jenis_berkas: fieldKey,
          nama_file_asli: upload.originalName,
          storage_path: stored.storagePath,
          tipe_mime: upload.mimeType,
          ukuran_file: String(upload.size),
        });
        await documentRepository.save(document);
        documents.push(document);
      }

      saved.berkas_items = documents;
      return saved;
    } catch (error) {
      await this.uploads.removeFiles(writtenPaths);
      if (isUniqueViolation(error)) {
        throw new PpidHttpError(409, "Keberatan untuk permohonan ini sudah terdaftar");
      }
      throw error;
    }
  }

  async findByTicket(ticketNumber: string): Promise<ObjectionEntity | null> {
    return this.dataSource.getRepository(ObjectionEntity).findOne({
      where: { ticket_number: ticketNumber.trim().toUpperCase() },
      relations: { berkas_items: true, permohonan: true },
    });
  }

  async findByParentTicket(ticketNumber: string): Promise<ObjectionEntity[]> {
    return this.dataSource.getRepository(ObjectionEntity).find({
      where: { nomor_permohonan: ticketNumber.trim().toUpperCase() },
      relations: { berkas_items: true, permohonan: true },
      order: { created_at: "ASC" },
    });
  }

  async getDetail(objectionId: number): Promise<ObjectionEntity> {
    const objection = await this.dataSource.getRepository(ObjectionEntity).findOne({
      where: { id: objectionId },
      relations: { berkas_items: true },
    });
    if (!objection) throw new PpidHttpError(404, "Keberatan tidak ditemukan");
    return objection;
  }

  async list(options: {
    status: string;
    page: number;
    pageSize: number;
    search?: string | undefined;
    sort?: "newest" | "oldest" | undefined;
  }): Promise<{ items: ObjectionEntity[]; total: number }> {
    const { status, page, pageSize, search, sort = "newest" } = options;
    if (page < 1 || pageSize < 1 || pageSize > 100) {
      throw new PpidHttpError(422, "Parameter pagination tidak valid");
    }

    const statuses = [
      ...new Set(
        status
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    ];
    const allowed = new Set(["pending", "in_progress", "responded", "all"]);
    if (statuses.length === 0 || statuses.some((item) => !allowed.has(item))) {
      throw new PpidHttpError(422, "Status tidak valid");
    }
    if (statuses.includes("all") && statuses.length > 1) {
      throw new PpidHttpError(422, "Status tidak valid");
    }

    const builder = this.dataSource.getRepository(ObjectionEntity).createQueryBuilder("objection");

    if (!statuses.includes("all")) {
      builder.andWhere("objection.status IN (:...statuses)", { statuses });
    }
    if (search?.trim()) this.applySearch(builder, search.trim());

    const total = await builder.getCount();
    const direction = sort === "oldest" ? "ASC" : "DESC";
    const items = await builder
      .orderBy("objection.created_at", direction)
      .addOrderBy("objection.id", direction)
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getMany();

    return { items, total };
  }

  async start(objectionId: number, firstRespondedByUserId: number): Promise<ObjectionEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ObjectionEntity);
      const objection = await repository.findOne({
        where: { id: objectionId },
        lock: { mode: "pessimistic_write" },
      });
      if (!objection) throw new PpidHttpError(404, "Keberatan tidak ditemukan");

      if (objection.status === "pending") {
        const now = utcNow();
        objection.status = "in_progress";
        objection.first_responded_at = now;
        objection.first_responded_by_user_id = firstRespondedByUserId;
        objection.updated_at = now;
        await repository.save(objection);
      } else if (objection.status !== "in_progress") {
        throw new PpidHttpError(409, "Keberatan sudah selesai ditanggapi");
      }

      const detail = await manager.getRepository(ObjectionEntity).findOne({
        where: { id: objectionId },
        relations: { berkas_items: true },
      });
      if (!detail) throw new PpidHttpError(404, "Keberatan tidak ditemukan");
      return detail;
    });
  }

  async respond(
    objectionId: number,
    adminResponse: string,
    processedByUserId: number,
  ): Promise<ObjectionEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ObjectionEntity);
      const objection = await repository.findOne({
        where: { id: objectionId },
        lock: { mode: "pessimistic_write" },
      });
      if (!objection) throw new PpidHttpError(404, "Keberatan tidak ditemukan");
      if (objection.status === "pending") {
        throw new PpidHttpError(409, "Mulai proses keberatan sebelum menanggapinya");
      }
      if (objection.status !== "in_progress") {
        throw new PpidHttpError(409, "Keberatan sudah ditanggapi");
      }

      const now = utcNow();
      objection.status = "responded";
      objection.admin_response = adminResponse;
      objection.processed_at = now;
      objection.processed_by_user_id = processedByUserId;
      objection.updated_at = now;
      await repository.save(objection);

      const detail = await manager.getRepository(ObjectionEntity).findOne({
        where: { id: objectionId },
        relations: { berkas_items: true },
      });
      if (!detail) throw new PpidHttpError(404, "Keberatan tidak ditemukan");
      return detail;
    });
  }

  private async findParent(
    ticketNumber: string,
    manager?: EntityManager,
  ): Promise<InformationRequestEntity | null> {
    const repository = (manager ?? this.dataSource).getRepository(InformationRequestEntity);
    return repository.findOne({
      where: { ticket_number: ticketNumber.trim().toUpperCase() },
    });
  }

  private identityMatches(
    draft: ObjectionDraftDto,
    request: InformationRequestEntity | null,
  ): request is InformationRequestEntity {
    return (
      request !== null &&
      normalizedName(request.nama_lengkap) === normalizedName(draft.nama_lengkap) &&
      request.email.trim().toLowerCase() === draft.email.trim().toLowerCase()
    );
  }

  private applySearch(builder: SelectQueryBuilder<ObjectionEntity>, query: string): void {
    const pattern = `%${escapeLike(query.toLowerCase())}%`;
    builder.andWhere(
      "(LOWER(objection.ticket_number) LIKE :pattern OR " +
        "LOWER(objection.nomor_permohonan) LIKE :pattern OR " +
        "LOWER(objection.nama_lengkap) LIKE :pattern OR " +
        "LOWER(objection.jenis_keberatan) LIKE :pattern)",
      { pattern },
    );
  }
}
