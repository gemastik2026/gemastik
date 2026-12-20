import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import { existsSync } from "node:fs";
import { DataSource, Repository } from "typeorm";
import type { AdminUserEntity } from "./admin-user.entity";
import { ApplicationEntity, databaseDateIso, nowUtcDatabaseString } from "./application.entity";
import { ApplicationEventEntity } from "./application-event.entity";
import type {
  AdminApplicationsQueryDto,
  DraftRequestDto,
  StatusRequestDto,
} from "./applications.dto";
import { DocumentInputError, DocumentsService, type StoredDocument } from "./documents.service";
import { serviceDefinition, SERVICE_CATALOG, validateDraft } from "./domain";

type EventView = {
  status: string;
  reason: string;
  created_at: string;
  actor_admin_id?: string | null | undefined;
};

type SafeApplication = {
  ticket_number: string;
  service_code: string;
  status: string;
  applicant: string;
  created_at: string;
  updated_at: string;
  events: EventView[];
};

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(value);
}

const storedDocumentSchema: z.ZodType<StoredDocument> = z.object({
  field_key: z.string(),
  filename: z.string(),
  mime_type: z.string(),
  size_bytes: z.number(),
  document_id: z.string().optional(),
  storage_key: z.string().optional(),
  sha256: z.string().optional(),
});

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = z.record(z.string(), z.unknown()).safeParse(parsed);
    return result.success ? result.data : {};
  } catch {
    return {};
  }
}

export function parseStoredDocuments(raw: string): StoredDocument[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isUnknownArray(parsed)) return [];
    const documents: StoredDocument[] = [];
    for (const item of parsed) {
      const result = storedDocumentSchema.safeParse(item);
      if (result.success) documents.push(result.data);
    }
    return documents;
  } catch {
    return [];
  }
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (character) => {
      return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
    });
  }
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (isUnknownArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = recordOf(value);
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${canonicalJson(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return "null";
}

function safeApplicantName(payload: Record<string, unknown>): string {
  const raw = payload["applicant_name"];
  const name =
    typeof raw === "string"
      ? raw
      : raw === undefined || raw === null
        ? "Pemohon"
        : JSON.stringify(raw);
  return name ? `${name.slice(0, 1)}***` : "Pemohon";
}

function validationError(detail: unknown): HttpException {
  return new HttpException({ detail }, HttpStatus.UNPROCESSABLE_ENTITY);
}

@Injectable()
export class ApplicationsService {
  constructor(
    @InjectRepository(ApplicationEntity)
    private readonly applications: Repository<ApplicationEntity>,
    @InjectRepository(ApplicationEventEntity)
    private readonly events: Repository<ApplicationEventEntity>,
    private readonly documents: DocumentsService,
    private readonly dataSource: DataSource,
  ) {}

  listServices(): Array<Record<string, unknown>> {
    return SERVICE_CATALOG.map((service) => {
      const { fields: _fields, documents: _documents, ...rest } = service;
      return rest;
    });
  }

  requirements(serviceCode: string) {
    const service = serviceDefinition(serviceCode);
    if (!service) {
      throw new HttpException({ detail: "Layanan tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    return service;
  }

  validate(serviceCode: string, body: DraftRequestDto) {
    return validateDraft(serviceCode, body.payload, body.documents);
  }

  private requestHash(serviceCode: string, body: DraftRequestDto): string {
    const canonical = canonicalJson({
      service_code: serviceCode,
      payload: body.payload,
      documents: body.documents.map((document) => ({
        field_key: document.field_key,
        filename: document.filename,
        mime_type: document.mime_type,
        size_bytes: document.size_bytes,
        data: document.data ?? null,
        sha256: document.sha256 ?? null,
      })),
    });
    return createHash("sha256").update(canonical, "utf8").digest("hex");
  }

  async submit(serviceCode: string, body: DraftRequestDto, idempotencyHeader: string | undefined) {
    if (!serviceDefinition(serviceCode)) {
      throw new HttpException({ detail: "Layanan tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    const idempotencyKey = (idempotencyHeader ?? "").trim();
    if (!idempotencyKey || idempotencyKey.length > 100) {
      throw new HttpException({ detail: "Idempotency-Key wajib diisi" }, HttpStatus.BAD_REQUEST);
    }
    const requestHash = this.requestHash(serviceCode, body);
    const existing = await this.applications.findOneBy({ idempotencyKey });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new HttpException(
          { detail: "Idempotency-Key sudah dipakai untuk payload lain" },
          HttpStatus.CONFLICT,
        );
      }
      return { status: "duplicate", ticket_number: existing.ticketNumber };
    }

    const validation = validateDraft(serviceCode, body.payload, body.documents);
    if (!validation.valid) throw validationError(validation);

    const ticket = `DPM-${String(new Date().getUTCFullYear())}-${randomBytes(4).toString("hex").toUpperCase()}`;
    const nik = body.payload["nik"];
    const storedNik = typeof nik === "string" && /^\d{16}$/.test(nik.trim()) ? nik.trim() : null;
    const application: ApplicationEntity = {
      id: randomUUID(),
      ticketNumber: ticket,
      serviceCode,
      nik: storedNik,
      status: "submitted",
      requestHash,
      idempotencyKey,
      payloadJson: canonicalJson(body.payload),
      documentsJson: "[]",
      createdAt: nowUtcDatabaseString(),
      updatedAt: nowUtcDatabaseString(),
    };

    let storedDocuments: StoredDocument[] = [];
    try {
      storedDocuments = await this.documents.persist(application.id, body.documents);
      application.documentsJson = JSON.stringify(storedDocuments);
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(ApplicationEntity, application);
        await manager.insert(ApplicationEventEntity, {
          id: randomUUID(),
          applicationId: application.id,
          status: "submitted",
          reason: "Pengajuan diterima",
          actorAdminId: null,
          createdAt: nowUtcDatabaseString(),
        });
      });
    } catch (error) {
      await this.documents.remove(storedDocuments);
      if (error instanceof DocumentInputError) {
        throw new HttpException({ detail: "Berkas tidak valid" }, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : undefined;
      if (code === "SQLITE_CONSTRAINT_UNIQUE") {
        const duplicate = await this.applications.findOneBy({ idempotencyKey });
        if (duplicate && duplicate.requestHash === requestHash) {
          return { status: "duplicate", ticket_number: duplicate.ticketNumber };
        }
        throw new HttpException(
          { detail: "Idempotency-Key sudah dipakai untuk payload lain" },
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
    return { status: "submitted", ticket_number: ticket };
  }

  private eventView(event: ApplicationEventEntity, includeActor: boolean): EventView {
    return {
      status: event.status,
      reason: event.reason,
      created_at: databaseDateIso(event.createdAt),
      ...(includeActor ? { actor_admin_id: event.actorAdminId ?? null } : {}),
    };
  }

  private async eventsFor(applicationId: string, includeActor: boolean) {
    const events = await this.events.find({
      where: { applicationId },
      order: { createdAt: "ASC", id: "ASC" },
    });
    return events.map((event) => this.eventView(event, includeActor));
  }

  private async safeApplication(
    application: ApplicationEntity,
    options: {
      detail?: boolean | undefined;
      admin?: Pick<AdminUserEntity, "id" | "username"> | undefined;
    } = {},
  ): Promise<SafeApplication & Record<string, unknown>> {
    const payload = parsePayload(application.payloadJson);
    const result: SafeApplication & Record<string, unknown> = {
      ticket_number: application.ticketNumber,
      service_code: application.serviceCode,
      status: application.status,
      applicant: safeApplicantName(payload),
      created_at: databaseDateIso(application.createdAt),
      updated_at: databaseDateIso(application.updatedAt),
      events: await this.eventsFor(application.id, options.detail === true),
    };
    if (options.detail) {
      const storedDocuments = parseStoredDocuments(application.documentsJson);
      result["payload"] = payload;
      result["documents"] = storedDocuments.map((document) => ({
        field_key: document.field_key,
        filename: document.filename,
        mime_type: document.mime_type,
        size_bytes: document.size_bytes,
        ...(document.document_id ? { document_id: document.document_id } : {}),
      }));
      if (options.admin) {
        result["admin_context"] = { id: options.admin.id, username: options.admin.username };
      }
    }
    return result;
  }

  private statusPage(page: number, pageSize: number, totalItems: number) {
    return {
      items: [] as Array<SafeApplication & Record<string, unknown>>,
      page,
      page_size: pageSize,
      total_items: totalItems,
      total_pages: totalItems ? Math.ceil(totalItems / pageSize) : 0,
    };
  }

  async reconcile(serviceCode: string, idempotencyKey: string) {
    const key = idempotencyKey.trim();
    if (!key) {
      throw new HttpException({ detail: "idempotency_key wajib diisi" }, HttpStatus.BAD_REQUEST);
    }
    const application = await this.applications.findOneBy({ idempotencyKey: key });
    if (!application || application.serviceCode !== serviceCode) {
      return { found: false, status: "unknown", ticket_number: null };
    }
    return {
      found: true,
      status: application.status,
      ticket_number: application.ticketNumber,
    };
  }

  async lookupStatus(body: StatusRequestDto) {
    const ticket = body.ticket_number?.trim() ?? "";
    const nik = body.nik?.trim() ?? "";
    const hasTicket = ticket.length > 0;
    const hasNik = nik.length > 0;
    if (hasTicket === hasNik) {
      throw validationError([
        {
          type: "value_error",
          loc: ["body"],
          msg: "Provide exactly one of ticket_number or nik",
        },
      ]);
    }
    if (hasTicket && (body.page !== undefined || body.page_size !== undefined)) {
      throw validationError([
        {
          type: "value_error",
          loc: ["body"],
          msg: "Pagination is only supported for NIK lookups",
        },
      ]);
    }

    if (hasTicket) {
      const application = await this.applications.findOneBy({
        ticketNumber: ticket.toUpperCase(),
      });
      const page = this.statusPage(1, 1, application ? 1 : 0);
      if (application) {
        page.items = [await this.safeApplication(application)];
      }
      return page;
    }

    const page = body.page ?? 1;
    const pageSize = body.page_size ?? 5;
    const [applications, total] = await this.applications.findAndCount({
      where: { nik },
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const result = this.statusPage(page, pageSize, total);
    result.items = await Promise.all(
      applications.map((application) => this.safeApplication(application)),
    );
    return result;
  }

  async summary() {
    const applications = await this.applications.find({ select: { status: true } });
    const counts: Record<string, number> = {
      submitted: 0,
      under_review: 0,
      approved: 0,
      rejected: 0,
    };
    for (const application of applications) {
      counts[application.status] = (counts[application.status] ?? 0) + 1;
    }
    return {
      total: applications.length,
      queued: counts["submitted"],
      under_review: counts["under_review"],
      approved: counts["approved"],
      rejected: counts["rejected"],
    };
  }

  async listAdmin(query: AdminApplicationsQueryDto) {
    let applications = await this.applications.find({ order: { updatedAt: "DESC" } });
    if (query.status) {
      const allowed = new Set(
        query.status
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      );
      applications = applications.filter((application) => allowed.has(application.status));
    }
    if (query.service_code) {
      applications = applications.filter(
        (application) => application.serviceCode === query.service_code,
      );
    }
    if (query.search?.trim()) {
      const needle = query.search.trim().toLowerCase();
      applications = applications.filter((application) => {
        const payload = parsePayload(application.payloadJson);
        return (
          application.ticketNumber.toLowerCase().includes(needle) ||
          safeApplicantName(payload).toLowerCase().includes(needle)
        );
      });
    }
    const total = applications.length;
    const start = (query.page - 1) * query.page_size;
    const items = await Promise.all(
      applications.slice(start, start + query.page_size).map(async (application) => {
        const view = await this.safeApplication(application);
        return {
          ticket_number: view.ticket_number,
          service_code: view.service_code,
          applicant: view.applicant,
          status: view.status,
          created_at: view.created_at,
          updated_at: view.updated_at,
        };
      }),
    );
    return { items, total, page: query.page, page_size: query.page_size };
  }

  async detail(ticketNumber: string, admin?: Pick<AdminUserEntity, "id" | "username">) {
    const application = await this.applications.findOneBy({
      ticketNumber: ticketNumber.trim().toUpperCase(),
    });
    if (!application) {
      throw new HttpException({ detail: "Permohonan tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    return this.safeApplication(application, { detail: true, admin });
  }

  async document(ticketNumber: string, documentId: string) {
    const application = await this.applications.findOneBy({
      ticketNumber: ticketNumber.trim().toUpperCase(),
    });
    if (!application) {
      throw new HttpException({ detail: "Berkas tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    const stored = parseStoredDocuments(application.documentsJson);
    const document = stored.find((candidate) => candidate.document_id === documentId);
    if (!document) {
      throw new HttpException({ detail: "Berkas tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    const path = this.documents.pathFor(document);
    if (!path || !existsSync(path)) {
      throw new HttpException({ detail: "Berkas tidak ditemukan" }, HttpStatus.NOT_FOUND);
    }
    return {
      path,
      filename: document.filename || "lampiran",
      mimeType: document.mime_type || "application/octet-stream",
    };
  }

  async decide(ticketNumber: string, status: string, reasonValue: string, admin: AdminUserEntity) {
    const reason = reasonValue.trim();
    if (reason.length < 3) {
      throw validationError({ reason: "Alasan wajib diisi" });
    }
    const application = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ApplicationEntity);
      const current = await repository.findOneBy({
        ticketNumber: ticketNumber.trim().toUpperCase(),
      });
      if (!current) {
        throw new HttpException({ detail: "Permohonan tidak ditemukan" }, HttpStatus.NOT_FOUND);
      }
      const allowed = new Map<string, Set<string>>([
        ["submitted", new Set(["under_review"])],
        ["under_review", new Set(["approved", "rejected"])],
      ]);
      if (!allowed.get(current.status)?.has(status)) {
        throw new HttpException(
          { detail: "Perubahan status tidak diperbolehkan" },
          HttpStatus.CONFLICT,
        );
      }
      current.status = status;
      current.updatedAt = nowUtcDatabaseString();
      await manager.save(ApplicationEntity, current);
      await manager.insert(ApplicationEventEntity, {
        id: randomUUID(),
        applicationId: current.id,
        status,
        reason,
        actorAdminId: admin.id,
        createdAt: nowUtcDatabaseString(),
      });
      return current;
    });
    return this.safeApplication(application, { detail: true, admin });
  }
}
