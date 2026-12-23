import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { z } from "zod";
import { AppError } from "../common/errors";
import { effectivePage, numberedPage, numberedPageOffset } from "../common/pagination";
import { StorageService } from "../storage/storage.service";
import { exportSkillPackage } from "./exporter";
import { sha256 } from "./checksum";
import {
  createManualOpenAiYaml,
  createSkillMarkdownFromProjection,
  normalizeSkillName,
  parseSkillMarkdown,
  projectCompatibleSkillMarkdown,
  projectSkillMarkdown,
} from "./skill-md";
import { SkillPackageError } from "./errors";
import { validatePackageFilesWithBytes } from "./validator";
import type {
  SkillCommitResult,
  SkillEditorState,
  SkillPackageSource,
  SkillPublicationStatus,
  SkillSummary,
  SkillValidationResult,
} from "./types";

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

export type SkillScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

type SkillRow = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  agent_id: string;
  institution_id: string | null;
  owner_scope: "platform" | "institution";
  publication_status: SkillPublicationStatus;
  archived_at: string | null;
  package_id: string | null;
  package_revision_id: string | null;
  lock_version: number;
  updated_at: string;
  created_at: string;
  institution_slug: string | null;
  institution_name: string | null;
  institution_status: "active" | "inactive" | null;
};

type RevisionRow = {
  id: string;
  package_id: string;
  source: SkillPackageSource;
  spec_flavor: "openai" | "anthropic" | "generic" | null;
  validation_status: "valid" | "warning" | "invalid" | "pending";
  warnings: SkillValidationResult["warnings"];
  root_checksum: string;
};

type FileRow = {
  id: string;
  path: string;
  storage_key: string;
  mime_type: string;
  byte_size: string | number;
  checksum: string;
  is_text: boolean;
};

const skillFileSchema = z.object({
  id: z.uuid().optional(),
  path: z.string().min(1).max(1024),
  mimeType: z.string().min(1).max(255).optional(),
  byteSize: z.number().int().min(0).optional(),
  checksum: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  isText: z.boolean(),
  text: z.string().nullable().optional(),
  contentBase64: z.string().optional(),
});

const saveSkillSchema = z.object({
  skillId: z.uuid().nullable().optional(),
  expectedLockVersion: z.number().int().nonnegative(),
  source: z.enum(["manual", "ai", "import", "duplicate", "evaluation", "migration"]),
  ownerInstitutionId: z.uuid().nullable().optional(),
  files: z.array(skillFileSchema).min(1).max(500),
});

const duplicateSkillSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  expectedLockVersion: z.number().int().nonnegative().optional(),
});

type SaveSkillInput = z.infer<typeof saveSkillSchema>;

function parseValidationStatus(
  status: RevisionRow["validation_status"],
): SkillValidationResult["status"] {
  return status === "valid" || status === "invalid"
    ? status
    : status === "warning"
      ? "warning"
      : "valid";
}

@Injectable()
export class SkillsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private assertLocalWritesRetired(): void {
    throw new AppError(410, "SKILL_MANAGEMENT_RETIRED");
  }

  private assertScopeAccess(row: SkillRow, scope: SkillScope): void {
    if (scope.portal === "platform") {
      if (scope.institutionId !== null) {
        throw new AppError(403, "PLATFORM_ADMIN_REQUIRED");
      }
      return;
    }
    if (row.owner_scope !== "institution" || row.institution_id !== scope.institutionId) {
      throw new AppError(404, "SKILL_NOT_FOUND");
    }
  }

  private async loadSkill(skillId: string, scope: SkillScope): Promise<SkillRow> {
    const rows = await this.dataSource.query<SkillRow[]>(
      `select s.id, s.name, s.description, s.instructions, s.agent_id,
              s.institution_id, s.owner_scope::text as owner_scope,
              s.publication_status::text as publication_status,
              s.archived_at, s.package_id, s.package_revision_id,
              s.lock_version, s.updated_at, s.created_at,
              i.slug::text as institution_slug, i.name as institution_name,
              i.status::text as institution_status
         from public.skills s
         left join public.institutions i on i.id = s.institution_id
        where s.id = $1
          and s.agent_id = $2
        limit 1`,
      [skillId, GLOBAL_AGENT_ID],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(404, "SKILL_NOT_FOUND");
    this.assertScopeAccess(row, scope);
    return row;
  }

  private async loadRows(
    scope: SkillScope,
    filters: {
      search?: unknown;
      status?: string | undefined;
      ownerInstitutionId?: string | null | undefined;
    },
  ): Promise<SkillRow[]>;
  private async loadRows(
    scope: SkillScope,
    filters: {
      search?: string | undefined;
      status?: string | undefined;
      ownerInstitutionId?: string | null | undefined;
    },
    pagination: { page: number; pageSize: number },
  ): Promise<{
    rows: SkillRow[];
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  }>;
  private async loadRows(
    scope: SkillScope,
    filters: {
      search?: string | undefined;
      status?: string | undefined;
      ownerInstitutionId?: string | null | undefined;
    },
    pagination?: { page: number; pageSize: number },
  ) {
    const params: unknown[] = [GLOBAL_AGENT_ID];
    const conditions = ["s.agent_id = $1"];
    if (scope.portal === "workspace") {
      params.push(scope.institutionId);
      conditions.push(
        `s.owner_scope = 'institution' and s.institution_id = $${String(params.length)}`,
      );
    } else if (filters.ownerInstitutionId) {
      params.push(filters.ownerInstitutionId);
      conditions.push(
        `s.owner_scope = 'institution' and s.institution_id = $${String(params.length)}`,
      );
    } else if (filters.ownerInstitutionId === null) {
      conditions.push(`s.owner_scope = 'platform'`);
    }
    if (typeof filters.search === "string" && filters.search.length > 0) {
      const search = filters.search.slice(0, 120).replace(/[\\%_]/g, "\\$&");
      params.push(`%${search}%`);
      conditions.push(
        `(s.name ilike $${String(params.length)} or s.description ilike $${String(params.length)})`,
      );
    }
    if (filters.status === "published" || filters.status === "unpublished") {
      params.push(filters.status);
      conditions.push(`s.publication_status = $${String(params.length)} and s.archived_at is null`);
    } else if (filters.status === "archived") {
      conditions.push(`s.archived_at is not null`);
    }
    const where = conditions.join(" and ");
    if (!pagination) {
      return this.dataSource.query<SkillRow[]>(
        `select s.id, s.name, s.description, s.instructions, s.agent_id,
                s.institution_id, s.owner_scope::text as owner_scope,
                s.publication_status::text as publication_status,
                s.archived_at, s.package_id, s.package_revision_id,
                s.lock_version, s.updated_at, s.created_at,
                i.slug::text as institution_slug, i.name as institution_name,
                i.status::text as institution_status
           from public.skills s
           left join public.institutions i on i.id = s.institution_id
          where ${where}
          order by s.archived_at nulls first, s.name, s.id
          limit 200`,
        params,
      );
    }
    const totalRows = await this.dataSource.query<Array<{ count: string }>>(
      `select count(*)::text as count
         from public.skills s
        where ${where}`,
      params,
    );
    const totalRow = totalRows.at(0);
    const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
    const page = effectivePage(pagination.page, totalItems, pagination.pageSize);
    const rows = await this.dataSource.query<SkillRow[]>(
      `select s.id, s.name, s.description, s.instructions, s.agent_id,
              s.institution_id, s.owner_scope::text as owner_scope,
              s.publication_status::text as publication_status,
              s.archived_at, s.package_id, s.package_revision_id,
              s.lock_version, s.updated_at, s.created_at,
              i.slug::text as institution_slug, i.name as institution_name,
              i.status::text as institution_status
         from public.skills s
         left join public.institutions i on i.id = s.institution_id
        where ${where}
        order by s.archived_at nulls first, s.name, s.id
        limit $${String(params.length + 1)} offset $${String(params.length + 2)}`,
      [...params, pagination.pageSize, numberedPageOffset(page, pagination.pageSize)],
    );
    return {
      rows,
      page,
      pageSize: pagination.pageSize,
      totalItems,
      totalPages: numberedPage({
        items: rows,
        page,
        pageSize: pagination.pageSize,
        totalItems,
      }).totalPages,
    };
  }

  private mapSummary(row: SkillRow): SkillSummary {
    return {
      id: row.id,
      agentId: row.agent_id,
      name: row.name,
      description: row.description,
      publicationStatus: row.publication_status,
      archivedAt: row.archived_at,
      activePackageRevisionId: row.package_revision_id ?? "",
      lockVersion: row.lock_version,
      updatedAt: row.updated_at,
      owner: {
        ownerScope: row.owner_scope,
        institutionId: row.institution_id,
        institutionSlug: row.institution_slug,
        institutionName: row.institution_name,
        institutionStatus: row.institution_status,
      },
    };
  }

  async list(
    scope: SkillScope,
    filters: {
      search?: string | undefined;
      status?: string | undefined;
      ownerInstitutionId?: string | null | undefined;
    } = {},
  ) {
    const rows = await this.loadRows(scope, filters);
    return rows.map((row) => this.mapSummary(row));
  }

  async listPage(
    scope: SkillScope,
    filters: {
      search?: string | undefined;
      status?: string | undefined;
      ownerInstitutionId?: string | null | undefined;
    },
    pagination: { page: number; pageSize: number },
  ) {
    const result = await this.loadRows(scope, filters, pagination);
    const items = result.rows.map((row) => this.mapSummary(row));
    return {
      ...numberedPage({
        items,
        page: result.page,
        pageSize: result.pageSize,
        totalItems: result.totalItems,
      }),
    };
  }

  async detail(scope: SkillScope, skillId: string) {
    const row = await this.loadSkill(skillId, scope);
    const editor = await this.loadEditorState(row);
    return { skill: this.mapSummary(row), editor };
  }

  private async loadEditorState(row: SkillRow): Promise<SkillEditorState> {
    let files: SkillEditorState["files"] = [];
    let source: SkillPackageSource = "manual";
    let validation: SkillValidationResult = {
      status: "valid",
      errors: [],
      warnings: [],
    };

    if (row.package_id && row.package_revision_id) {
      const revisions = await this.dataSource.query<RevisionRow[]>(
        `select id, package_id, source, spec_flavor, validation_status,
                warnings, root_checksum
           from public.skill_package_revisions
          where id = $1 and package_id = $2`,
        [row.package_revision_id, row.package_id],
      );
      const revision = revisions.at(0);
      if (revision) {
        source = revision.source;
        validation = {
          status: parseValidationStatus(revision.validation_status),
          errors: [],
          warnings: Array.isArray(revision.warnings) ? revision.warnings : [],
        };
        const fileRows = await this.dataSource.query<FileRow[]>(
          `select id, path, storage_key, mime_type, byte_size, checksum, is_text
             from public.skill_package_files
            where revision_id = $1
            order by path`,
          [row.package_revision_id],
        );
        files = [];
        for (const file of fileRows) {
          const bytes = await this.storage.getObjectBytes(
            this.storage.buckets.skills,
            file.storage_key,
          );
          if (bytes.byteLength !== Number(file.byte_size) || sha256(bytes) !== file.checksum) {
            throw new AppError(500, "SKILL_FILE_CHECKSUM_MISMATCH");
          }
          files.push({
            id: file.id,
            path: file.path,
            mimeType: file.mime_type,
            byteSize: Number(file.byte_size),
            checksum: file.checksum,
            isText: file.is_text,
            text: file.is_text ? bytes.toString("utf8") : null,
            stagedFileToken: null,
          });
        }
      }
    }

    if (files.length === 0) {
      const text = createSkillMarkdownFromProjection({
        name: row.name,
        description: row.description,
        instructions: row.instructions,
      });
      const bytes = new TextEncoder().encode(text);
      files.push({
        id: randomUUID(),
        path: "SKILL.md",
        mimeType: "text/markdown",
        byteSize: bytes.byteLength,
        checksum: sha256(bytes),
        isText: true,
        text,
        stagedFileToken: null,
      });
    }

    return {
      mode: row.package_id ? "edit" : "create",
      source,
      agentId: row.agent_id,
      skillId: row.id,
      packageId: row.package_id,
      packageRevisionId: row.package_revision_id,
      stagedUploadId: null,
      expectedLockVersion: row.lock_version,
      activePath: "SKILL.md",
      files,
      validation,
      dirty: false,
    };
  }

  private async resolveTargetScope(
    scope: SkillScope,
    ownerInstitutionId?: string | null,
  ): Promise<{
    ownerScope: "platform" | "institution";
    institutionId: string | null;
    institutionSlug: string | null;
  }> {
    if (scope.portal === "workspace") {
      return {
        ownerScope: "institution",
        institutionId: scope.institutionId,
        institutionSlug: scope.institutionSlug,
      };
    }
    if (!ownerInstitutionId) {
      return {
        ownerScope: "platform",
        institutionId: null,
        institutionSlug: null,
      };
    }
    const rows = await this.dataSource.query<
      Array<{ id: string; slug: string; status: "active" | "inactive" }>
    >(
      `select id, slug::text as slug, status::text as status
         from public.institutions where id = $1 limit 1`,
      [ownerInstitutionId],
    );
    const institution = rows.at(0);
    if (!institution) throw new AppError(400, "PLATFORM_OWNER_INVALID");
    if (institution.status !== "active") throw new AppError(409, "PLATFORM_OWNER_INACTIVE");
    return {
      ownerScope: "institution",
      institutionId: institution.id,
      institutionSlug: institution.slug,
    };
  }

  private decodeFiles(
    input: SaveSkillInput,
  ): Array<{ id: string; path: string; bytes: Uint8Array }> {
    return input.files.map((file) => {
      let bytes: Uint8Array;
      if (file.contentBase64 !== undefined) {
        bytes = new Uint8Array(Buffer.from(file.contentBase64, "base64"));
      } else if (file.isText) {
        bytes = new TextEncoder().encode(file.text ?? "");
      } else {
        bytes = new Uint8Array();
      }
      return { id: file.id ?? randomUUID(), path: file.path, bytes };
    });
  }

  validateFiles(body: unknown): SkillValidationResult {
    const input = saveSkillSchema
      .partial({ expectedLockVersion: true, source: true })
      .safeParse(body);
    if (!input.success) {
      return {
        status: "invalid",
        errors: input.error.issues.map((issue) => ({
          code: "INVALID_INPUT",
          message: issue.message,
          path: issue.path.length ? issue.path.join(".") : null,
        })),
        warnings: [],
      };
    }
    try {
      const validated = validatePackageFilesWithBytes(
        this.decodeFiles({
          ...requiredValue(input.data),
          expectedLockVersion: input.data.expectedLockVersion ?? 0,
          source: input.data.source ?? "manual",
        }),
      );
      return validated.package.validation;
    } catch (error) {
      return {
        status: "invalid",
        errors: [
          {
            code: error instanceof SkillPackageError ? error.code : "SKILL_PACKAGE_INVALID",
            message: error instanceof Error ? error.message : "Paket skill tidak valid.",
            path: error instanceof SkillPackageError ? error.path : null,
          },
        ],
        warnings: [],
      };
    }
  }

  async save(scope: SkillScope, body: unknown): Promise<SkillCommitResult> {
    this.assertLocalWritesRetired();
    const parsed = saveSkillSchema.safeParse(body);
    if (!parsed.success) {
      return {
        status: "validation",
        message: "Periksa input skill sebelum menyimpan.",
        validation: this.validateFiles(body),
      };
    }
    const input = parsed.data;
    const existing = input.skillId ? await this.loadSkill(input.skillId, scope) : null;
    const target = existing
      ? {
          ownerScope: existing.owner_scope,
          institutionId: existing.institution_id,
          institutionSlug: existing.institution_slug,
        }
      : await this.resolveTargetScope(scope, input.ownerInstitutionId);

    if (existing && existing.agent_id !== GLOBAL_AGENT_ID) {
      return { status: "validation", message: "Skill target tidak valid." };
    }

    const rawFiles = this.decodeFiles(input);
    let validated: ReturnType<typeof validatePackageFilesWithBytes>;
    try {
      validated = validatePackageFilesWithBytes(rawFiles);
    } catch (error) {
      return {
        status: "validation",
        message: error instanceof Error ? error.message : "Paket skill tidak valid.",
        validation: this.validateFiles(body),
      };
    }

    const skillFile = validated.package.files.find((file) => file.path === "SKILL.md");
    if (!skillFile) {
      return {
        status: "validation",
        message: "Paket wajib memiliki SKILL.md.",
      };
    }
    let projection: ReturnType<typeof projectSkillMarkdown>;
    try {
      projection =
        input.source === "import" || input.source === "migration"
          ? projectCompatibleSkillMarkdown(skillFile.text ?? "")
          : projectSkillMarkdown(skillFile.text ?? "");
    } catch (error) {
      return {
        status: "validation",
        message: error instanceof Error ? error.message : "SKILL.md tidak valid.",
      };
    }

    const skillId = input.skillId ?? randomUUID();
    const revisionId = randomUUID();
    const uploadedKeys: string[] = [];
    const manifest: Array<{
      path: string;
      storage_key: string;
      mime_type: string;
      byte_size: number;
      checksum: string;
      is_text: boolean;
    }> = [];
    const checksumToKey = new Map<string, string>();

    try {
      for (const file of validated.package.files) {
        let storageKey = checksumToKey.get(file.checksum);
        if (!storageKey) {
          const prefix = target.ownerScope === "platform" ? "platform" : target.institutionId;
          if (!prefix) throw new Error("SKILL_STORAGE_PREFIX_MISSING");
          const fileBytes = validated.bytesByPath.get(file.path);
          if (!fileBytes) throw new Error("SKILL_FILE_BYTES_MISSING");
          storageKey = `${prefix}/${skillId}/${revisionId}/${file.checksum}`;
          await this.storage.putObject({
            bucket: this.storage.buckets.skills,
            key: storageKey,
            body: Buffer.from(fileBytes),
            contentType: file.mimeType,
          });
          uploadedKeys.push(storageKey);
          checksumToKey.set(file.checksum, storageKey);
        }
        manifest.push({
          path: file.path,
          storage_key: storageKey,
          mime_type: file.mimeType,
          byte_size: file.byteSize,
          checksum: file.checksum,
          is_text: file.isText,
        });
      }

      const rows = await this.dataSource.query<Array<{ result: Record<string, unknown> }>>(
        `select public.commit_skill_revision(
           $1::uuid, $2::text, $3::uuid, $4::text,
           $5::uuid, $6::uuid, $7::integer, $8::text, $9::text, $10::text,
           $11::text, $12::text, $13::jsonb, $14::text, $15::text, $16::jsonb, $17::text
         ) as result`,
        [
          scope.actorId,
          scope.portal,
          target.institutionId,
          target.institutionSlug,
          GLOBAL_AGENT_ID,
          input.skillId ?? null,
          input.expectedLockVersion,
          projection.name,
          projection.description,
          projection.instructions,
          input.source,
          validated.package.rootChecksum,
          JSON.stringify(manifest),
          validated.package.specFlavor,
          validated.package.validation.status,
          JSON.stringify(validated.package.validation.warnings),
          null,
        ],
      );
      const receipt = rows.at(0)?.result;
      if (!receipt) throw new Error("SKILL_REVISION_RECEIPT_MISSING");
      const { skill_id, package_id, package_revision_id, lock_version } = receipt;
      return {
        status: "success",
        skillId: String(skill_id),
        packageId: String(package_id),
        revisionId: String(package_revision_id),
        lockVersion: Number(lock_version),
        rootChecksum: validated.package.rootChecksum,
      };
    } catch (error) {
      for (const key of uploadedKeys) {
        try {
          await this.storage.deleteObject(this.storage.buckets.skills, key);
        } catch {}
      }
      const message = error instanceof Error ? error.message : "";
      if (message.includes("EDIT_CONFLICT") || message.includes("40001")) {
        return {
          status: "conflict",
          message: "Skill telah diubah oleh pengguna lain.",
        };
      }
      if (message.includes("SKILL_NOT_FOUND")) {
        return { status: "unavailable", message: "Skill tidak ditemukan." };
      }
      if (message.includes("MANAGEMENT_OWNER_UNAUTHORIZED")) {
        return {
          status: "unavailable",
          message: "Skill tidak dapat disimpan.",
        };
      }
      return { status: "unavailable", message: "Layanan tidak tersedia." };
    }
  }

  async duplicate(scope: SkillScope, skillId: string, body: unknown): Promise<SkillCommitResult> {
    this.assertLocalWritesRetired();
    const parsed = duplicateSkillSchema.safeParse(body);
    if (!parsed.success) return { status: "validation", message: "Nama Skill tidak valid." };
    const source = await this.loadSkill(skillId, scope);
    const editor = await this.loadEditorState(source);
    const name = parsed.data.name?.trim() || `${source.name} salinan`;

    const files: Array<{ id: string; path: string; bytes: Uint8Array }> = [];
    for (const file of editor.files) {
      if (file.path === "agents/openai.yaml") continue;
      if (file.path === "SKILL.md" && file.text !== null) {
        const doc = parseSkillMarkdown(file.text);
        const rewritten = `---\nname: ${normalizeSkillName(name)}\ndescription: ${source.description}\n---\n${doc.body}`;
        files.push({
          id: randomUUID(),
          path: file.path,
          bytes: new TextEncoder().encode(rewritten),
        });
      } else if (file.isText && file.text !== null) {
        files.push({
          id: randomUUID(),
          path: file.path,
          bytes: new TextEncoder().encode(file.text),
        });
      } else {
        const fileRow = await this.dataSource.query<FileRow[]>(
          `select id, path, storage_key, mime_type, byte_size, checksum, is_text
             from public.skill_package_files where id = $1 limit 1`,
          [file.id],
        );
        if (!fileRow[0]) continue;
        const bytes = await this.storage.getObjectBytes(
          this.storage.buckets.skills,
          fileRow[0].storage_key,
        );
        files.push({ id: randomUUID(), path: file.path, bytes });
      }
    }
    files.push({
      id: randomUUID(),
      path: "agents/openai.yaml",
      bytes: new TextEncoder().encode(createManualOpenAiYaml(name)),
    });

    return this.save(scope, {
      skillId: null,
      expectedLockVersion: 0,
      source: "duplicate",
      ownerInstitutionId: scope.portal === "platform" ? null : scope.institutionId,
      files: files.map((file) => ({
        id: file.id,
        path: file.path,
        isText: true,
        contentBase64: Buffer.from(file.bytes).toString("base64"),
      })),
    });
  }

  async hardDelete(scope: SkillScope, skillId: string, expectedLockVersion: number) {
    this.assertLocalWritesRetired();
    const row = await this.loadSkill(skillId, scope);
    try {
      const rows = await this.dataSource.query<Array<{ result: Record<string, unknown> }>>(
        `select public.hard_delete_skill($1::uuid, $2::uuid, $3::integer) as result`,
        [scope.actorId, skillId, expectedLockVersion],
      );
      const receipt = rows.at(0)?.result;
      if (!receipt) throw new AppError(500, "SKILL_DELETE_FAILED");
      const objectKeys = Array.isArray(receipt["object_keys"])
        ? (receipt["object_keys"] as unknown[]).filter(
            (key): key is string => typeof key === "string",
          )
        : [];
      for (const key of new Set(objectKeys)) {
        try {
          await this.storage.deleteObject(this.storage.buckets.skills, key);
        } catch {}
      }
      if (typeof receipt["cleanup_job_id"] === "string") {
        await this.dataSource.query(
          `update public.skill_package_cleanup_jobs
              set completed_at = now()
            where id = $1`,
          [receipt["cleanup_job_id"]],
        );
      }
      return { skillId: row.id, deleted: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("EDIT_CONFLICT")) throw new AppError(409, "EDIT_CONFLICT");
      if (message.includes("SKILL_NOT_FOUND")) throw new AppError(404, "SKILL_NOT_FOUND");
      throw error;
    }
  }

  async downloadArchive(scope: SkillScope, skillId: string) {
    const row = await this.loadSkill(skillId, scope);
    const editor = await this.loadEditorState(row);
    const bytesByPath = new Map<string, Uint8Array>();
    for (const file of editor.files) {
      if (file.text !== null) {
        bytesByPath.set(file.path, new TextEncoder().encode(file.text));
      } else {
        const fileRows = await this.dataSource.query<FileRow[]>(
          `select id, path, storage_key, mime_type, byte_size, checksum, is_text
             from public.skill_package_files where id = $1 limit 1`,
          [file.id],
        );
        if (!fileRows[0]) throw new AppError(404, "SKILL_FILE_NOT_FOUND");
        bytesByPath.set(
          file.path,
          await this.storage.getObjectBytes(this.storage.buckets.skills, fileRows[0].storage_key),
        );
      }
    }
    const safeName = normalizeSkillName(row.name);
    const result = await exportSkillPackage(safeName, editor.files, (file) => {
      const bytes = bytesByPath.get(file.path);
      if (!bytes) throw new AppError(404, "SKILL_FILE_NOT_FOUND");
      return Promise.resolve(bytes);
    });
    return {
      bytes: result.bytes,
      filename: result.filename,
      contentType: result.contentType,
    };
  }

  async readFile(scope: SkillScope, skillId: string, fileId: string) {
    const row = await this.loadSkill(skillId, scope);
    const fileRows = await this.dataSource.query<FileRow[]>(
      `select f.id, f.path, f.storage_key, f.mime_type, f.byte_size, f.checksum, f.is_text
         from public.skill_package_files f
         join public.skill_package_revisions r on r.id = f.revision_id
        where f.id = $1 and r.package_id = $2
        limit 1`,
      [fileId, row.package_id],
    );
    const file = fileRows.at(0);
    if (!file) throw new AppError(404, "SKILL_FILE_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(this.storage.buckets.skills, file.storage_key);
    if (bytes.byteLength !== Number(file.byte_size) || sha256(bytes) !== file.checksum) {
      throw new AppError(500, "SKILL_FILE_CHECKSUM_MISMATCH");
    }
    return { bytes, filename: file.path, contentType: file.mime_type };
  }

  async archive(scope: SkillScope, skillId: string, expectedLockVersion: number) {
    return this.lifecycle("public.archive_skill", scope, skillId, expectedLockVersion);
  }

  async restore(scope: SkillScope, skillId: string, expectedLockVersion: number) {
    return this.lifecycle("public.restore_skill", scope, skillId, expectedLockVersion);
  }

  async publish(
    scope: SkillScope,
    skillId: string,
    expectedLockVersion: number,
    status: "published" | "unpublished",
  ) {
    this.assertLocalWritesRetired();
    await this.loadSkill(skillId, scope);
    try {
      const rows = await this.dataSource.query<Array<{ result: Record<string, unknown> | null }>>(
        `select public.set_skill_publication($1::uuid, $2::uuid, $3, $4::public.skill_publication_status) as result`,
        [scope.actorId, skillId, expectedLockVersion, status],
      );
      return rows.at(0)?.result ?? { ok: true };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  private async lifecycle(
    fn: string,
    scope: SkillScope,
    skillId: string,
    expectedLockVersion: number,
  ) {
    this.assertLocalWritesRetired();
    await this.loadSkill(skillId, scope);
    try {
      const rows = await this.dataSource.query<Array<{ result: Record<string, unknown> | null }>>(
        `select ${fn}($1::uuid, $2::uuid, $3) as result`,
        [scope.actorId, skillId, expectedLockVersion],
      );
      return rows.at(0)?.result ?? { ok: true };
    } catch (error) {
      throw this.mapError(error);
    }
  }

  private mapError(error: unknown): AppError {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("SKILL_NOT_FOUND")) return new AppError(404, "SKILL_NOT_FOUND");
    if (message.includes("EDIT_CONFLICT")) return new AppError(409, "EDIT_CONFLICT");
    if (message.includes("ARCHIVED")) return new AppError(409, "SKILL_ARCHIVED");
    return new AppError(500, "SKILL_OPERATION_FAILED");
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
