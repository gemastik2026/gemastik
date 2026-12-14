import { Inject, Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../../common/errors";
import { readUiResource } from "../../mcp/mcp.gateway";
import {
  AgentMcpLoader,
  restrictConnectionTools,
  type AgentMcpAppProjection,
  type AgentMcpConnection,
  type AgentMcpTool,
} from "./agent-mcp";
import { ServiceRegistryService } from "./service-registry.service";
import { SkillRuntimeLoader } from "./skill-runtime";

type ConversationRow = {
  id: string;
  institution_id: string | null;
  agent_id: string;
};

export type ReadAppState = {
  kind: "search" | "status";
  status: "ok" | "empty" | "denied" | "unavailable";
  message?: string;
  items: Array<Record<string, unknown>>;
  statistics?: Record<string, unknown>;
  server_now?: string;
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
  years?: number[];
  query?: Record<string, string | number>;
};

type OpenApp = {
  conversation: ConversationRow;
  connection: AgentMcpConnection;
  tool: AgentMcpTool;
  app: AgentMcpAppProjection;
};

const MAX_ARG = 500;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_ARG ? trimmed : undefined;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(Math.trunc(parsed), max) : fallback;
}

function unwrap(value: unknown): Record<string, unknown> {
  let current = value as Record<string, unknown> | null | undefined;
  if (!current || typeof current !== "object") return {};
  if ("structuredContent" in current) {
    current = current.structuredContent as Record<string, unknown>;
  } else if (Array.isArray(current.content)) {
    const first = (current.content as Array<{ text?: unknown }>).find(
      (entry) => typeof entry.text === "string",
    );
    if (first && typeof first.text === "string") {
      try {
        current = JSON.parse(first.text) as Record<string, unknown>;
      } catch {
        current = {};
      }
    }
  }
  if (current.success === false) {
    const error = current.error as Record<string, unknown> | undefined;
    throw new Error(typeof error?.code === "string" ? error.code : "MCP_APP_UPSTREAM_ERROR");
  }
  if (current.success === true && current.data && typeof current.data === "object") {
    return current.data as Record<string, unknown>;
  }
  return current;
}

/**
 * Session-bound connection for read-only MCP Apps (status and public search).
 *
 * No draft or transaction is created here. Every request re-resolves the
 * citizen binding, the active service revision, and the tools granted to that
 * revision, so an app cannot call a tool outside its own skill.
 */
@Injectable()
export class McpAppSessionService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(AgentMcpLoader) private readonly mcp: AgentMcpLoader,
    private readonly services: ServiceRegistryService,
    private readonly skills: SkillRuntimeLoader,
  ) {}

  private async conversation(
    conversationId: string,
    bindingHash: string,
  ): Promise<ConversationRow> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id
         from public.agent_conversations
        where id = $1 and binding_hash = $2 and session_status = 'active'
        limit 1`,
      [conversationId, bindingHash],
    );
    if (!rows[0]) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    return rows[0];
  }

  async open(input: {
    conversationId: string;
    bindingHash: string;
    openerTool: string;
  }): Promise<OpenApp> {
    const conversation = await this.conversation(input.conversationId, input.bindingHash);
    const state = await this.services.loadState(input.conversationId);
    if (!state.active) throw new AppError(409, "MCP_APP_SERVICE_NOT_ACTIVE");
    const entry = await this.skills.loadEntry({
      agentId: conversation.agent_id,
      institutionId: conversation.institution_id,
      skillId: state.active.skillId,
      expectedConnectionId: state.active.connectionId,
      expectedRevisionId: state.active.connectionId ? null : state.active.revisionId,
      expectedRevision: state.active.revision,
      expectedDigest: state.active.digest,
    });
    if (!entry) throw new AppError(409, "MCP_APP_SERVICE_CHANGED");
    const connections = restrictConnectionTools(
      await this.mcp.load(
        conversation.institution_id,
        entry.connectionId ? [entry.connectionId] : [],
      ),
      entry.tools,
    );
    const found = this.mcp.findTool(connections, input.openerTool);
    if (!found || !found.tool.mcpApp) throw new AppError(404, "MCP_APP_NOT_AVAILABLE");
    return {
      conversation,
      connection: found.connection,
      tool: found.tool,
      app: found.tool.mcpApp,
    };
  }

  async describe(input: {
    conversationId: string;
    bindingHash: string;
    openerTool: string;
  }): Promise<{ app: AgentMcpAppProjection; title: string }> {
    const open = await this.open(input);
    return { app: open.app, title: open.tool.description || open.tool.name };
  }

  async resource(input: {
    conversationId: string;
    bindingHash: string;
    openerTool: string;
  }): Promise<{ uri: string; html: string; app: AgentMcpAppProjection }> {
    const open = await this.open(input);
    const resource = await readUiResource(
      open.connection.secret,
      this.mcp.credentialKey(),
      open.app.resourceUri,
    );
    if (!resource) throw new AppError(404, "MCP_APP_RESOURCE_UNAVAILABLE");
    return { uri: resource.uri, html: resource.text, app: open.app };
  }

  private grantedTool(open: OpenApp, name: string | undefined): AgentMcpTool {
    if (!name) throw new AppError(404, "MCP_APP_OPERATION_UNAVAILABLE");
    const tool = open.connection.tools.find((candidate) => candidate.name === name);
    if (!tool) throw new AppError(403, "MCP_APP_TOOL_NOT_GRANTED");
    return tool;
  }

  async state(input: {
    conversationId: string;
    bindingHash: string;
    openerTool: string;
    args: Record<string, unknown>;
  }): Promise<ReadAppState> {
    const open = await this.open(input);
    const base: ReadAppState = {
      kind: open.app.view,
      status: "unavailable",
      items: [],
      page: 1,
      page_size: 10,
      total_items: 0,
      total_pages: 0,
    };
    try {
      if (open.app.view === "status") {
        return await this.statusState(open, input.args, base);
      }
      return await this.searchState(open, input.args, base);
    } catch (error) {
      return {
        ...base,
        status: "unavailable",
        message:
          error instanceof Error && error.message === "MCP_APP_TOOL_NOT_GRANTED"
            ? "Tool tidak diizinkan untuk layanan ini."
            : "Layanan instansi sedang tidak tersedia.",
      };
    }
  }

  private async statusState(
    open: OpenApp,
    args: Record<string, unknown>,
    base: ReadAppState,
  ): Promise<ReadAppState> {
    const tool = this.grantedTool(open, open.app.operations.status);
    const ticket = text(args.ticket_number);
    const nik = text(args.nik);
    if (nik && !/^\d{16}$/.test(nik)) {
      return { ...base, status: "denied", message: "NIK harus 16 digit." };
    }
    if (!ticket && !nik) {
      return { ...base, status: "empty" };
    }
    const callArgs = ticket
      ? { ticket_number: ticket }
      : {
          nik,
          page: positiveInt(args.page, 1, 100),
          page_size: positiveInt(args.page_size, 5, 10),
        };
    const data = unwrap(await this.mcp.call(open.connection, tool.name, callArgs));
    const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
    return {
      ...base,
      status: items.length > 0 ? "ok" : "empty",
      items: items.slice(0, 10).map((item) => this.statusItem(item)),
      ...(text(data.server_now) ? { server_now: text(data.server_now) } : {}),
      page: typeof data.page === "number" ? data.page : 1,
      page_size: typeof data.page_size === "number" ? data.page_size : 5,
      total_items: typeof data.total_items === "number" ? data.total_items : items.length,
      total_pages:
        typeof data.total_pages === "number" ? data.total_pages : items.length > 0 ? 1 : 0,
      query: ticket
        ? { ticket_number: ticket }
        : { nik: nik ?? "", page: positiveInt(args.page, 1, 100) },
    };
  }

  private statusItem(item: Record<string, unknown>): Record<string, unknown> {
    const events = Array.isArray(item.events)
      ? (item.events as Array<Record<string, unknown>>)
      : [];
    const last = events.at(-1);
    return {
      record_type: typeof item.record_type === "string" ? item.record_type : "information_request",
      ticket_number: text(item.ticket_number),
      parent_ticket_number: text(item.parent_ticket_number) ?? null,
      rincian_informasi: text(item.rincian_informasi) ?? text(item.service_code) ?? "",
      objection_type: text(item.objection_type) ?? null,
      objection_reason: text(item.objection_reason) ?? null,
      status: text(item.status) ?? "unknown",
      created_at: text(item.created_at) ?? text(item.submitted_at) ?? "",
      first_responded_at: text(item.first_responded_at) ?? null,
      processed_at:
        "processed_at" in item
          ? (text(item.processed_at) ?? null)
          : (text(last?.created_at) ?? text(item.updated_at) ?? null),
      admin_response:
        text(item.admin_response) ??
        (typeof last?.reason === "string" && last.reason ? last.reason : null),
      rejection_reason: text(item.rejection_reason) ?? null,
    };
  }

  private async searchState(
    open: OpenApp,
    args: Record<string, unknown>,
    base: ReadAppState,
  ): Promise<ReadAppState> {
    const searchTool = this.grantedTool(open, open.app.operations.search);
    const statisticsTool = open.app.operations.statistics
      ? this.grantedTool(open, open.app.operations.statistics)
      : null;
    const requestedDecision = text(args.decision);
    const decision =
      requestedDecision && ["all", "approved", "rejected"].includes(requestedDecision)
        ? requestedDecision
        : "all";
    const requestedYear = text(args.year);
    const year = requestedYear && /^\d{4}$/.test(requestedYear) ? requestedYear : undefined;
    const page = positiveInt(args.page, 1, 100);
    const pageSize = positiveInt(args.page_size, 10, 50);
    const query = text(args.search);
    const callArgs = {
      ...(query ? { search: query } : {}),
      decision,
      ...(year ? { year } : {}),
      page,
      page_size: pageSize,
    };
    const [searchRaw, statsRaw] = await Promise.all([
      this.mcp.call(open.connection, searchTool.name, callArgs),
      statisticsTool
        ? this.mcp.call(open.connection, statisticsTool.name, {})
        : Promise.resolve(null),
    ]);
    const data = unwrap(searchRaw);
    const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
    const statistics = statsRaw ? unwrap(statsRaw) : undefined;
    return {
      ...base,
      status: items.length > 0 ? "ok" : "empty",
      items: items.slice(0, 50).map((item) => ({
        ticket_number: text(item.ticket_number),
        rincian_informasi: text(item.rincian_informasi) ?? "",
        status: text(item.status) ?? "unknown",
        created_at: text(item.created_at) ?? "",
        processed_at: text(item.processed_at) ?? "",
      })),
      ...(statistics ? { statistics } : {}),
      page: typeof data.page === "number" ? data.page : page,
      page_size: typeof data.page_size === "number" ? data.page_size : pageSize,
      total_items: typeof data.total === "number" ? data.total : items.length,
      total_pages:
        typeof data.total_pages === "number"
          ? data.total_pages
          : Math.ceil((typeof data.total === "number" ? data.total : items.length) / pageSize),
      years: Array.isArray(data.years)
        ? (data.years as number[]).filter((entry) => typeof entry === "number")
        : [],
      query: {
        ...(query ? { search: query } : {}),
        decision,
        ...(year ? { year } : {}),
      },
    };
  }
}
