import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { stat } from "node:fs/promises";
import { HttpException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";
import type {
  AdminDecisionDto,
  DraftRequestDto,
  StatusRequestDto,
} from "../integration/integration.dto";
import { serviceDefinition, validateDraft } from "../integration/catalog";
import { AdminUser, Application, ApplicationEvent } from "../database/entities";
import {
  DocumentsService,
  DocumentInputError,
  type StoredDocument,
} from "../documents/documents.service";

interface SafeEvent {
  status: string;
  reason: string;
  created_at: string;
  actor_admin_id?: string | null | undefined;
}

export interface SafeApplication {
  ticket_number: string;
  service_code: string;
  status: string;
  applicant: string;
  created_at: string;
  updated_at: string;
  events: SafeEvent[];
  payload?: Record<string, unknown> | undefined;
  documents?: Array<Record<string, unknown>> | undefined;
  admin_context?: { id: string; username: string } | undefined;
}

export interface StatusPage {
  items: SafeApplication[];
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
}

export interface AdminApplicationPage {
  items: Array<{
    ticket_number: string;
    service_code: string;
    applicant: string;
    status: string;
    created_at: string;
    updated_at: string;
  }>;
  total: number;
  page: number;
  page_size: number;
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

export function parseStoredDocuments(raw: string): StoredDocument[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const items = z.array(z.unknown()).safeParse(parsed);
    if (!items.success) return [];
    const documents: StoredDocument[] = [];
    for (const item of items.data) {
      const result = storedDocumentSchema.safeParse(item);
      if (result.success) documents.push(result.data);
    }
    return documents;
  } catch {
    return [];
  }
}

function canonicalJson(value: unknown): string {
  const sortValue = (candidate: unknown): unknown => {
    if (Array.isArray(candidate)) return candidate.map(sortValue);
    if (candidate !== null && typeof candidate === "object") {
      const record = recordOf(candidate);
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, sortValue(record[key])]),
      );
    }
    return candidate;
  };
  return JSON.stringify(sortValue(value)).replace(/[^\x00-\x7F]/g, (character) => {
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}

function sameRequestHash(stored: string, expected: string): boolean {
  const storedBytes = Buffer.from(stored, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return storedBytes.length === expectedBytes.length && timingSafeEqual(storedBytes, expectedBytes);
}

function requestHash(serviceCode: string, body: DraftRequestDto): string {
  const documents = body.documents.map((document) => ({
    field_key: document.field_key,
    filename: document.filename,
    mime_type: document.mime_type,
    size_bytes: document.size_bytes,
    data: document.data ?? null,
    sha256: document.sha256 ?? null,
  }));
  return createHash("sha256")
    .update(
      canonicalJson({
        service_code: serviceCode,
        payload: body.payload,
        documents,
      }),
    )
    .digest("hex");
}

function safeName(payload: Record<string, unknown>): string {
  const name = typeof payload["full_name"] === "string" ? payload["full_name"] : "Warga";
  return name ? `${name.slice(0, 1)}***` : "Warga";
}

function parsePayload(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? recordOf(parsed)
      : {};
  } catch {
    return {};
  }
}

function iso(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString();
}

function eventPayload(event: ApplicationEvent, includeActor = false): SafeEvent {
  return {
    status: event.status,
    reason: event.reason,
    created_at: iso(event.createdAt),
    ...(includeActor ? { actor_admin_id: event.actorAdminId } : {}),
  };
}

function safeApplication(
  application: Application,
  events: ApplicationEvent[],
  options: { detail?: boolean | undefined; admin?: AdminUser | undefined } = {},
): SafeApplication {
  const payload = parsePayload(application.payloadJson);
  const result: SafeApplication = {
    ticket_number: application.ticketNumber,
    service_code: application.serviceCode,
    status: application.status,
    applicant: safeName(payload),
    created_at: iso(application.createdAt),
    updated_at: iso(application.updatedAt),
    events: events.map((event) => eventPayload(event, options.detail === true)),
  };
  if (options.detail) {
    result.payload = payload;
    result.documents = parseStoredDocuments(application.documentsJson).map((document) => ({
      field_key: document["field_key"],
      filename: document["filename"],
      mime_type: document["mime_type"],
      size_bytes: document["size_bytes"],
      ...(document["document_id"] ? { document_id: document["document_id"] } : {}),
    }));
    if (options.admin) {
      result.admin_context = {
        id: options.admin.id,
        username: options.admin.username,
      };
    }
  }
  return result;
}

@Injectable()
export class ApplicationsService {
  constructor(
    @InjectRepository(Application)
    private readonly applications: Repository<Application>,
    @InjectRepository(ApplicationEvent)
    private readonly events: Repository<ApplicationEvent>,
    private readonly dataSource: DataSource,
    private readonly documents: DocumentsService,
  ) {}

  async createApplication(
    serviceCode: string,
    body: DraftRequestDto,
    idempotencyKey: string,
  ): Promise<{ status: "submitted" | "duplicate"; ticket_number: string }> {
    if (!serviceDefinition(serviceCode)) {
      throw new HttpException("Layanan tidak ditemukan", 404);
    }
    const key = idempotencyKey.trim();
    if (!key || key.length > 100) {
      throw new HttpException("Idempotency-Key wajib diisi", 400);
    }

    const hash = requestHash(serviceCode, body);
    const existing = await this.applications.findOne({
      where: { idempotencyKey: key },
    });
    if (existing) {
      if (!sameRequestHash(existing.requestHash, hash)) {
        throw new HttpException("Idempotency-Key sudah dipakai untuk payload lain", 409);
      }
      return { status: "duplicate", ticket_number: existing.ticketNumber };
    }

    const validation = validateDraft(serviceCode, {
      payload: body.payload,
      documents: body.documents,
    });
    if (!validation.valid) throw new HttpException(validation, 422);

    const application = new Application();
    application.ticketNumber = `DKP-${String(new Date().getUTCFullYear())}-${randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;
    application.serviceCode = serviceCode;
    const rawNik = body.payload["nik"];
    application.nik =
      typeof rawNik === "string" && rawNik.trim().length === 16 && /^\d+$/.test(rawNik.trim())
        ? rawNik.trim()
        : null;
    application.requestHash = hash;
    application.idempotencyKey = key;
    application.payloadJson = JSON.stringify(body.payload);
    application.documentsJson = "[]";

    let stored: StoredDocument[] = [];
    try {
      stored = await this.documents.persist(application.id, body.documents);
      application.documentsJson = JSON.stringify(stored);
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(Application, application);
        const event = new ApplicationEvent();
        event.applicationId = application.id;
        event.status = "submitted";
        event.reason = "Pengajuan diterima";
        await manager.insert(ApplicationEvent, event);
      });
    } catch (error) {
      await this.documents.remove(stored);
      if (error instanceof DocumentInputError) {
        throw new HttpException("Berkas tidak valid", 422);
      }
      throw error;
    }
    return { status: "submitted", ticket_number: application.ticketNumber };
  }

  async reconcile(serviceCode: string, idempotencyKey: string) {
    const key = idempotencyKey.trim();
    if (!key) throw new HttpException("idempotency_key wajib diisi", 400);
    const application = await this.applications.findOne({
      where: { idempotencyKey: key },
    });
    if (!application || application.serviceCode !== serviceCode) {
      return { found: false, status: "unknown", ticket_number: null };
    }
    return {
      found: true,
      status: application.status,
      ticket_number: application.ticketNumber,
    };
  }

  async lookupStatus(body: StatusRequestDto): Promise<StatusPage> {
    const hasTicket = Boolean(body.ticket_number);
    const hasNik = Boolean(body.nik);
    if (hasTicket === hasNik) {
      throw new HttpException("Provide exactly one of ticket_number or nik", 422);
    }
    if (hasTicket && (body.page !== undefined || body.page_size !== undefined)) {
      throw new HttpException("Pagination is only supported for NIK lookups", 422);
    }

    if (body.ticket_number) {
      const application = await this.applications.findOne({
        where: { ticketNumber: body.ticket_number.trim().toUpperCase() },
      });
      if (!application) {
        return {
          items: [],
          page: 1,
          page_size: 1,
          total_items: 0,
          total_pages: 0,
        };
      }
      return {
        items: [safeApplication(application, await this.applicationEvents(application.id))],
        page: 1,
        page_size: 1,
        total_items: 1,
        total_pages: 1,
      };
    }

    const page = body.page ?? 1;
    const pageSize = body.page_size ?? 5;
    const nik = (body.nik ?? "").trim();
    const [applications, total] = await this.applications.findAndCount({
      where: { nik },
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const items: SafeApplication[] = [];
    for (const application of applications) {
      items.push(safeApplication(application, await this.applicationEvents(application.id)));
    }
    return {
      items,
      page,
      page_size: pageSize,
      total_items: total,
      total_pages: total > 0 ? Math.ceil(total / pageSize) : 0,
    };
  }

  async summary(): Promise<Record<string, number>> {
    const applications = await this.applications.find();
    const counts = { submitted: 0, under_review: 0, approved: 0, rejected: 0 };
    for (const application of applications) {
      const status = application.status;
      if (
        status === "submitted" ||
        status === "under_review" ||
        status === "approved" ||
        status === "rejected"
      ) {
        counts[status] += 1;
      }
    }
    return {
      total: applications.length,
      queued: counts.submitted,
      under_review: counts.under_review,
      approved: counts.approved,
      rejected: counts.rejected,
    };
  }

  async list(params: {
    status?: string | undefined;
    serviceCode?: string | undefined;
    search?: string | undefined;
    page: number;
    pageSize: number;
  }): Promise<AdminApplicationPage> {
    const statuses = (params.status ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const query = this.applications.createQueryBuilder("application");
    if (statuses.length > 0) {
      query.andWhere("application.status IN (:...statuses)", { statuses });
    }
    if (params.serviceCode) {
      query.andWhere({ serviceCode: params.serviceCode });
    }
    query.orderBy("application.updatedAt", "DESC");
    let applications = await query.getMany();
    if (params.search && params.search.trim()) {
      const needle = params.search.trim().toLowerCase();
      applications = applications.filter((application) => {
        const payload = parsePayload(application.payloadJson);
        return (
          application.ticketNumber.toLowerCase().includes(needle) ||
          safeName(payload).toLowerCase().includes(needle)
        );
      });
    }
    const total = applications.length;
    const start = (params.page - 1) * params.pageSize;
    const items = applications.slice(start, start + params.pageSize).map((application) => {
      const payload = parsePayload(application.payloadJson);
      return {
        ticket_number: application.ticketNumber,
        service_code: application.serviceCode,
        applicant: safeName(payload),
        status: application.status,
        created_at: iso(application.createdAt),
        updated_at: iso(application.updatedAt),
      };
    });
    return { items, total, page: params.page, page_size: params.pageSize };
  }

  async detail(ticketNumber: string, admin: AdminUser): Promise<SafeApplication> {
    const application = await this.applications.findOne({
      where: { ticketNumber: ticketNumber.trim().toUpperCase() },
    });
    if (!application) throw new HttpException("Permohonan tidak ditemukan", 404);
    return safeApplication(application, await this.applicationEvents(application.id), {
      detail: true,
      admin,
    });
  }

  async findDocument(
    ticketNumber: string,
    documentId: string,
  ): Promise<{ path: string; filename: string; mimeType: string }> {
    const application = await this.applications.findOne({
      where: { ticketNumber: ticketNumber.trim().toUpperCase() },
    });
    if (!application) throw new HttpException("Berkas tidak ditemukan", 404);
    const documents = parseStoredDocuments(application.documentsJson);
    const document = documents.find((candidate) => candidate.document_id === documentId);
    if (!document) throw new HttpException("Berkas tidak ditemukan", 404);
    const path = this.documents.resolveDocument(document);
    if (!path) throw new HttpException("Berkas tidak ditemukan", 404);
    try {
      if (!(await stat(path)).isFile()) throw new Error("not a file");
    } catch {
      throw new HttpException("Berkas tidak ditemukan", 404);
    }
    return {
      path,
      filename: document.filename || "lampiran",
      mimeType: document.mime_type || "application/octet-stream",
    };
  }

  async decide(
    ticketNumber: string,
    decision: AdminDecisionDto,
    admin: AdminUser,
  ): Promise<SafeApplication> {
    const reason = decision.reason.trim();
    if (reason.length < 3) {
      throw new HttpException({ reason: "Alasan wajib diisi" }, 422);
    }
    const ticket = ticketNumber.trim().toUpperCase();
    const allowed = new Map<string, string[]>([
      ["submitted", ["under_review"]],
      ["under_review", ["approved", "rejected"]],
    ]);
    const updated = await this.dataSource.transaction(async (manager) => {
      const application = await manager.findOne(Application, {
        where: { ticketNumber: ticket },
      });
      if (!application) throw new HttpException("Permohonan tidak ditemukan", 404);
      if (!allowed.get(application.status)?.includes(decision.status)) {
        throw new HttpException("Perubahan status tidak diperbolehkan", 409);
      }
      application.status = decision.status;
      application.updatedAt = new Date();
      await manager.save(application);
      const event = new ApplicationEvent();
      event.applicationId = application.id;
      event.status = decision.status;
      event.reason = reason;
      event.actorAdminId = admin.id;
      await manager.save(event);
      const events = await this.applicationEventsIn(manager, application.id);
      return safeApplication(application, events, { detail: true, admin });
    });
    return updated;
  }

  private applicationEvents(applicationId: string): Promise<ApplicationEvent[]> {
    return this.events.find({
      where: { applicationId },
      order: { createdAt: "ASC", id: "ASC" },
    });
  }

  private applicationEventsIn(
    manager: DataSource["manager"],
    applicationId: string,
  ): Promise<ApplicationEvent[]> {
    return manager.find(ApplicationEvent, {
      where: { applicationId },
      order: { createdAt: "ASC", id: "ASC" },
    });
  }

  get documentStorageDir(): string {
    return this.documents.root;
  }
}
