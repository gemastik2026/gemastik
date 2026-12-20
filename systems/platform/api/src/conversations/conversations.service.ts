import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../common/errors";
import { GLOBAL_AGENT_ID } from "../agents/global-agent";
import {
  DIRECT_TEXT_MIMES,
  NATIVE_IMAGE_MIMES,
  PARSEABLE_DOCUMENT_MIMES,
} from "../attachments/attachments.service";
import type {
  Citation,
  ConversationAttachmentSummary,
  ConversationMessage,
  ConversationView,
  PublicWorkflowState,
  TurnRequest,
} from "./contracts";
import { AgentRuntimeService, isAutomatedLegacyMessage } from "./agent/agent-runtime.service";
import { ServiceRegistryService, serviceOfferPrompt } from "./agent/service-registry.service";
import { SkillRuntimeLoader } from "./agent/skill-runtime";

type ConversationRow = {
  id: string;
  institution_id: string | null;
  agent_id: string;
  public_state: string;
  version: number;
  session_status: string;
  expires_at: Date;
};

type AgentRow = {
  id: string;
  institution_id: string | null;
  name: string;
  instructions: string;
  fallback_message: string;
};

type AttachmentRow = {
  id: string;
  display_name: string;
  detected_mime: string | null;
  declared_mime: string;
  byte_size: string | number;
  state: string;
  expires_at: Date;
  upload_purpose: "chat" | "form_requirement";
};

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

@Injectable()
export class ConversationsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly runtime: AgentRuntimeService,
    private readonly services: ServiceRegistryService,
    private readonly skills: SkillRuntimeLoader,
  ) {}

  private async resolveAgent(): Promise<AgentRow> {
    const rows = await this.dataSource.query<AgentRow[]>(
      `select id, institution_id, name, instructions, fallback_message
         from public.agents
        where id = $1
        limit 1`,
      [GLOBAL_AGENT_ID],
    );
    const agent =
      rows.at(0) ??
      (
        await this.dataSource.query<AgentRow[]>(
          `select id, institution_id, name, instructions, fallback_message
             from public.agents
            order by created_at
            limit 1`,
        )
      ).at(0);
    if (!agent) throw new AppError(503, "AGENT_NOT_CONFIGURED");
    return agent;
  }

  async createConversation(bindingHash: string): Promise<ConversationView> {
    const agent = await this.resolveAgent();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const rows = await this.dataSource.query<Array<{ id: string; version: number }>>(
      `insert into public.agent_conversations
         (binding_hash, institution_id, agent_id, public_state, expires_at)
       values ($1, $2, $3, 'active', $4)
       returning id, version`,
      [bindingHash, agent.institution_id, agent.id, expiresAt],
    );
    const row = rows[0];
    return {
      conversationId: requiredValue(row).id,
      version: requiredValue(row).version,
      state: "active",
      messages: [],
      prompt: null,
      activeService: null,
      mcpApp: null,
    };
  }

  async resumeConversation(bindingHash: string): Promise<ConversationView> {
    const agent = await this.resolveAgent();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const rows = await this.dataSource.query<Array<{ id: string; version: number }>>(
      `select * from public.resume_or_create_agent_conversation($1, $2, $3, $4, $5)`,
      [bindingHash, agent.institution_id, agent.id, null, expiresAt],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(500, "RESUME_FAILED");
    const view = await this.loadView(row.id, bindingHash);
    if (!view) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    await this.dataSource.query(`select public.touch_agent_session($1, $2)`, [row.id, bindingHash]);
    return view;
  }

  async newConversation(bindingHash: string): Promise<ConversationView> {
    const existing = await this.loadOwnedByBinding(bindingHash);
    if (existing) {
      await this.dataSource.query(`select public.request_agent_conversation_cleanup($1, $2)`, [
        existing.id,
        bindingHash,
      ]);
    }
    return this.resumeConversation(bindingHash);
  }

  async getConversation(conversationId: string, bindingHash: string): Promise<ConversationView> {
    const view = await this.loadView(conversationId, bindingHash);
    if (!view) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    return view;
  }

  async deleteConversation(conversationId: string, bindingHash: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ deleted: boolean }>>(
      `select public.delete_agent_conversation($1, $2) as deleted`,
      [conversationId, bindingHash],
    );
    if (!rows[0]?.deleted) throw new AppError(404, "CONVERSATION_NOT_FOUND");
  }

  private async loadOwnedByBinding(bindingHash: string): Promise<ConversationRow | null> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id, public_state, version,
              session_status, expires_at
         from public.agent_conversations
        where binding_hash = $1 and session_status = 'active'
        limit 1`,
      [bindingHash],
    );
    return rows[0] ?? null;
  }

  private async loadOwned(
    conversationId: string,
    bindingHash: string,
  ): Promise<ConversationRow | null> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id, public_state, version,
              session_status, expires_at
         from public.agent_conversations
        where id = $1 and binding_hash = $2
        limit 1`,
      [conversationId, bindingHash],
    );
    return rows[0] ?? null;
  }

  private async activeMcpApp(skillId: string, title: string): Promise<ConversationView["mcpApp"]> {
    const rows = await this.dataSource
      .query<
        Array<{
          app: {
            view?: unknown | undefined;
            openerTool?: unknown | undefined;
            resourceUri?: unknown | undefined;
          };
        }>
      >(
        `select t.capability_metadata->'gov.gemastik/mcpApp' as app
           from public.mcp_skills s
           join public.mcp_skill_revisions sr on sr.skill_id = s.id
           join public.mcp_connections c on c.id = s.connection_id
           join public.mcp_tools t on t.connection_id = s.connection_id
          where s.id = $1 and s.is_active and not s.admin_disabled
            and sr.revision = c.published_revision
            and t.is_active and not t.admin_disabled
            and t.discovery_revision = c.published_revision
            and t.capability_metadata->'gov.gemastik/mcpApp' is not null
            and t.capability_metadata->'gov.gemastik/mcpApp'->>'skillUri' = sr.uri
            and t.capability_metadata->'gov.gemastik/mcpApp'->>'openerTool' = t.name
            and t.capability_metadata->'gov.gemastik/mcpApp'->>'view' = 'status'
          limit 1`,
        [skillId],
      )
      .catch(() => []);
    const app = rows.at(0)?.app;
    if (!app) return null;
    if (app.view !== "status") return null;
    if (typeof app.openerTool !== "string" || typeof app.resourceUri !== "string") return null;
    return {
      view: "status",
      openerTool: app.openerTool,
      resourceUri: app.resourceUri,
      title,
    };
  }

  async loadView(conversationId: string, bindingHash: string): Promise<ConversationView | null> {
    const conversation = await this.loadOwned(conversationId, bindingHash);
    if (!conversation) return null;

    const messageRows = await this.dataSource.query<
      Array<{
        id: string;
        ordinal: number;
        role: "user" | "assistant";
        content: string;
        status: "committed" | "failed";
        citations: unknown;
        attachment_ids: string[];
        metadata: unknown;
        created_at: Date | string;
      }>
    >(
      `select id, ordinal, role::text as role, content, status::text as status,
              citations, attachment_ids, metadata, created_at
         from public.agent_messages
        where conversation_id = $1
        order by ordinal`,
      [conversationId],
    );
    const messages = messageRows.filter((message) => !isAutomatedLegacyMessage(message.metadata));

    const referencedIds = [...new Set(messages.flatMap((message) => message.attachment_ids))];
    const summaries = new Map<string, ConversationAttachmentSummary>();
    if (referencedIds.length > 0) {
      const attachments = await this.dataSource.query<AttachmentRow[]>(
        `select id, display_name, detected_mime, declared_mime, byte_size, state,
                expires_at, upload_purpose
           from public.agent_attachments
          where conversation_id = $1 and id = any($2::uuid[])`,
        [conversationId, referencedIds],
      );
      for (const attachment of attachments) {
        if (attachment.expires_at.getTime() <= Date.now()) continue;
        if (attachment.upload_purpose === "form_requirement") continue;
        const mime = attachment.detected_mime ?? attachment.declared_mime;
        const ready = attachment.state === "ready" || attachment.state === "attached_to_form";
        const isNativeImage = NATIVE_IMAGE_MIMES.has(mime);
        const isDirectText = DIRECT_TEXT_MIMES.has(mime);
        const isParseableDoc = PARSEABLE_DOCUMENT_MIMES.has(mime);
        summaries.set(attachment.id, {
          id: attachment.id,
          displayName: attachment.display_name,
          detectedMime: mime,
          byteSize: Number(attachment.byte_size),
          contextKind: isNativeImage
            ? "native_image"
            : isDirectText || isParseableDoc
              ? "document"
              : "unavailable",
          contextState: ready
            ? isNativeImage || isDirectText
              ? "ready"
              : isParseableDoc
                ? "ready"
                : "unavailable"
            : attachment.state === "failed"
              ? "failed"
              : "pending",
        });
      }
    }

    const snapshot = await this.dataSource.query<
      Array<{ gate_state: { pendingPrompt?: unknown | undefined } }>
    >(
      `select gate_state from public.agent_workflow_snapshots
        where conversation_id = $1 limit 1`,
      [conversationId],
    );
    const pendingPrompt = snapshot[0]?.gate_state?.pendingPrompt;
    let serviceState = await this.services.loadState(conversationId);
    let revoked = false;
    if (serviceState.active) {
      const entry = await this.skills.loadEntry({
        agentId: conversation.agent_id,
        institutionId: conversation.institution_id,
        skillId: serviceState.active.skillId,
        expectedConnectionId: serviceState.active.connectionId,
        expectedRevisionId: serviceState.active.connectionId
          ? null
          : serviceState.active.revisionId,
        expectedRevision: serviceState.active.revision,
        expectedDigest: serviceState.active.digest,
      });
      if (!entry) {
        revoked = true;
        await this.services.end(conversationId, "revoked").catch(() => undefined);
        serviceState = await this.services.loadState(conversationId).catch(() => ({
          active: null,
          pendingOffer: null,
          activationVersion: serviceState.activationVersion + 1,
        }));
      }
    }
    const savedPrompt =
      !revoked && pendingPrompt && typeof pendingPrompt === "object"
        ? (pendingPrompt as ConversationView["prompt"])
        : null;
    const restoredPrompt = serviceState.pendingOffer
      ? serviceOfferPrompt(serviceState.pendingOffer, serviceState.active)
      : savedPrompt?.kind === "service_offer"
        ? null
        : savedPrompt;
    const mcpApp = serviceState.active
      ? await this.activeMcpApp(serviceState.active.skillId, serviceState.active.name)
      : null;
    const offers = await this.services.loadOfferHistory(conversationId);

    type TimelineEntry = {
      position: number;
      kind: "message" | "offer";
      createdAt: number;
      id: string;
      message: ConversationMessage;
    };
    const messageEntries: TimelineEntry[] = messages.map((message) => ({
      position: message.ordinal,
      kind: "message",
      createdAt: new Date(message.created_at).getTime(),
      id: message.id,
      message: {
        id: message.id,
        role: message.role,
        content: message.content,
        status: message.status,
        citations: Array.isArray(message.citations) ? (message.citations as Citation[]) : [],
        attachments: message.attachment_ids
          .map((id) => summaries.get(id))
          .filter((item): item is ConversationAttachmentSummary => item !== undefined),
      },
    }));
    const offerEntries: TimelineEntry[] = offers.map((offer) => ({
      position: offer.afterOrdinal,
      kind: "offer",
      createdAt: new Date(offer.createdAt).getTime(),
      id: offer.offerId,
      message: {
        kind: "service_offer",
        id: offer.offerId,
        role: "assistant",
        serviceId: offer.serviceId,
        serviceName: offer.serviceName,
        connectionName: offer.connectionName,
        institution: offer.institution,
        summary: offer.summary,
        switchingFrom: offer.switchingFrom,
        state: offer.state,
        createdAt: offer.createdAt,
        expiresAt: offer.expiresAt,
        decidedAt: offer.decidedAt,
        activationFailed: offer.activationFailed,
      },
    }));
    const timeline = [...messageEntries, ...offerEntries].sort((left, right) => {
      if (left.position !== right.position) return left.position - right.position;
      if (left.kind !== right.kind) return left.kind === "message" ? -1 : 1;
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
      return left.id.localeCompare(right.id);
    });

    return {
      conversationId: conversation.id,
      version: conversation.version,
      state: conversation.public_state as PublicWorkflowState,
      messages: timeline.map((entry) => entry.message),
      prompt: restoredPrompt,
      activeService: serviceState.active
        ? {
            skillId: serviceState.active.skillId,
            name: serviceState.active.name,
            institution: serviceState.active.institution,
            activationVersion: serviceState.active.activationVersion,
          }
        : null,
      mcpApp,
    };
  }

  async searchServices(input: { conversationId: string; bindingHash: string; query: string }) {
    const conversation = await this.loadOwned(input.conversationId, input.bindingHash);
    if (!conversation) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    return this.skills.search({
      agentId: conversation.agent_id,
      institutionId: conversation.institution_id,
      query: input.query,
      limit: 10,
    });
  }

  async runTurn(input: {
    conversationId: string;
    bindingHash: string;
    request: TurnRequest;
    correlationId: string;
    signal: AbortSignal;
    write: (chunk: string) => void;
    flush: () => Promise<void>;
  }): Promise<void> {
    await this.runtime.runTurn(input);
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
