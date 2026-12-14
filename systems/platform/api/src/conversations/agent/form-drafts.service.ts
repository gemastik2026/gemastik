import { randomUUID } from "node:crypto";
import { Agent, run } from "@openai/agents";
import { InjectDataSource } from "@nestjs/typeorm";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import type { AppConfig } from "../../config/configuration";
import { AppError } from "../../common/errors";
import { StorageService } from "../../storage/storage.service";
import { decryptAttachmentObject } from "../../attachments/crypto";
import { PARSEABLE_DOCUMENT_MIMES } from "../../attachments/attachments.service";
import { readUiResource } from "../../mcp/mcp.gateway";
import { AgentMcpLoader, restrictConnectionTools, type AgentMcpTool } from "./agent-mcp";
import { AgentOperationsService, checksum } from "./ppid-operations.service";
import { ServiceRegistryService } from "./service-registry.service";
import { SkillRuntimeLoader } from "./skill-runtime";
import { documentPolicyIssues, type ReviewMetadata } from "./service-contract";
import { ensureAgentsSdkBootstrap, govAgentModelInstance } from "./sdk-bootstrap";
import {
  FORM_META,
  formDefinitionForTool,
  type FormDefinition,
  type FormFieldDefinition,
} from "./form-contract";

type DraftRow = {
  id: string;
  conversation_id: string;
  binding_hash: string;
  skill_id: string;
  skill_revision_id: string;
  connection_id: string | null;
  activation_version: number;
  operation: string;
  form_metadata: Record<string, unknown>;
  definition: FormDefinition;
  status: "active" | "submitted" | "closed" | "expired";
  revision: number;
  operation_id: string | null;
  frozen_at: Date | null;
  expires_at: Date;
  updated_at: Date;
};

type FieldRow = { field_key: string; value: unknown };
type DocumentRow = {
  field_key: string;
  attachment_id: string;
  checksum: string;
  display_name: string;
  detected_mime: string | null;
  byte_size: string | number;
  attachment_state: string | null;
  attachment_expires_at: Date | null;
};

type FormAttachmentInput = {
  fieldKey: string;
  attachmentId: string | null;
};

type FormChangeInput = { fieldKey: string; value: unknown };

export type RejectedChange = {
  fieldKey: string;
  code: string;
  message: string;
};

export type FormChangeValidation =
  | { ok: true; change: { fieldKey: string; value: unknown } }
  | { ok: false; rejected: RejectedChange };

/**
 * Validate one field exactly like the manual PATCH route. The AI path passes
 * `checkAiWritable` so institution opt-outs and read-only fields are rejected
 * per field without discarding the rest of the group.
 */
export function validateFormChange(
  field: FormFieldDefinition | undefined,
  fieldKey: string,
  value: unknown,
  options: { checkAiWritable: boolean },
): FormChangeValidation {
  if (!field) {
    return {
      ok: false,
      rejected: {
        fieldKey,
        code: "FORM_FIELD_UNKNOWN",
        message: "Kolom tidak dikenal pada formulir ini.",
      },
    };
  }
  if (field.readOnly) {
    return {
      ok: false,
      rejected: {
        fieldKey: field.path,
        code: "FORM_FIELD_READ_ONLY",
        message: `${field.label} hanya dapat dibaca.`,
      },
    };
  }
  const aiWritable = (field.aiWritable as boolean | undefined) ?? true;
  if (options.checkAiWritable && !aiWritable) {
    return {
      ok: false,
      rejected: {
        fieldKey: field.path,
        code: "FORM_FIELD_AI_NOT_WRITABLE",
        message: `${field.label} tidak dapat diisi oleh AI. Warga tetap dapat mengisinya manual.`,
      },
    };
  }
  if (value === null || value === undefined || value === "") {
    return { ok: true, change: { fieldKey, value: null } };
  }
  if (field.control === "checkbox") {
    if (typeof value !== "boolean") {
      return {
        ok: false,
        rejected: {
          fieldKey: field.path,
          code: "FORM_FIELD_INVALID",
          message: `${field.label} harus berupa pilihan ya atau tidak.`,
        },
      };
    }
    return { ok: true, change: { fieldKey, value } };
  }
  if (field.control === "select") {
    if (typeof value !== "string" || !field.options.some((option) => option.value === value)) {
      return {
        ok: false,
        rejected: {
          fieldKey: field.path,
          code: "FORM_FIELD_INVALID",
          message: `${field.label} harus salah satu pilihan yang tersedia.`,
        },
      };
    }
    return { ok: true, change: { fieldKey, value } };
  }
  if (field.control === "number") {
    const numeric =
      typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (!Number.isFinite(numeric)) {
      return {
        ok: false,
        rejected: {
          fieldKey: field.path,
          code: "FORM_FIELD_INVALID",
          message: `${field.label} harus berupa angka.`,
        },
      };
    }
    return { ok: true, change: { fieldKey, value: numeric } };
  }
  if (typeof value !== "string") {
    return {
      ok: false,
      rejected: {
        fieldKey: field.path,
        code: "FORM_FIELD_INVALID",
        message: `${field.label} harus berupa teks.`,
      },
    };
  }
  if (field.control === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return {
      ok: false,
      rejected: {
        fieldKey: field.path,
        code: "FORM_FIELD_INVALID",
        message: `${field.label} harus berupa tanggal yang valid.`,
      },
    };
  }
  if (field.maxLength !== null && value.length > field.maxLength) {
    return {
      ok: false,
      rejected: {
        fieldKey: field.path,
        code: "FORM_FIELD_TOO_LONG",
        message: `${field.label} maksimal ${String(field.maxLength)} karakter.`,
      },
    };
  }
  return { ok: true, change: { fieldKey, value } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Remove stored sensitive values from any object handed to the model,
 * including nested `payload` wrappers. The key alone is enough because the
 * model never needs the value to help with a different field.
 */
export function redactSecrets(value: unknown, secretPaths: Set<string>, prefix = ""): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecrets(entry, secretPaths, prefix));
  }
  if (!isRecord(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (secretPaths.has(path) || secretPaths.has(key)) continue;
    output[key] = redactSecrets(entry, secretPaths, path);
  }
  return output;
}

const DRAFT_TTL_SECONDS = 60 * 60 * 6;

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

function pgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== "string") return null;
  const codes = [
    "FORM_DRAFT_INPUT_INVALID",
    "FORM_DRAFT_NOT_FOUND",
    "FORM_DRAFT_CLOSED",
    "FORM_DRAFT_FROZEN",
    "FORM_DRAFT_REVISION_CONFLICT",
    "FORM_DRAFT_IDEMPOTENCY_CONFLICT",
    "FORM_DRAFT_SERVICE_CHANGED",
    "FORM_DRAFT_FIELD_UNKNOWN",
    "FORM_DOCUMENT_NOT_READY",
    "FORM_SERVICE_NOT_ACTIVE",
  ];
  return codes.find((code) => message.includes(code)) ?? null;
}

@Injectable()
export class FormDraftsService {
  private readonly config: AppConfig;
  private readonly attachmentKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly mcp: AgentMcpLoader,
    private readonly skills: SkillRuntimeLoader,
    private readonly services: ServiceRegistryService,
    private readonly operations: AgentOperationsService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.attachmentKey = Buffer.from(this.config.GOV_AGENT_ATTACHMENT_KEY, "base64");
    ensureAgentsSdkBootstrap(this.config);
  }

  private async ownedConversation(conversationId: string, bindingHash: string) {
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        agent_id: string;
        institution_id: string | null;
        version: number;
        session_status: string;
        expires_at: Date;
      }>
    >(
      `select id, agent_id, institution_id, version, session_status, expires_at
         from public.agent_conversations
        where id = $1 and binding_hash = $2
        limit 1`,
      [conversationId, bindingHash],
    );
    const row = rows.at(0);
    if (!row || row.session_status !== "active" || row.expires_at.getTime() <= Date.now()) {
      throw new AppError(404, "CONVERSATION_NOT_FOUND");
    }
    return row;
  }

  private async context(conversationId: string, bindingHash: string) {
    const conversation = await this.ownedConversation(conversationId, bindingHash);
    const state = await this.services.loadState(conversationId);
    if (!state.active) throw new AppError(409, "FORM_SERVICE_NOT_ACTIVE");
    const entry = await this.skills.loadEntry({
      agentId: conversation.agent_id,
      institutionId: conversation.institution_id,
      skillId: state.active.skillId,
      expectedConnectionId: state.active.connectionId,
      expectedRevisionId: state.active.connectionId ? null : state.active.revisionId,
      expectedRevision: state.active.revision,
      expectedDigest: state.active.digest,
    });
    if (!entry) throw new AppError(409, "FORM_SERVICE_CHANGED");
    const connections = restrictConnectionTools(
      await this.mcp.load(
        conversation.institution_id,
        entry.connectionId ? [entry.connectionId] : [],
      ),
      entry.tools,
    );
    const candidates = connections.flatMap((connection) =>
      connection.tools
        .filter(
          (tool) =>
            tool.operationClass === "transaction" &&
            tool.formContract !== null &&
            tool.validationTool !== null,
        )
        .map((tool) => ({ connection, tool })),
    );
    const transaction = candidates.at(0) ?? null;
    return { conversation, state, entry, connections, transaction };
  }

  private definition(input: {
    tool: AgentMcpTool;
    review: ReviewMetadata | null;
    settings: { aiEnabled: boolean; mcpAppsEnabled: boolean };
  }): FormDefinition | null {
    const definition = formDefinitionForTool({
      toolName: input.tool.name,
      inputSchema: input.tool.inputSchema,
      documentPolicy: input.tool.documentPolicy,
      review: input.review,
      contract: input.tool.formContract,
      uiResource: input.tool.formUiResource,
    });
    if (!definition) return null;
    return {
      ...definition,
      aiHelp: definition.aiHelp && input.settings.aiEnabled,
      // The UI resource only travels with a definition the pilot enabled.
      ...(input.settings.mcpAppsEnabled
        ? { uiResource: definition.uiResource }
        : { uiResource: null }),
    };
  }

  private async settings(skillId: string | null): Promise<{
    formsEnabled: boolean;
    aiEnabled: boolean;
    mcpAppsEnabled: boolean;
  }> {
    const rows = skillId
      ? await this.dataSource.query<
          Array<{ forms_enabled: boolean; ai_enabled: boolean; mcp_apps_enabled: boolean }>
        >(
          `select forms_enabled, ai_enabled, mcp_apps_enabled
             from public.agent_service_form_settings where skill_id = $1`,
          [skillId],
        )
      : [];
    const row = rows.at(0);
    const formsEnabled = this.config.GOV_AGENT_FORM_ENABLED && row?.forms_enabled !== false;
    const aiEnabled =
      formsEnabled && this.config.GOV_AGENT_FORM_AI_ENABLED && row?.ai_enabled !== false;
    const mcpAppsEnabled =
      formsEnabled && this.config.GOV_AGENT_MCP_APPS_ENABLED && row?.mcp_apps_enabled !== false;
    return { formsEnabled, aiEnabled, mcpAppsEnabled };
  }

  private async draftRow(
    conversationId: string,
    bindingHash: string,
    draftId: string,
  ): Promise<DraftRow> {
    const rows = await this.dataSource.query<DraftRow[]>(
      `select id, conversation_id, binding_hash, skill_id, skill_revision_id,
              connection_id, activation_version, operation, form_metadata,
              definition, status, revision, operation_id, frozen_at, expires_at,
              updated_at
         from public.agent_form_drafts
        where id = $1 and conversation_id = $2 and binding_hash = $3
        limit 1`,
      [draftId, conversationId, bindingHash],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(404, "FORM_DRAFT_NOT_FOUND");
    return row;
  }

  private async assertCurrent(draft: DraftRow): Promise<void> {
    const state = await this.services.loadState(draft.conversation_id);
    const mismatched =
      draft.status !== "active" ||
      draft.expires_at.getTime() <= Date.now() ||
      !state.active ||
      state.active.skillId !== draft.skill_id ||
      state.active.revisionId !== draft.skill_revision_id ||
      state.active.activationVersion !== draft.activation_version ||
      state.active.connectionId !== draft.connection_id;
    if (!mismatched) return;
    await this.dataSource.query(
      `update public.agent_form_drafts
          set status = case when status = 'active' then 'closed' else status end,
              updated_at = now()
        where id = $1`,
      [draft.id],
    );
    throw new AppError(409, "FORM_DRAFT_CLOSED");
  }

  private async fields(draftId: string): Promise<Record<string, unknown>> {
    const rows = await this.dataSource.query<FieldRow[]>(
      `select field_key, value from public.agent_form_draft_fields where draft_id = $1`,
      [draftId],
    );
    return Object.fromEntries(rows.map((row) => [row.field_key, row.value]));
  }

  private async documents(draftId: string): Promise<Record<string, unknown>> {
    const rows = await this.dataSource.query<DocumentRow[]>(
      `select d.field_key, d.attachment_id, d.checksum, d.display_name,
              d.detected_mime, d.byte_size,
              a.state::text as attachment_state, a.expires_at as attachment_expires_at
         from public.agent_form_draft_documents d
         left join public.agent_attachments a on a.id = d.attachment_id
        where d.draft_id = $1
        order by d.field_key`,
      [draftId],
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.field_key,
        {
          attachmentId: row.attachment_id,
          displayName: row.display_name,
          detectedMime: row.detected_mime,
          byteSize: Number(row.byte_size),
          checksum: row.checksum,
          eligible:
            (row.attachment_state === "ready" || row.attachment_state === "attached_to_form") &&
            row.attachment_expires_at !== null &&
            row.attachment_expires_at.getTime() > Date.now(),
        },
      ]),
    );
  }

  async view(draft: DraftRow): Promise<Record<string, unknown>> {
    const settings = await this.settings(draft.skill_id);
    return {
      draftId: draft.id,
      revision: draft.revision,
      status: draft.status,
      operation: draft.operation,
      service: {
        skillId: draft.skill_id,
        revisionId: draft.skill_revision_id,
        activationVersion: draft.activation_version,
      },
      definition: {
        ...draft.definition,
        fields: draft.definition.fields.map((field) => ({
          ...field,
          aiWritable: (field.aiWritable as boolean | undefined) ?? true,
        })),
      },
      values: await this.fields(draft.id),
      documents: await this.documents(draft.id),
      switches: {
        form: settings.formsEnabled,
        aiHelp: settings.aiEnabled,
        mcpApps: settings.mcpAppsEnabled,
      },
      frozen: draft.frozen_at !== null,
      updatedAt: draft.updated_at.toISOString(),
      expiresAt: draft.expires_at.toISOString(),
    };
  }

  async open(input: {
    conversationId: string;
    bindingHash: string;
  }): Promise<Record<string, unknown>> {
    const context = await this.context(input.conversationId, input.bindingHash);
    if (!context.transaction) throw new AppError(404, "FORM_NOT_AVAILABLE");
    const settings = await this.settings(context.entry.skillId);
    if (!settings.formsEnabled) throw new AppError(404, "FORM_NOT_AVAILABLE");
    const definition = this.definition({
      tool: context.transaction.tool,
      review: context.transaction.tool.reviewMetadata,
      settings,
    });
    if (!definition?.uiResource) throw new AppError(404, "FORM_NOT_AVAILABLE");
    const rows = await this.dataSource
      .query<DraftRow[]>(
        `select * from public.open_agent_form_draft(
           $1::uuid, $2::text, $3::jsonb, $4::jsonb, $5::text, $6::integer
         )`,
        [
          input.conversationId,
          input.bindingHash,
          JSON.stringify(definition),
          JSON.stringify(context.transaction.tool.capabilityMetadata[FORM_META] ?? {}),
          context.transaction.tool.name,
          DRAFT_TTL_SECONDS,
        ],
      )
      .catch((error: unknown) => this.mapError(error));
    const draft = rows.at(0);
    if (!draft) throw new AppError(409, "FORM_DRAFT_NOT_AVAILABLE");
    return this.view(draft);
  }

  async get(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
  }): Promise<Record<string, unknown>> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    await this.assertCurrent(draft);
    return this.view(draft);
  }

  private validateField(
    definition: FormDefinition,
    change: FormChangeInput,
    options: { checkAiWritable: boolean },
  ): FormChangeValidation {
    return validateFormChange(
      definition.fields.find((entry) => entry.path === change.fieldKey),
      change.fieldKey,
      change.value,
      options,
    );
  }

  private validateChanges(
    definition: FormDefinition,
    changes: FormChangeInput[],
  ): { fieldKey: string; value: unknown }[] {
    return changes.map((change) => {
      const parsed = this.validateField(definition, change, { checkAiWritable: false });
      if (!parsed.ok) {
        throw new AppError(400, parsed.rejected.code, { fieldKey: parsed.rejected.fieldKey });
      }
      return parsed.change;
    });
  }

  private validateDocuments(
    definition: FormDefinition,
    documents: FormAttachmentInput[],
  ): FormAttachmentInput[] {
    const allowed = new Set(definition.documents.map((document) => document.fieldKey));
    return documents.map((document) => {
      if (!allowed.has(document.fieldKey)) {
        throw new AppError(400, "FORM_DOCUMENT_UNKNOWN", { fieldKey: document.fieldKey });
      }
      return document;
    });
  }

  async patch(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
    baseRevision: number;
    changeId: string;
    changes: FormChangeInput[];
    documents: FormAttachmentInput[];
  }): Promise<Record<string, unknown>> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    await this.assertCurrent(draft);
    const changes = this.validateChanges(draft.definition, input.changes);
    const documents = this.validateDocuments(draft.definition, input.documents);
    const changeHash = checksum(
      stableStringify({
        baseRevision: input.baseRevision,
        changes,
        documents,
      }),
    );
    const rows = await this.dataSource
      .query<DraftRow[]>(
        `select * from public.save_agent_form_draft(
           $1::uuid, $2::text, $3::integer, $4::text, $5::text, $6::jsonb, $7::jsonb
         )`,
        [
          draft.id,
          input.bindingHash,
          input.baseRevision,
          input.changeId,
          changeHash,
          JSON.stringify(changes),
          JSON.stringify(documents),
        ],
      )
      .catch((error: unknown) => this.mapError(error));
    const saved = rows.at(0);
    if (!saved) throw new AppError(409, "FORM_DRAFT_SAVE_FAILED");
    return this.view(saved);
  }

  /**
   * Save AI changes with the active service definition rather than the
   * definition snapshotted when the draft opened. Each field is validated on
   * its own so one blocked or invalid value cannot discard the rest.
   */
  async patchAi(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
    baseRevision: number;
    changes: FormChangeInput[];
  }): Promise<{
    revision: number;
    savedFields: string[];
    rejected: RejectedChange[];
  }> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    if (draft.status !== "active" || draft.expires_at.getTime() <= Date.now()) {
      throw new AppError(409, "FORM_DRAFT_CLOSED");
    }
    if (draft.frozen_at !== null) throw new AppError(409, "FORM_DRAFT_FROZEN");
    if (draft.revision !== input.baseRevision) {
      throw new AppError(409, "FORM_DRAFT_REVISION_CONFLICT", { revision: draft.revision });
    }
    const context = await this.context(input.conversationId, input.bindingHash);
    if (!context.transaction) throw new AppError(404, "FORM_NOT_AVAILABLE");
    const settings = await this.settings(context.entry.skillId);
    const definition = this.definition({
      tool: context.transaction.tool,
      review: context.transaction.tool.reviewMetadata,
      settings,
    });
    if (!definition) throw new AppError(404, "FORM_NOT_AVAILABLE");
    if (!settings.aiEnabled || !definition.aiHelp) {
      return {
        revision: draft.revision,
        savedFields: [],
        rejected: input.changes.map((change) => ({
          fieldKey: change.fieldKey,
          code: "FORM_AI_DISABLED",
          message: "Bantuan AI untuk formulir ini sedang dimatikan.",
        })),
      };
    }

    // Metadata may have changed while the draft stayed open. Persist the
    // active definition first so the database save function validates against
    // exactly the same fields the AI just saw.
    await this.dataSource.query(
      `update public.agent_form_drafts
          set definition = $3::jsonb,
              form_metadata = $4::jsonb,
              updated_at = now()
        where id = $1 and binding_hash = $2 and status = 'active'`,
      [
        draft.id,
        input.bindingHash,
        JSON.stringify(definition),
        JSON.stringify(context.transaction.tool.capabilityMetadata[FORM_META] ?? {}),
      ],
    );

    const valid: Array<{ fieldKey: string; value: unknown }> = [];
    const rejected: RejectedChange[] = [];
    for (const change of input.changes) {
      const parsed = this.validateField(definition, change, { checkAiWritable: true });
      if (parsed.ok) valid.push(parsed.change);
      else rejected.push(parsed.rejected);
    }
    if (valid.length === 0) {
      return { revision: draft.revision, savedFields: [], rejected };
    }
    try {
      const saved = await this.patch({
        conversationId: input.conversationId,
        bindingHash: input.bindingHash,
        draftId: draft.id,
        baseRevision: input.baseRevision,
        changeId: `ai-${randomUUID()}`,
        changes: valid,
        documents: [],
      });
      const revision = typeof saved.revision === "number" ? saved.revision : draft.revision + 1;
      return {
        revision,
        savedFields: valid.map((change) => change.fieldKey),
        rejected,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 409) {
        return {
          revision: (await this.draftRow(input.conversationId, input.bindingHash, draft.id))
            .revision,
          savedFields: [],
          rejected: [
            ...rejected,
            ...valid.map((change) => ({
              fieldKey: change.fieldKey,
              code: error.code,
              message:
                error.code === "FORM_DRAFT_REVISION_CONFLICT"
                  ? "Isian berubah di tab lain. Muat ulang lalu coba lagi."
                  : "Isian belum dapat disimpan.",
            })),
          ],
        };
      }
      throw error;
    }
  }

  private localIssues(
    definition: FormDefinition,
    values: Record<string, unknown>,
    documents: Record<string, unknown>,
  ): Array<{ fieldKey: string; message: string }> {
    const issues: Array<{ fieldKey: string; message: string }> = [];
    for (const field of definition.fields) {
      const value = values[field.path];
      const empty = value === null || value === undefined || value === "";
      if (field.required && empty) {
        issues.push({ fieldKey: field.path, message: `${field.label} wajib diisi.` });
        continue;
      }
      if (field.required && field.control === "checkbox" && value !== true) {
        issues.push({ fieldKey: field.path, message: `${field.label} wajib dicentang.` });
        continue;
      }
      if (empty || typeof value !== "string") continue;
      if (field.control === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        issues.push({ fieldKey: field.path, message: `${field.label} harus berupa email.` });
      }
      if (field.control === "tel" && !/^\d{8,15}$/.test(value.replace(/[\s-]/g, ""))) {
        issues.push({ fieldKey: field.path, message: `${field.label} harus 8-15 digit angka.` });
      }
      if (field.path === "nik" && !/^\d{16}$/.test(value)) {
        issues.push({ fieldKey: field.path, message: "NIK harus 16 digit angka." });
      }
    }
    for (const document of definition.documents) {
      const entry = documents[document.fieldKey] as
        | {
            eligible?: boolean;
            displayName?: string;
            detectedMime?: string | null;
            byteSize?: number;
          }
        | undefined;
      if (!entry) {
        if (document.required) {
          issues.push({
            fieldKey: document.fieldKey,
            message: `${document.label} wajib diunggah.`,
          });
        }
        continue;
      }
      if (!entry.eligible) {
        issues.push({
          fieldKey: document.fieldKey,
          message: `${document.label} belum siap dipakai. Ganti atau coba lagi.`,
        });
        continue;
      }
      const policy = {
        [document.fieldKey]: {
          required: document.required,
          format: document.formats,
          maxBytes: document.maxBytes,
        },
      };
      for (const message of documentPolicyIssues({
        policy,
        fieldKey: document.fieldKey,
        displayName: entry.displayName ?? document.label,
        detectedMime: entry.detectedMime ?? "application/octet-stream",
        byteSize: entry.byteSize ?? 0,
      })) {
        issues.push({ fieldKey: document.fieldKey, message });
      }
    }
    return issues;
  }

  private issueFieldKey(issue: string, definition: FormDefinition): string | null {
    const colon = issue.indexOf(":");
    const candidate = colon >= 0 ? issue.slice(0, colon).trim() : "";
    return definition.fields.some((field) => field.path === candidate) ? candidate : null;
  }

  private async validateWithInstitution(input: {
    context: Awaited<ReturnType<FormDraftsService["context"]>>;
    values: Record<string, unknown>;
    documents: Record<string, unknown>;
  }): Promise<{
    valid: boolean;
    fields: string[];
    issues: string[];
    raw: Record<string, unknown>;
    missingDocuments: string[];
  }> {
    const transaction = input.context.transaction;
    if (!transaction) {
      return {
        valid: false,
        fields: [],
        issues: ["Layanan validasi instansiasi tidak tersedia."],
        raw: {},
        missingDocuments: [],
      };
    }
    const validationTool = transaction.tool.validationTool;
    if (!validationTool) {
      return {
        valid: false,
        fields: [],
        issues: ["Layanan validasi instansi tidak tersedia."],
        raw: {},
        missingDocuments: [],
      };
    }
    const shape = transaction.tool.reviewMetadata?.draftShape ?? "flat";
    const args =
      shape === "payload_documents"
        ? {
            payload: input.values,
            documents: Object.entries(input.documents).map(([fieldKey, value]) => {
              const document = value as {
                displayName?: string;
                detectedMime?: string | null;
                byteSize?: number;
              };
              return {
                field_key: fieldKey,
                filename: document.displayName ?? "lampiran",
                mime_type: document.detectedMime ?? "application/octet-stream",
                size_bytes: document.byteSize ?? 1,
              };
            }),
          }
        : input.values;
    try {
      const raw = (await this.mcp.call(transaction.connection, validationTool, args)) as Record<
        string,
        unknown
      >;
      const envelope = extractValidation(raw);
      envelope.missingDocuments = envelope.missingDocuments.filter((key) => !input.documents[key]);
      return envelope;
    } catch {
      return {
        valid: false,
        fields: [],
        issues: ["Validasi instansi sedang tidak tersedia. Coba lagi."],
        raw: {},
        missingDocuments: [],
      };
    }
  }

  async submit(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
    baseRevision: number;
  }): Promise<Record<string, unknown>> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    if (draft.operation_id && (draft.frozen_at || draft.status === "submitted")) {
      const existing = await this.operations.byId(draft.operation_id);
      let ticket = existing?.result?.ticketNumber;
      if (existing && typeof ticket !== "string") {
        const context = await this.context(input.conversationId, input.bindingHash);
        const transaction = context.transaction;
        const reconcileTool = transaction?.tool.reconcileTool;
        if (
          transaction &&
          reconcileTool &&
          transaction.connection.id === existing.connection_id &&
          transaction.tool.name === existing.operation
        ) {
          const result = await this.operations.reconcileUnknown({
            operation: existing,
            connection: transaction.connection,
            reconcile: async (connection, key) => {
              const raw = (await this.mcp.call(connection, reconcileTool, {
                idempotency_key: key,
              })) as Record<string, unknown>;
              return (raw.structuredContent ?? raw) as Record<string, unknown>;
            },
          });
          ticket = result.ticketNumber;
        }
      }
      if (existing && typeof ticket === "string") {
        await this.recordReceipt(
          input.conversationId,
          existing.id,
          ticket,
          existing.service_name ?? draft.definition.serviceName,
        );
        return { status: "submitted", ticketNumber: ticket };
      }
      return { status: "unknown" };
    }
    await this.assertCurrent(draft);
    if (!draft.definition.uiResource || !(await this.settings(draft.skill_id)).mcpAppsEnabled) {
      throw new AppError(404, "FORM_APP_NOT_AVAILABLE");
    }
    if (draft.revision !== input.baseRevision) {
      throw new AppError(409, "FORM_DRAFT_REVISION_CONFLICT", {
        revision: draft.revision,
      });
    }
    if (draft.frozen_at !== null) {
      throw new AppError(409, "FORM_DRAFT_FROZEN");
    }
    const context = await this.context(input.conversationId, input.bindingHash);
    if (!context.transaction) throw new AppError(404, "FORM_NOT_AVAILABLE");
    const values = await this.fields(draft.id);
    const documents = await this.documents(draft.id);
    const local = this.localIssues(draft.definition, values, documents);
    if (local.length > 0) {
      const issues = new Map<string, Set<string>>();
      for (const { fieldKey, message } of local) {
        const messages = issues.get(fieldKey) ?? new Set<string>();
        messages.add(message);
        issues.set(fieldKey, messages);
      }
      return {
        status: "invalid",
        revision: draft.revision,
        errors: [...issues].map(([fieldKey, messages]) => ({ fieldKey, messages: [...messages] })),
        validation: { valid: false },
      };
    }
    const remote = await this.validateWithInstitution({ context, values, documents });

    const issueMap = new Map<string, string[]>();
    for (const key of new Set(remote.missingDocuments)) {
      const label = draft.definition.documents.find(({ fieldKey }) => key === fieldKey)?.label;
      if (label)
        issueMap.set(key, [
          key === "tor" ? "TOR wajib diunggah untuk tujuan ini." : `${label} wajib diunggah.`,
        ]);
    }
    for (const field of remote.fields) {
      const list = issueMap.get(field) ?? [];
      list.push(`${field} belum valid menurut instansi.`);
      issueMap.set(field, list);
    }
    for (const issue of remote.issues) {
      const fieldKey = this.issueFieldKey(issue, draft.definition);
      const list = issueMap.get(fieldKey ?? "_form") ?? [];
      list.push(issue);
      issueMap.set(fieldKey ?? "_form", list);
    }
    const valid = remote.valid && issueMap.size === 0;
    if (!valid) {
      return {
        status: "invalid",
        revision: draft.revision,
        errors: [...issueMap.entries()].map(([fieldKey, messages]) => ({
          fieldKey,
          messages,
        })),
        validation: { ...remote.raw, valid: false },
      };
    }

    const review = context.transaction.tool.reviewMetadata;
    const attachments = Object.entries(documents).map(([fieldKey, value]) => {
      const document = value as {
        attachmentId: string;
        checksum: string;
        displayName: string;
        detectedMime: string | null;
        byteSize: number;
      };
      return {
        attachmentId: document.attachmentId,
        fieldKey,
        checksum: document.checksum,
        displayName: document.displayName,
        detectedMime: document.detectedMime,
        byteSize: document.byteSize,
      };
    });
    const payload =
      context.transaction.tool.reviewMetadata?.draftShape === "payload_documents"
        ? { payload: values }
        : values;
    const saveOperation = {
      conversationId: input.conversationId,
      turnId: randomUUID(),
      operation: context.transaction.tool.name,
      payload,
      attachments,
      validation: remote.raw,
      valid: true,
      state: "awaiting_consent" as const,
      resetConsent: true,
      connectionId: context.transaction.connection.id,
      operationClass: "transaction" as const,
      reviewMetadata: review,
      institutionName: context.entry.institutionName,
      serviceName: review?.serviceName ?? context.entry.name,
      expiresAt: new Date(Date.now() + (review?.expiresInSeconds ?? 1_800) * 1_000),
      skillId: context.entry.skillId,
      skillRevisionId: context.entry.revisionId,
      activationVersion: context.state.activationVersion,
    };
    const transaction = context.transaction;
    const operation = await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query<Array<{ id: string }>>(
        `select id from public.agent_form_drafts
             where id = $1 and revision = $2 and status = 'active' and frozen_at is null
               and expires_at > now()
             for update`,
        [draft.id, draft.revision],
      );
      if (!rows.length) return null;
      const candidate = await this.operations.saveDraft(saveOperation, manager);
      await manager.query(
        `select public.attach_agent_form_draft_operation($1::uuid, $2::text, $3::uuid, $4::integer)`,
        [draft.id, input.bindingHash, candidate.id, draft.revision],
      );
      await manager.query(
        `update public.agent_operations set state = 'submitting',
              consent_accepted_at = now(), confirmed_at = now(),
              confirmation_id = gen_random_uuid(), updated_at = now()
            where id = $1`,
        [candidate.id],
      );
      return { ...candidate, state: "submitting" as const };
    });
    if (!operation) throw new AppError(409, "FORM_DRAFT_REVISION_CONFLICT");
    const result = await this.operations.dispatch({
      operation,
      connection: transaction.connection,
      draftShape: review?.draftShape,
      call: (connection, name, args) => this.mcp.call(connection, name, args),
      reconcile: async (connection, key) => {
        if (!transaction.tool.reconcileTool) return {};
        const raw = (await this.mcp.call(connection, transaction.tool.reconcileTool, {
          idempotency_key: key,
        })) as Record<string, unknown>;
        return (raw.structuredContent ?? raw) as Record<string, unknown>;
      },
    });
    if (result.status === "submitted" && result.ticketNumber) {
      await this.recordReceipt(
        input.conversationId,
        operation.id,
        result.ticketNumber,
        review?.serviceName ?? context.entry.name,
      );
    }
    return { status: result.status, ticketNumber: result.ticketNumber };
  }

  private fallbackReceipt(ticketNumber: string): string {
    return `Permohonan Anda berhasil dikirim. Nomor tiket Anda **${ticketNumber}**.`;
  }

  /**
   * One short, tool-less model call produces the chat receipt. The official
   * ticket must appear verbatim; otherwise the deterministic fallback wins.
   */
  private async receiptText(serviceName: string, ticketNumber: string): Promise<string> {
    const fallback = this.fallbackReceipt(ticketNumber);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, 5_000);
    try {
      const agent = new Agent({
        name: "gov-submission-receipt",
        model: govAgentModelInstance(),
        instructions:
          "Tulis satu kalimat bahasa Indonesia yang ramah untuk mengonfirmasi bahwa permohonan berhasil dikirim. " +
          "Sebutkan nama layanan dan cantumkan nomor tiket persis seperti diberikan, tanpa mengubah, memotong, atau menambah karakter. " +
          "Jangan meminta data lain dan jangan menyebut langkah internal.",
      });
      const result = await run(
        agent,
        JSON.stringify({
          layanan: serviceName,
          status: "berhasil dikirim",
          nomor_tiket: ticketNumber,
        }),
        { signal: controller.signal, maxTurns: 1 },
      );
      const text =
        typeof result.finalOutput === "string"
          ? result.finalOutput.trim().replace(/\s+/g, " ")
          : "";
      if (text.length > 0 && text.length <= 500 && text.includes(ticketNumber)) return text;
      return fallback;
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  private async recordReceipt(
    conversationId: string,
    operationId: string,
    ticketNumber: string,
    serviceName: string,
  ) {
    const existing = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.agent_messages where id = $1 and conversation_id = $2 limit 1`,
      [operationId, conversationId],
    );
    if (existing.length > 0) return;
    const content = await this.receiptText(serviceName, ticketNumber);
    await this.dataSource.transaction(async (manager) => {
      await manager.query("select id from public.agent_conversations where id = $1 for update", [
        conversationId,
      ]);
      await manager.query(
        `insert into public.agent_messages (id, conversation_id, ordinal, role, content, status)
             select $1, $2, coalesce(max(ordinal) + 1, 0), 'assistant', $3, 'committed'
               from public.agent_messages where conversation_id = $2
             on conflict (id) do nothing`,
        [operationId, conversationId, content],
      );
    });
  }

  async formState(input: {
    conversationId: string;
    bindingHash: string;
    draftId?: string | null;
    includeSecrets?: boolean;
  }): Promise<Record<string, unknown> | null> {
    const draft = input.draftId
      ? await this.draftRow(input.conversationId, input.bindingHash, input.draftId)
      : (
          await this.dataSource.query<DraftRow[]>(
            `select * from public.agent_form_drafts
              where conversation_id = $1 and binding_hash = $2 and status = 'active'
              order by updated_at desc limit 1`,
            [input.conversationId, input.bindingHash],
          )
        ).at(0);
    if (!draft) return null;
    if (draft.expires_at.getTime() <= Date.now() || draft.status !== "active") return null;
    const settings = await this.settings(draft.skill_id);
    if (!settings.mcpAppsEnabled || !draft.definition.uiResource) return null;
    await this.assertCurrent(draft);
    const values = await this.fields(draft.id);
    const documents = await this.documents(draft.id);
    const fields = draft.definition.fields.map((field: FormFieldDefinition) => {
      const aiWritable = (field.aiWritable as boolean | undefined) ?? true;
      return {
        path: field.path,
        label: field.label,
        group: field.group,
        control: field.control,
        required: field.required,
        options: field.options,
        hint: field.hint,
        maxLength: field.maxLength,
        aiHelp: field.aiHelp,
        aiWritable,
        readOnly: field.readOnly,
        secret: field.secret,
        writeAllowed:
          settings.aiEnabled &&
          ((draft.definition.aiHelp as boolean | undefined) ?? true) &&
          aiWritable &&
          !field.readOnly &&
          draft.frozen_at === null,
      };
    });
    const secretPaths = new Set(fields.filter((field) => field.secret).map((field) => field.path));
    return {
      draftId: draft.id,
      revision: draft.revision,
      operation: draft.operation,
      frozen: draft.frozen_at !== null,
      fields,
      values: redactSecrets(values, secretPaths) as Record<string, unknown>,
      documents: Object.fromEntries(
        Object.entries(documents).map(([key, value]) => {
          const document = value as {
            displayName: string;
            detectedMime: string | null;
            byteSize: number;
            eligible: boolean;
          };
          return [
            key,
            {
              displayName: document.displayName,
              detectedMime: document.detectedMime,
              byteSize: document.byteSize,
              eligible: document.eligible,
            },
          ];
        }),
      ),
      aiHelp: settings.aiEnabled && draft.definition.aiHelp,
    };
  }

  async consentDocument(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
    fieldKey: string;
    purpose: string;
  }): Promise<Record<string, unknown>> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    await this.assertCurrent(draft);
    const descriptor = draft.definition.documents.find(
      (document) => document.fieldKey === input.fieldKey,
    );
    if (!descriptor || !descriptor.aiRead) {
      throw new AppError(403, "FORM_DOCUMENT_READ_NOT_ALLOWED");
    }
    const rows = await this.dataSource.query<
      Array<{
        attachment_id: string;
        display_name: string;
        detected_mime: string | null;
        declared_mime: string;
        state: string;
      }>
    >(
      `select d.attachment_id, d.display_name, a.detected_mime, a.declared_mime, a.state::text as state
         from public.agent_form_draft_documents d
         join public.agent_attachments a on a.id = d.attachment_id
        where d.draft_id = $1 and d.field_key = $2`,
      [draft.id, input.fieldKey],
    );
    const document = rows.at(0);
    if (!document || (document.state !== "ready" && document.state !== "attached_to_form")) {
      throw new AppError(409, "FORM_DOCUMENT_NOT_READY");
    }
    await this.dataSource.query(
      `insert into public.agent_form_document_consents (
         draft_id, field_key, attachment_id, purpose
       ) values ($1, $2, $3, $4)
       on conflict (draft_id, field_key, attachment_id) do update
         set purpose = excluded.purpose,
             granted_at = now(),
             revoked_at = null`,
      [draft.id, input.fieldKey, document.attachment_id, input.purpose],
    );
    const mime = document.detected_mime ?? document.declared_mime;
    if (PARSEABLE_DOCUMENT_MIMES.has(mime)) {
      // Parsing starts only after the citizen grants a specific read purpose.
      const artifact = await this.dataSource.query<Array<{ processing_state: string }>>(
        `select processing_state from public.agent_attachment_artifacts
          where attachment_id = $1 limit 1`,
        [document.attachment_id],
      );
      if (!artifact[0]) {
        await this.dataSource.query(
          `insert into public.agent_attachment_artifacts
             (attachment_id, processing_state, expires_at, location_summary)
           select id, 'pending', expires_at, '' from public.agent_attachments where id = $1
           on conflict (attachment_id) do nothing`,
          [document.attachment_id],
        );
      }
      if (artifact[0]?.processing_state !== "ready") {
        await this.dataSource.query(
          `insert into public.agent_attachment_jobs
             (attachment_id, job_kind, idempotency_key)
           values ($1, 'parse_document', $2)
           on conflict (idempotency_key) do nothing`,
          [
            document.attachment_id,
            `form-read-${document.attachment_id}-${checksum(input.purpose).slice(0, 16)}`,
          ],
        );
      }
    }
    return {
      fieldKey: input.fieldKey,
      attachmentId: document.attachment_id,
      displayName: document.display_name,
      status: PARSEABLE_DOCUMENT_MIMES.has(mime) ? "processing" : "ready",
      purpose: input.purpose,
    };
  }

  async readDocument(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
    fieldKey: string;
  }): Promise<Record<string, unknown>> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    await this.assertCurrent(draft);
    const rows = await this.dataSource.query<
      Array<{
        attachment_id: string;
        display_name: string;
        detected_mime: string | null;
        declared_mime: string;
        object_ref: string;
        object_iv: string;
        object_authentication_tag: string;
        artifact_ref: string | null;
        artifact_iv: string | null;
        artifact_tag: string | null;
        processing_state: string | null;
      }>
    >(
      `select d.attachment_id, d.display_name, a.detected_mime, a.declared_mime,
              a.object_ref, a.object_iv, a.object_authentication_tag,
              art.encrypted_artifact_ref as artifact_ref,
              art.artifact_iv as artifact_iv,
              art.artifact_authentication_tag as artifact_tag,
              art.processing_state
         from public.agent_form_draft_documents d
         join public.agent_attachments a on a.id = d.attachment_id
         left join public.agent_attachment_artifacts art on art.attachment_id = a.id
        where d.draft_id = $1 and d.field_key = $2`,
      [draft.id, input.fieldKey],
    );
    const document = rows.at(0);
    if (!document) throw new AppError(404, "FORM_DOCUMENT_NOT_FOUND");
    const consent = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.agent_form_document_consents
        where draft_id = $1 and field_key = $2 and attachment_id = $3 and revoked_at is null
        limit 1`,
      [draft.id, input.fieldKey, document.attachment_id],
    );
    if (!consent[0]) throw new AppError(403, "FORM_DOCUMENT_CONSENT_REQUIRED");

    const mime = document.detected_mime ?? document.declared_mime;
    if (mime.startsWith("text/")) {
      const ciphertext = await this.storage.getObjectBytes(
        this.storage.buckets.attachments,
        document.object_ref,
      );
      const bytes = decryptAttachmentObject(
        {
          ciphertext: new Uint8Array(ciphertext),
          iv: Buffer.from(document.object_iv, "hex"),
          authenticationTag: Buffer.from(document.object_authentication_tag, "hex"),
        },
        this.attachmentKey,
        {
          conversationId: draft.conversation_id,
          attachmentId: document.attachment_id,
          purpose: "original",
        },
      );
      return {
        status: "ready",
        displayName: document.display_name,
        text: new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 20_000),
      };
    }
    if (PARSEABLE_DOCUMENT_MIMES.has(mime)) {
      if (document.processing_state !== "ready") {
        return {
          status: document.processing_state === "failed" ? "failed" : "processing",
          displayName: document.display_name,
          text: null,
        };
      }
      if (!document.artifact_ref || !document.artifact_iv || !document.artifact_tag) {
        return { status: "failed", displayName: document.display_name, text: null };
      }
      const ciphertext = await this.storage.getObjectBytes(
        this.storage.buckets.attachments,
        document.artifact_ref,
      );
      const bytes = decryptAttachmentObject(
        {
          ciphertext: new Uint8Array(ciphertext),
          iv: Buffer.from(document.artifact_iv, "hex"),
          authenticationTag: Buffer.from(document.artifact_tag, "hex"),
        },
        this.attachmentKey,
        {
          conversationId: draft.conversation_id,
          attachmentId: document.attachment_id,
          purpose: "artifact",
        },
      );
      return {
        status: "ready",
        displayName: document.display_name,
        text: new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 20_000),
      };
    }
    return {
      status: "unsupported",
      displayName: document.display_name,
      text: null,
      message:
        "Dokumen ini tidak dapat diekstrak sebagai teks. Warga tetap dapat mengisi kolom secara manual.",
    };
  }

  async appResource(input: {
    conversationId: string;
    bindingHash: string;
    draftId: string;
  }): Promise<{ uri: string; mimeType: string; html: string }> {
    const draft = await this.draftRow(input.conversationId, input.bindingHash, input.draftId);
    await this.assertCurrent(draft);
    const settings = await this.settings(draft.skill_id);
    const uri = draft.definition.uiResource;
    if (!settings.mcpAppsEnabled || !uri) throw new AppError(404, "FORM_APP_NOT_AVAILABLE");
    const context = await this.context(input.conversationId, input.bindingHash);
    if (!context.transaction) throw new AppError(404, "FORM_APP_NOT_AVAILABLE");
    if (context.transaction.tool.formUiResource !== uri) {
      throw new AppError(403, "FORM_APP_SCOPE_VIOLATION");
    }
    const resource = await readUiResource(
      context.transaction.connection.secret,
      this.mcp.credentialKey(),
      uri,
    ).catch(() => null);
    if (!resource) throw new AppError(502, "FORM_APP_UNAVAILABLE");
    if (
      !resource.mimeType.includes("html") ||
      Buffer.byteLength(resource.text, "utf8") > 512 * 1024
    ) {
      throw new AppError(422, "FORM_APP_INVALID");
    }
    return { uri: resource.uri, mimeType: "text/html;profile=mcp-app", html: resource.text };
  }

  private mapError(error: unknown): never {
    const code = pgErrorCode(error);
    if (code) {
      const status = code === "FORM_DRAFT_NOT_FOUND" ? 404 : 409;
      throw new AppError(status, code);
    }
    throw error;
  }
}

function extractValidation(raw: Record<string, unknown>): {
  valid: boolean;
  fields: string[];
  issues: string[];
  raw: Record<string, unknown>;
  missingDocuments: string[];
} {
  const envelope =
    raw.structuredContent && typeof raw.structuredContent === "object"
      ? (raw.structuredContent as Record<string, unknown>)
      : raw;
  const data =
    envelope.success === true &&
    envelope.data &&
    typeof envelope.data === "object" &&
    !Array.isArray(envelope.data)
      ? (envelope.data as Record<string, unknown>)
      : envelope;
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    valid: data.valid === true,
    fields: [...strings(data.missing_fields), ...strings(data.missingFields)],
    issues: strings(data.issues),
    raw: envelope,
    missingDocuments: [
      ...strings(data.missing_documents),
      ...strings(data.missingDocuments),
      ...strings(data.required_documents),
    ],
  };
}
