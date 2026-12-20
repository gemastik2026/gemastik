import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, type EntityManager, type SelectQueryBuilder } from "typeorm";
import { z } from "zod";
import {
  escapeLike,
  informationTicketNumber,
  rejectControlCharacters,
  utcNow,
} from "../common/date-ticket";
import { PpidHttpError } from "../common/errors";
import type { ValidationResult } from "../common/serializers";
import { toPublicStatusRead } from "../common/serializers";
import type { ValidatedUpload } from "../uploads/upload-policies";
import { UploadsService } from "../uploads/uploads.service";
import type { InformationRequestDraftDto } from "../common/dto";
import { ACQUISITION_METHODS, COPY_METHODS } from "../common/dto";
import {
  InformationRequestDocumentEntity,
  InformationRequestEntity,
} from "./information-request.entity";
import { TOR_REQUIRED_MESSAGE, torRequiredForPurpose } from "./information-request-policy";

export type InformationRequestStatusIdentifier = {
  ticket_number?: string | null | undefined;
  nik?: string | null | undefined;
};

export type CreateInformationRequestCommand = {
  draft: InformationRequestDraftDto;
  source: "public_portal" | "gov_agent";
  ktp_upload?: ValidatedUpload | null | undefined;
  tor_upload?: ValidatedUpload | null | undefined;
};

export type ApproveInformationRequestCommand = {
  admin_response?: string | null | undefined;
  result_upload?: ValidatedUpload | null | undefined;
  processed_by_user_id: number;
};

const FIELD_RULES: Readonly<Record<string, readonly [number, number]>> = {
  nama_lengkap: [2, 255],
  alamat: [5, 5000],
  pekerjaan: [2, 255],
  rincian_informasi: [10, 20_000],
  tujuan_penggunaan: [5, 20_000],
};

@Injectable()
export class InformationRequestsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly uploads: UploadsService,
  ) {}

  validate(draft: InformationRequestDraftDto): ValidationResult {
    const missing: string[] = [];

    if (!z.email().safeParse(draft.email.trim()).success) missing.push("email");

    for (const field of [
      "nama_lengkap",
      "nik",
      "alamat",
      "pekerjaan",
      "no_telpon",
      "rincian_informasi",
      "tujuan_penggunaan",
    ] as const) {
      const value = draft[field];
      if (typeof value !== "string" || value.trim().length === 0) {
        missing.push(field);
        continue;
      }
      const stripped = value.trim();
      if (field === "nik") {
        if (!/^\d{16}$/.test(stripped)) missing.push(field);
      } else if (field === "no_telpon") {
        if (!/^\d{8,15}$/.test(stripped)) missing.push(field);
      } else {
        const [minimum, maximum] = requiredValue(FIELD_RULES[field]);
        if (stripped.length < minimum || stripped.length > maximum) {
          missing.push(field);
        } else if (rejectControlCharacters(stripped)) {
          missing.push(field);
        }
      }
    }

    if (!ACQUISITION_METHODS.includes(draft.cara_memperoleh)) missing.push("cara_memperoleh");
    if (!COPY_METHODS.includes(draft.cara_mendapatkan_salinan)) {
      missing.push("cara_mendapatkan_salinan");
    }

    return { valid: missing.length === 0, missing_fields: missing, issues: missing };
  }

  async create(
    command: CreateInformationRequestCommand,
    manager?: EntityManager,
  ): Promise<InformationRequestEntity> {
    if (manager) return this.createInTransaction(manager, command);
    return this.dataSource.transaction((transaction) =>
      this.createInTransaction(transaction, command),
    );
  }

  private async createInTransaction(
    manager: EntityManager,
    command: CreateInformationRequestCommand,
  ): Promise<InformationRequestEntity> {
    const draft = command.draft;
    if (command.source === "public_portal" && !command.ktp_upload) {
      throw new PpidHttpError(422, "KTP wajib diunggah untuk permohonan publik");
    }
    if (torRequiredForPurpose(draft.tujuan_penggunaan) && !command.tor_upload) {
      throw new PpidHttpError(422, TOR_REQUIRED_MESSAGE);
    }

    const createdAt = utcNow();
    const repository = manager.getRepository(InformationRequestEntity);
    const request = repository.create({
      ticket_number: `PENDING-${randomUUID()}`,
      nama_lengkap: draft.nama_lengkap.trim(),
      nik: draft.nik.trim(),
      alamat: draft.alamat.trim(),
      pekerjaan: draft.pekerjaan.trim(),
      no_telpon: draft.no_telpon.trim(),
      email: draft.email.trim(),
      rincian_informasi: draft.rincian_informasi.trim(),
      tujuan_penggunaan: draft.tujuan_penggunaan.trim(),
      cara_memperoleh: draft.cara_memperoleh,
      cara_mendapatkan_salinan: draft.cara_mendapatkan_salinan,
      status: "pending",
      admin_response: null,
      rejection_reason: null,
      first_responded_at: null,
      first_responded_by_user_id: null,
      processed_at: null,
      processed_by_user_id: null,
      created_at: createdAt,
      updated_at: createdAt,
    });

    const writtenPaths: string[] = [];
    try {
      const saved = await repository.save(request);
      saved.ticket_number = informationTicketNumber(saved.id, createdAt);
      await repository.save(saved);

      const documentRepository = manager.getRepository(InformationRequestDocumentEntity);
      const documents: InformationRequestDocumentEntity[] = [];
      for (const [jenis, upload] of [
        ["ktp", command.ktp_upload],
        ["tor", command.tor_upload],
      ] as const) {
        if (!upload) continue;
        const stored = await this.uploads.saveUpload(upload, saved.id, jenis);
        writtenPaths.push(stored.physicalPath);
        const document = documentRepository.create({
          permohonan_id: saved.id,
          jenis_berkas: jenis,
          nama_file_asli: upload.originalName,
          storage_path: stored.storagePath,
          tipe_mime: upload.mimeType,
          ukuran_file: String(upload.size),
        });
        await documentRepository.save(document);
        documents.push(document);
      }

      saved.berkas = documents;
      return saved;
    } catch (error) {
      await this.uploads.removeFiles(writtenPaths);
      throw error;
    }
  }

  async lookup(
    identifier: InformationRequestStatusIdentifier,
    page = 1,
    pageSize = 10,
  ): Promise<ReturnType<typeof toPublicStatusRead>[]> {
    const repository = this.dataSource.getRepository(InformationRequestEntity);

    if (identifier.ticket_number && identifier.nik) {
      const request = await repository.findOne({
        where: {
          ticket_number: identifier.ticket_number.trim().toUpperCase(),
          nik: identifier.nik.trim(),
        },
        relations: { berkas: true },
      });
      return request ? [toPublicStatusRead(request)] : [];
    }

    if (identifier.nik) {
      const requests = await repository.find({
        where: { nik: identifier.nik.trim() },
        relations: { berkas: true },
        order: { created_at: "DESC", id: "DESC" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return requests.map(toPublicStatusRead);
    }

    return [];
  }

  async countByNik(nik: string): Promise<number> {
    return this.dataSource
      .getRepository(InformationRequestEntity)
      .count({ where: { nik: nik.trim() } });
  }

  async findByTicket(ticketNumber: string): Promise<InformationRequestEntity | null> {
    return this.dataSource.getRepository(InformationRequestEntity).findOne({
      where: { ticket_number: ticketNumber.trim().toUpperCase() },
      relations: { berkas: true },
    });
  }

  async getDetail(requestId: number): Promise<InformationRequestEntity> {
    const request = await this.dataSource.getRepository(InformationRequestEntity).findOne({
      where: { id: requestId },
      relations: { berkas: true },
    });
    if (!request) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
    return request;
  }

  async getDocument(documentId: number): Promise<InformationRequestDocumentEntity | null> {
    return this.dataSource
      .getRepository(InformationRequestDocumentEntity)
      .findOne({ where: { id: documentId } });
  }

  async list(options: {
    status: string;
    page: number;
    pageSize: number;
    search?: string | undefined;
    sort?: "newest" | "oldest" | undefined;
  }): Promise<{ items: InformationRequestEntity[]; total: number }> {
    const { status, page, pageSize, search, sort = "newest" } = options;
    if (page < 1 || pageSize < 1 || pageSize > 100) {
      throw new PpidHttpError(422, "Parameter pagination tidak valid");
    }

    const builder = this.dataSource
      .getRepository(InformationRequestEntity)
      .createQueryBuilder("request");

    if (status !== "all") {
      const statuses = [
        ...new Set(
          status
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        ),
      ];
      const allowed = new Set(["pending", "in_progress", "approved", "rejected"]);
      if (statuses.length === 0 || statuses.some((item) => !allowed.has(item))) {
        throw new PpidHttpError(422, "Status tidak valid");
      }
      builder.andWhere("request.status IN (:...statuses)", { statuses });
    }

    if (search?.trim()) {
      this.applySearch(builder, search.trim());
    }

    const total = await builder.getCount();
    const direction = sort === "oldest" ? "ASC" : "DESC";
    const items = await builder
      .orderBy("request.created_at", direction)
      .addOrderBy("request.id", direction)
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getMany();

    return { items, total };
  }

  async start(
    requestId: number,
    firstRespondedByUserId: number,
  ): Promise<InformationRequestEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(InformationRequestEntity);
      const request = await repository.findOne({
        where: { id: requestId },
        lock: { mode: "pessimistic_write" },
      });
      if (!request) throw new PpidHttpError(404, "Permohonan tidak ditemukan");

      if (request.status === "pending") {
        const now = utcNow();
        request.status = "in_progress";
        request.first_responded_at = now;
        request.first_responded_by_user_id = firstRespondedByUserId;
        request.updated_at = now;
        await repository.save(request);
      } else if (request.status !== "in_progress") {
        throw new PpidHttpError(409, "Permohonan sudah selesai diproses");
      }

      const detail = await manager.getRepository(InformationRequestEntity).findOne({
        where: { id: requestId },
        relations: { berkas: true },
      });
      if (!detail) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
      return detail;
    });
  }

  async approve(
    requestId: number,
    command: ApproveInformationRequestCommand,
  ): Promise<InformationRequestEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(InformationRequestEntity);
      const request = await repository.findOne({
        where: { id: requestId },
        lock: { mode: "pessimistic_write" },
      });
      if (!request) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
      if (request.status === "pending") {
        throw new PpidHttpError(409, "Mulai proses permohonan sebelum menyelesaikannya");
      }
      if (request.status !== "in_progress") {
        throw new PpidHttpError(409, "Permohonan sudah diproses");
      }

      const responseText = command.admin_response?.trim() || null;
      if (!responseText && !command.result_upload) {
        throw new PpidHttpError(422, "Jawaban teks atau berkas hasil wajib diberikan");
      }
      if (responseText) {
        if (responseText.length > 20_000) {
          throw new PpidHttpError(422, "Jawaban admin terlalu panjang");
        }
        if (rejectControlCharacters(responseText)) {
          throw new PpidHttpError(422, "Jawaban admin mengandung karakter tidak valid");
        }
      }

      let writtenPath: string | null = null;
      try {
        if (command.result_upload) {
          const stored = await this.uploads.saveUpload(command.result_upload, requestId, "result");
          writtenPath = stored.physicalPath;
          const documentRepository = manager.getRepository(InformationRequestDocumentEntity);
          await documentRepository.save(
            documentRepository.create({
              permohonan_id: requestId,
              jenis_berkas: "result",
              nama_file_asli: command.result_upload.originalName,
              storage_path: stored.storagePath,
              tipe_mime: command.result_upload.mimeType,
              ukuran_file: String(command.result_upload.size),
            }),
          );
        }

        const now = utcNow();
        request.status = "approved";
        request.admin_response = responseText;
        request.rejection_reason = null;
        request.processed_at = now;
        request.processed_by_user_id = command.processed_by_user_id;
        request.updated_at = now;
        await repository.save(request);
      } catch (error) {
        if (writtenPath) await this.uploads.removeFiles([writtenPath]);
        throw error;
      }

      const detail = await manager.getRepository(InformationRequestEntity).findOne({
        where: { id: requestId },
        relations: { berkas: true },
      });
      if (!detail) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
      return detail;
    });
  }

  async reject(
    requestId: number,
    reason: string,
    processedByUserId: number,
  ): Promise<InformationRequestEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(InformationRequestEntity);
      const request = await repository.findOne({
        where: { id: requestId },
        lock: { mode: "pessimistic_write" },
      });
      if (!request) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
      if (request.status === "pending") {
        throw new PpidHttpError(409, "Mulai proses permohonan sebelum menyelesaikannya");
      }
      if (request.status !== "in_progress") {
        throw new PpidHttpError(409, "Permohonan sudah diproses");
      }

      const now = utcNow();
      request.status = "rejected";
      request.rejection_reason = reason;
      request.admin_response = null;
      request.processed_at = now;
      request.processed_by_user_id = processedByUserId;
      request.updated_at = now;
      await repository.save(request);

      const detail = await manager.getRepository(InformationRequestEntity).findOne({
        where: { id: requestId },
        relations: { berkas: true },
      });
      if (!detail) throw new PpidHttpError(404, "Permohonan tidak ditemukan");
      return detail;
    });
  }

  private applySearch(builder: SelectQueryBuilder<InformationRequestEntity>, query: string): void {
    const pattern = `%${escapeLike(query.toLowerCase())}%`;
    builder.andWhere(
      "(LOWER(request.ticket_number) LIKE :pattern OR " +
        "LOWER(request.nama_lengkap) LIKE :pattern OR " +
        "LOWER(request.rincian_informasi) LIKE :pattern)",
      { pattern },
    );
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
