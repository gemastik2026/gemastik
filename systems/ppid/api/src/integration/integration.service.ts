import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { createHash, timingSafeEqual } from "node:crypto";
import { DataSource, QueryFailedError, type EntityManager } from "typeorm";
import { utcNow } from "../common/date-ticket";
import { PpidHttpError } from "../common/errors";
import type { ObjectionDraftDto } from "../common/dto";
import { toPublicStatusRead } from "../common/serializers";
import { recordOf } from "../common/value";
import type { ValidationResult } from "../common/serializers";
import { InformationRequestDraftDto } from "../common/dto";
import type { ValidatedUpload } from "../uploads/upload-policies";
import { UploadsService } from "../uploads/uploads.service";
import {
  InformationRequestEntity,
  InformationRequestDocumentEntity,
} from "../information-requests/information-request.entity";
import { InformationRequestsService } from "../information-requests/information-requests.service";
import { ObjectionsService } from "../objections/objections.service";
import { ObjectionDocumentEntity, ObjectionEntity } from "../objections/objection.entity";
import { ReportingService } from "../reporting/reporting.service";
import { IntegrationIdempotencyEntity } from "./idempotency.entity";
import type {
  IntegrationLookupDto,
  IntegrationPublicInformationSearchDto,
  IntegrationReconcileDto,
} from "./integration.dto";

export type IntegrationCreateResult = {
  status: "submitted" | "duplicate";
  ticket_number: string;
};

export type IntegrationStatusRead = {
  record_type: "information_request" | "objection";
  ticket_number: string;
  parent_ticket_number: string | null;
  rincian_informasi: string;
  objection_type: string | null;
  objection_reason: string | null;
  status: string;
  created_at: Date;
  first_responded_at: Date | null;
  processed_at: Date | null;
  admin_response: string | null;
  rejection_reason: string | null;
};

export type IntegrationStatusPage = {
  items: IntegrationStatusRead[];
  server_now: Date;
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
};

function informationDraftRecord(draft: InformationRequestDraftDto): Record<string, unknown> {
  return {
    nama_lengkap: draft.nama_lengkap,
    nik: draft.nik,
    alamat: draft.alamat,
    pekerjaan: draft.pekerjaan,
    no_telpon: draft.no_telpon,
    email: draft.email,
    rincian_informasi: draft.rincian_informasi,
    tujuan_penggunaan: draft.tujuan_penggunaan,
    cara_memperoleh: draft.cara_memperoleh,
    cara_mendapatkan_salinan: draft.cara_mendapatkan_salinan,
  };
}

function objectionDraftRecord(draft: ObjectionDraftDto): Record<string, unknown> {
  return {
    nomor_permohonan: draft.nomor_permohonan,
    nama_lengkap: draft.nama_lengkap,
    email: draft.email,
    alamat: draft.alamat,
    no_telpon: draft.no_telpon,
    jenis_keberatan: draft.jenis_keberatan,
    alasan_keberatan: draft.alasan_keberatan,
    kasus_posisi: draft.kasus_posisi,
  };
}

function attachmentRecord(upload: ValidatedUpload | null): Record<string, string> {
  return {
    filename: upload?.originalName ?? "",
    mime_type: upload?.mimeType ?? "",
    sha256: upload ? createHash("sha256").update(upload.content).digest("hex") : "",
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = recordOf(value);
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function hashPayload(payload: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function uniqueConstraint(error: unknown, constraint: string): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driver = (
    error as QueryFailedError & {
      driverError: { code?: string | undefined; constraint?: string | undefined };
    }
  ).driverError;
  return driver.code === "23505" && driver.constraint === constraint;
}

@Injectable()
export class IntegrationService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly requests: InformationRequestsService,
    private readonly objections: ObjectionsService,
    private readonly reporting: ReportingService,
    private readonly uploads: UploadsService,
  ) {}

  assertIdempotencyKey(value: string | undefined): string {
    const key = (value ?? "").trim();
    if (!key) throw new PpidHttpError(400, "Idempotency-Key header is required");
    if (key.length > 36) throw new PpidHttpError(400, "Idempotency-Key too long");
    return key;
  }

  validateInformationRequest(draft: InformationRequestDraftDto): ValidationResult {
    return this.requests.validate(draft);
  }

  async validateObjection(draft: ObjectionDraftDto): Promise<ValidationResult> {
    return this.objections.validate(draft);
  }

  async createInformationRequest(input: {
    draft: InformationRequestDraftDto;
    ktp: ValidatedUpload | null;
    tor: ValidatedUpload | null;
    idempotencyKey: string;
  }): Promise<IntegrationCreateResult> {
    const payload = informationDraftRecord(input.draft);
    if (input.ktp) payload["_ktp"] = attachmentRecord(input.ktp);
    if (input.tor) payload["_tor"] = attachmentRecord(input.tor);
    const requestHash = hashPayload(payload);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const existing = await this.existingInformationLedger(
          manager,
          input.idempotencyKey,
          requestHash,
        );
        if (existing) return existing;

        let created: InformationRequestEntity | null = null;
        try {
          created = await this.requests.create(
            {
              draft: input.draft,
              source: "gov_agent",
              ktp_upload: input.ktp,
              tor_upload: input.tor,
            },
            manager,
          );
          await manager.getRepository(IntegrationIdempotencyEntity).save(
            manager.getRepository(IntegrationIdempotencyEntity).create({
              operation: "create",
              idempotency_key: input.idempotencyKey,
              request_sha256: requestHash,
              permohonan_id: created.id,
            }),
          );
          return { status: "submitted", ticket_number: created.ticket_number };
        } catch (error) {
          if (created) {
            await this.removeInformationFiles(created);
          }
          throw error;
        }
      });
    } catch (error) {
      if (uniqueConstraint(error, "uq_integration_idempotency_key")) {
        const existing = await this.existingInformationLedger(
          this.dataSource.manager,
          input.idempotencyKey,
          requestHash,
        );
        if (existing) return existing;
      }
      throw error;
    }
  }

  async createObjection(input: {
    draft: ObjectionDraftDto;
    ktp: ValidatedUpload | null;
    supporting: ValidatedUpload | null;
    idempotencyKey: string;
  }): Promise<IntegrationCreateResult> {
    const payload = objectionDraftRecord(input.draft);
    if (input.ktp) payload["_ktp"] = attachmentRecord(input.ktp);
    if (input.supporting) payload["_dokumen_pendukung"] = attachmentRecord(input.supporting);
    const requestHash = hashPayload(payload);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const existing = await this.existingObjectionLedger(
          manager,
          input.idempotencyKey,
          requestHash,
        );
        if (existing) return existing;

        const validation = await this.objections.validate(input.draft);
        if (!validation.valid) {
          if (validation.issues.some((issue) => issue.toLowerCase().includes("tidak ditemukan"))) {
            throw new PpidHttpError(404, validation.issues[0]);
          }
          if (validation.issues.some((issue) => issue.toLowerCase().includes("sudah terdaftar"))) {
            throw new PpidHttpError(409, validation.issues[0]);
          }
          throw new PpidHttpError(422, validation);
        }

        let created: ObjectionEntity | null = null;
        try {
          created = await this.objections.create(
            {
              draft: input.draft,
              ktp_upload: input.ktp,
              supporting_upload: input.supporting,
            },
            manager,
          );
          await manager.getRepository(IntegrationIdempotencyEntity).save(
            manager.getRepository(IntegrationIdempotencyEntity).create({
              operation: "create_objection",
              idempotency_key: input.idempotencyKey,
              request_sha256: requestHash,
              permohonan_id: created.permohonan_id,
            }),
          );
          return { status: "submitted", ticket_number: created.ticket_number };
        } catch (error) {
          if (created) await this.removeObjectionFiles(created);
          throw error;
        }
      });
    } catch (error) {
      if (uniqueConstraint(error, "uq_integration_idempotency_key")) {
        const existing = await this.existingObjectionLedger(
          this.dataSource.manager,
          input.idempotencyKey,
          requestHash,
        );
        if (existing) return existing;
      }
      throw error;
    }
  }

  async lookup(payload: IntegrationLookupDto): Promise<IntegrationStatusPage> {
    const ticket = payload.ticket_number?.trim().toUpperCase() || null;
    const nik = payload.nik?.trim() || null;

    if (Boolean(ticket) === Boolean(nik)) {
      throw new PpidHttpError(422, "Provide exactly one of ticket_number or nik");
    }
    if (ticket && (payload.page !== undefined || payload.page_size !== undefined)) {
      throw new PpidHttpError(422, "Pagination is only supported for NIK lookups");
    }

    if (ticket) {
      const request = await this.requests.findByTicket(ticket);
      if (request) {
        const items = (await this.requests.lookup({ ticket_number: ticket, nik: request.nik })).map(
          (item) => this.projectInformationStatus(item),
        );
        const objections = await this.objections.findByParentTicket(ticket);
        items.push(...objections.map((objection) => this.projectObjectionStatus(objection)));
        return {
          items,
          server_now: utcNow(),
          page: 1,
          page_size: Math.max(items.length, 1),
          total_items: items.length,
          total_pages: items.length ? 1 : 0,
        };
      }

      const objection = await this.objections.findByTicket(ticket);
      if (!objection) {
        return {
          items: [],
          server_now: utcNow(),
          page: 1,
          page_size: 1,
          total_items: 0,
          total_pages: 0,
        };
      }
      return {
        items: [this.projectObjectionStatus(objection)],
        server_now: utcNow(),
        page: 1,
        page_size: 1,
        total_items: 1,
        total_pages: 1,
      };
    }

    if (!nik) throw new PpidHttpError(422, "Provide exactly one of ticket_number or nik");
    const page = payload.page ?? 1;
    const pageSize = payload.page_size ?? 5;
    const total = await this.requests.countByNik(nik);
    const items = (await this.requests.lookup({ nik }, page, pageSize)).map((item) =>
      this.projectInformationStatus(item),
    );
    return {
      items,
      server_now: utcNow(),
      page,
      page_size: pageSize,
      total_items: total,
      total_pages: total ? Math.ceil(total / pageSize) : 0,
    };
  }

  async searchPublicInformation(payload: IntegrationPublicInformationSearchDto): Promise<{
    items: Array<{
      ticket_number: string;
      rincian_informasi: string;
      status: "approved" | "rejected";
      created_at: Date;
      processed_at: Date;
    }>;
    total: number;
    page: number;
    page_size: number;
    years: number[];
  }> {
    const result = await this.reporting.publicArchive({
      page: payload.page,
      pageSize: payload.page_size,
      search: payload.search ?? undefined,
      decision: payload.decision,
      year: payload.year ?? undefined,
    });
    return {
      items: result.items.map((item) => {
        if (
          (item.status !== "approved" && item.status !== "rejected") ||
          item.processed_at === null
        ) {
          throw new PpidHttpError(500, "Data arsip publik tidak valid");
        }
        return {
          ticket_number: item.ticket_number,
          rincian_informasi: item.rincian_informasi,
          status: item.status,
          created_at: item.created_at,
          processed_at: item.processed_at,
        };
      }),
      total: result.total,
      page: result.page,
      page_size: result.page_size,
      years: result.years,
    };
  }

  async statistics() {
    const summary = await this.reporting.dashboardSummary();
    return {
      information_requests: {
        total: summary.total,
        pending: summary.pending,
        in_progress: summary.in_progress,
        approved: summary.approved,
        rejected: summary.rejected,
      },
      objections: {
        total: summary.objections_total,
        pending: summary.objections_pending,
        in_progress: summary.objections_in_progress,
        responded: summary.objections_responded,
      },
    };
  }

  async reconcile(payload: IntegrationReconcileDto): Promise<IntegrationStatusRead> {
    const ledger = await this.dataSource.getRepository(IntegrationIdempotencyEntity).findOne({
      where: { operation: "create", idempotency_key: payload.idempotency_key },
    });
    if (!ledger) throw new PpidHttpError(404, "IDEMPOTENCY_NOT_FOUND");
    if (!ledger.permohonan_id) {
      throw new PpidHttpError(500, "Reconcile record missing permohonan");
    }

    const request = await this.dataSource
      .getRepository(InformationRequestEntity)
      .findOne({ where: { id: ledger.permohonan_id } });
    if (!request) throw new PpidHttpError(404, "Permohonan not found");

    const items = await this.requests.lookup({
      ticket_number: request.ticket_number,
      nik: request.nik,
    });
    if (items.length === 0) throw new PpidHttpError(404, "Permohonan not found");
    return this.projectInformationStatus(requiredValue(items[0]));
  }

  private async existingInformationLedger(
    manager: EntityManager,
    key: string,
    requestHash: string,
  ): Promise<IntegrationCreateResult | null> {
    const repository = manager.getRepository(IntegrationIdempotencyEntity);
    const ledger = await repository.findOne({
      where: { operation: "create", idempotency_key: key },
    });
    if (!ledger) return null;
    if (!sameHash(ledger.request_sha256, requestHash)) {
      throw new PpidHttpError(409, "IDEMPOTENCY_CONFLICT");
    }
    if (!ledger.permohonan_id) {
      throw new PpidHttpError(500, "Duplicate idempotency record missing permohonan");
    }
    const request = await manager
      .getRepository(InformationRequestEntity)
      .findOne({ where: { id: ledger.permohonan_id } });
    if (!request) {
      throw new PpidHttpError(500, "Duplicate idempotency record missing permohonan");
    }
    return { status: "duplicate", ticket_number: request.ticket_number };
  }

  private async existingObjectionLedger(
    manager: EntityManager,
    key: string,
    requestHash: string,
  ): Promise<IntegrationCreateResult | null> {
    const repository = manager.getRepository(IntegrationIdempotencyEntity);
    const ledger = await repository.findOne({
      where: { operation: "create_objection", idempotency_key: key },
    });
    if (!ledger) return null;
    if (!sameHash(ledger.request_sha256, requestHash)) {
      throw new PpidHttpError(409, "IDEMPOTENCY_CONFLICT");
    }
    if (!ledger.permohonan_id) {
      throw new PpidHttpError(500, "Duplicate idempotency record missing objection");
    }
    const objection = await manager
      .getRepository(ObjectionEntity)
      .findOne({ where: { permohonan_id: ledger.permohonan_id } });
    if (!objection) {
      throw new PpidHttpError(500, "Duplicate idempotency record missing objection");
    }
    return { status: "duplicate", ticket_number: objection.ticket_number };
  }

  private projectInformationStatus(
    item: ReturnType<typeof toPublicStatusRead>,
  ): IntegrationStatusRead {
    return {
      record_type: "information_request",
      ticket_number: item.ticket_number,
      parent_ticket_number: null,
      rincian_informasi: item.rincian_informasi,
      objection_type: null,
      objection_reason: null,
      status: item.status,
      created_at: item.created_at,
      first_responded_at: item.first_responded_at,
      processed_at: item.processed_at,
      admin_response: item.admin_response,
      rejection_reason: item.rejection_reason,
    };
  }

  private projectObjectionStatus(objection: ObjectionEntity): IntegrationStatusRead {
    const parent = objection.permohonan as InformationRequestEntity | undefined;
    if (!parent) {
      throw new PpidHttpError(500, "Objection record missing information request");
    }
    return {
      record_type: "objection",
      ticket_number: objection.ticket_number,
      parent_ticket_number: objection.nomor_permohonan,
      rincian_informasi: parent.rincian_informasi,
      objection_type: objection.jenis_keberatan,
      objection_reason: objection.alasan_keberatan,
      status: objection.status,
      created_at: objection.created_at,
      first_responded_at: objection.first_responded_at,
      processed_at: objection.processed_at,
      admin_response: objection.admin_response,
      rejection_reason: null,
    };
  }

  private async removeInformationFiles(request: InformationRequestEntity): Promise<void> {
    const files = (request.berkas as InformationRequestDocumentEntity[] | undefined) ?? [];
    const paths = files.map((file) => this.uploads.resolveStoredFile(file.storage_path));
    await this.uploads.removeFiles(paths);
  }

  private async removeObjectionFiles(objection: ObjectionEntity): Promise<void> {
    const files = (objection.berkas_items as ObjectionDocumentEntity[] | undefined) ?? [];
    const paths = files.map((file) => this.uploads.resolveStoredFile(file.storage_path));
    await this.uploads.removeFiles(paths);
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
