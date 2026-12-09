import "server-only";

import {
  ModelRefusalError,
  RunState,
  run,
  type AgentInputItem,
  type Session,
} from "@openai/agents";
import { ensureGovAgentSdkBootstrap } from "./sdk-bootstrap";
import { buildGovConversationAgent, type AgentFactoryDeps, type RunControl } from "./agent-factory";
import { handleMutationInterruption, initialGateState, transitionGate } from "./gatekeeper";
import { submitToolName } from "./skill-tools";
import { mapSdkStreamEvent } from "./stream-mapper";
import { GovConversationSession, type StoredConversationMessage } from "./conversation-session";
import { type answerInformation } from "@/lib/lightrag/information";
import type { DispatchMutationFn } from "./mutation-dispatch";
import type { TurnAttachment, PreparedTurnModelInput } from "./attachments/runtime";
import { buildTurnModelInput } from "./attachments/runtime";
import {
  isUnreadableAttachmentContext,
  isUnreadableAttachmentReadRequest,
  UNREADABLE_ATTACHMENT_MESSAGE,
} from "./attachments/routing";
import { serializeRunStateWithoutBinary } from "./run-state-sanitizer";
import type { PreparedAttachment } from "./attachments/repository";
import { toGovAgentModelToolName, toGovAgentStreamToolName } from "./tool-names";
import type {
  Citation,
  GateState,
  PromptDescriptor,
  PublicWorkflowState,
  StreamEvent,
  TurnInput,
  SkillActivationState,
} from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { Model } from "@openai/agents";
import { parseExplicitSkillMention, type GovSkillRegistry } from "./skill-runtime";
import type { SkillResourceReader } from "./skill-resource-repository";

export type NewSafeMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "committed";
  attachmentIds: string[];
  citations: Citation[];
};

export type SafeAuditEvent = {
  action: string;
  state: string;
  timestamp: string;
  correlationId?: string;
};

export type TurnBoundary = {
  gateState: GateState;
  runState: string | null;
  publicState: PublicWorkflowState;
  events: StreamEvent[];
  messages: NewSafeMessage[];
  audit: SafeAuditEvent;
  terminal: boolean;
  mutationOutcome: "none" | "known" | "unknown";
  skillState: SkillActivationState;
};

export type TurnRunnerDeps = {
  model?: Model;
  session?: Session;
  dispatch: DispatchMutationFn;
  validateSubmission: (input: {
    operation: string;
    arguments: Record<string, unknown>;
    preparedAttachments: PreparedAttachment[];
    signal: AbortSignal;
  }) => Promise<
    | { status: "valid"; fingerprint: string }
    | { status: "invalid"; message: string }
    | { status: "unavailable"; message: string }
  >;
  answerInformation?: typeof answerInformation;
  mcpServerFactory?: AgentFactoryDeps["mcpServerFactory"];
  listLinkedFormAttachments: (input: {
    conversationId: string;
    operation: string;
  }) => Promise<Array<{ attachmentId: string; fieldKey: string }>>;
  listPreparedAttachments: (input: {
    conversationId: string;
    operation: string;
    reviewVersion?: number;
    lockedOnly?: boolean;
  }) => Promise<PreparedAttachment[]>;
  lockAttachmentReview: (input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }) => Promise<void>;
  invalidateAttachmentReview: (input: {
    conversationId: string;
    operation: string;
    reviewVersion: number;
  }) => Promise<void>;
  readAttachments: (input: { query: string; attachmentIds: string[] }) => Promise<{
    text: string;
    citations: Citation[];
    images?: Array<{
      attachmentId: string;
      dataUrl: string;
      mimeType: string;
    }>;
  }>;
  prepareAttachments: (input: {
    operation: string;
    assignments: Array<{
      attachmentId: string;
      fieldKey: string;
    }>;
  }) => Promise<
    | string
    | {
        message: string;
        reviewVersion?: number;
      }
  >;
  loadHistory: (conversationId: string) => Promise<StoredConversationMessage[]>;
};

// NIK is accepted in the citizen's own message, but it must never be copied
// into an assistant message or the persisted conversation projection. The
// model is instructed not to echo it; this boundary is defense in depth for
// model output that ignores that instruction.
const NIK_PATTERN = /\b\d{16}\b/g;

type SafeStatusPage = {
  items: Array<{
    ticket_number: string;
    service_code: string;
    status: string;
    applicant?: string;
    rincian_informasi?: string;
    created_at?: string;
    submitted_at?: string;
    updated_at?: string;
    processed_at?: string;
    admin_response?: string;
  }>;
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
};

export function redactNiksFromAssistantText(text: string): string {
  return text.replace(NIK_PATTERN, "(disamarkan)");
}

function parseStatusPageOutput(value: unknown): SafeStatusPage | null {
  let parsed = value;
  if (Array.isArray(parsed)) {
    const text = (parsed as unknown[])
      .flatMap((entry) =>
        entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string"
          ? [entry.text]
          : [],
      )
      .join("");
    parsed = text;
  }
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as { type?: unknown }).type === "text" &&
    typeof (parsed as { text?: unknown }).text === "string"
  ) {
    return parseStatusPageOutput((parsed as { text: string }).text);
  }
  // The MCP SDK returns a CallToolResult object in production, while the
  // gateway/tests may expose its content blocks as a bare array. Unwrap both
  // representations before validating the trusted status-page envelope.
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const result = parsed as { content?: unknown; structuredContent?: unknown };
    if (Array.isArray(result.content)) {
      const text = (result.content as unknown[])
        .flatMap((entry) =>
          entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string"
            ? [entry.text]
            : [],
        )
        .join("");
      if (text) return parseStatusPageOutput(text);
    }
    if (result.structuredContent !== undefined) {
      return parseStatusPageOutput(result.structuredContent);
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const envelope = parsed as Record<string, unknown>;
  const data =
    envelope.success === true && envelope.data && typeof envelope.data === "object"
      ? envelope.data
      : parsed;
  if (typeof data !== "object" || Array.isArray(data)) return null;
  const page = data as Record<string, unknown>;
  if (
    !Array.isArray(page.items) ||
    typeof page.page !== "number" ||
    typeof page.page_size !== "number" ||
    typeof page.total_items !== "number" ||
    typeof page.total_pages !== "number"
  )
    return null;
  const items: SafeStatusPage["items"] = [];
  for (const candidate of page.items) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const item = candidate as Record<string, unknown>;
    // Institution adapters do not all expose the same service discriminator.
    // The PPID adapter identifies records with `record_type` and returns the
    // requested information in `rincian_informasi`; normalize that safe shape
    // to the common status-page contract instead of discarding a valid result.
    if (typeof item.ticket_number !== "string" || typeof item.status !== "string") return null;
    const serviceCode =
      typeof item.service_code === "string"
        ? item.service_code
        : typeof item.record_type === "string"
          ? item.record_type
          : null;
    if (!serviceCode) return null;
    items.push({
      ticket_number: item.ticket_number,
      service_code: serviceCode,
      status: item.status,
      ...(typeof item.applicant === "string" ? { applicant: item.applicant } : {}),
      ...(typeof item.rincian_informasi === "string"
        ? { rincian_informasi: item.rincian_informasi }
        : {}),
      ...(typeof item.created_at === "string" ? { created_at: item.created_at } : {}),
      ...(typeof item.submitted_at === "string" ? { submitted_at: item.submitted_at } : {}),
      ...(typeof item.updated_at === "string" ? { updated_at: item.updated_at } : {}),
      ...(typeof item.processed_at === "string" ? { processed_at: item.processed_at } : {}),
      ...(typeof item.admin_response === "string" ? { admin_response: item.admin_response } : {}),
    });
  }
  if (page.total_items > 0 && items.length === 0) return null;
  return {
    items,
    page: page.page,
    page_size: page.page_size,
    total_items: page.total_items,
    total_pages: page.total_pages,
  };
}

function statusToolNameOf(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const rawItem = (item as { rawItem?: unknown }).rawItem;
  if (!rawItem || typeof rawItem !== "object") return null;
  const name = (rawItem as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

function statusToolAliases(tool: LiveGovAgent["tools"][number]): string[] {
  const namespace = tool.name.split(/[./:]/, 1)[0]?.toLowerCase() ?? "";
  const knownAliases: Record<string, string[]> = {
    dpmptsp: ["dpmptsp", "dpm"],
    dukcapil: ["dukcapil", "dkp"],
    ppid: ["ppid"],
  };
  return knownAliases[namespace] ?? (namespace ? [namespace] : []);
}

function statusToolForHistory(
  live: LiveGovAgent,
  history: StoredConversationMessage[],
): LiveGovAgent["tools"][number] | null {
  const candidates = live.tools.filter(
    (tool) =>
      tool.available &&
      (tool.operationRole === "status" ||
        /status|lookup/i.test(`${tool.name} ${tool.runtimeName}`)),
  );
  const historyText = history
    .map((message) => message.content)
    .join(" ")
    .toLowerCase();
  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    const candidateAliases = statusToolAliases(candidates[0]);
    const historySignals = live.tools
      .filter((tool) => /status|lookup/i.test(`${tool.name} ${tool.runtimeName}`))
      .flatMap(statusToolAliases)
      .filter(
        (alias, index, aliases) => aliases.indexOf(alias) === index && historyText.includes(alias),
      );
    return historySignals.some((signal) => !candidateAliases.includes(signal))
      ? null
      : candidates[0];
  }
  const matches = candidates.filter((tool) =>
    statusToolAliases(tool).some((alias) => historyText.includes(alias)),
  );
  return matches.length === 1 ? matches[0] : null;
}

type StatusPageEventResult = { isStatusTool: boolean; page: SafeStatusPage | null };

function statusPageFromEvent(event: unknown, live: LiveGovAgent): StatusPageEventResult {
  if (!event || typeof event !== "object") return { isStatusTool: false, page: null };
  const candidate = event as { type?: unknown; name?: unknown; item?: unknown };
  if (candidate.type !== "run_item_stream_event" || candidate.name !== "tool_output")
    return { isStatusTool: false, page: null };
  const item = candidate.item as { output?: unknown } | undefined;
  const toolName = statusToolNameOf(item);
  if (!toolName) return { isStatusTool: false, page: null };
  const statusTool = live.tools.find(
    (tool) =>
      (tool.operationRole === "status" ||
        /status|lookup/i.test(`${tool.name} ${tool.runtimeName}`)) &&
      (tool.name === toolName ||
        toGovAgentModelToolName(tool.name) === toolName ||
        tool.runtimeName === toolName),
  );
  if (!statusTool) return { isStatusTool: false, page: null };
  return { isStatusTool: true, page: parseStatusPageOutput(item?.output) };
}

function statusAnswerMatchesPage(text: string, page: SafeStatusPage): boolean {
  const knownTickets = new Set(page.items.map((item) => item.ticket_number));
  const mentionedTickets = [
    ...text.matchAll(/(?:nomor tiket|ticket(?: number)?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]*)/gi),
  ]
    .map((match) => match[1])
    .filter((ticket): ticket is string => typeof ticket === "string");
  if (page.items.length === 0 && page.total_items === 0) {
    return (
      mentionedTickets.length === 0 &&
      /\b(tidak ditemukan|tidak ada|belum ada|tidak memiliki)\b/i.test(text)
    );
  }
  if (page.items.some((item) => !text.includes(item.ticket_number))) return false;
  return mentionedTickets.every((ticket) => knownTickets.has(ticket));
}

function formatStatusPage(page: SafeStatusPage): string {
  const statusLabels: Record<string, string> = {
    approved: "Disetujui",
    submitted: "Diterima",
    pending: "Menunggu pemeriksaan",
    processing: "Sedang diproses",
    rejected: "Ditolak",
    completed: "Selesai",
  };
  const formatTimestamp = (value: string): string => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat("id-ID", {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: "Asia/Jakarta",
    }).format(date);
  };
  const lines = [
    `Berikut status permohonan yang ditemukan (halaman ${String(page.page)} dari ${String(page.total_pages)}):`,
  ];
  if (page.items.length === 0) {
    lines.push("Tidak ditemukan riwayat status pada pencarian ini.");
    return lines.join("\n");
  }
  for (const item of page.items) {
    lines.push(`- Nomor tiket: ${item.ticket_number}`);
    lines.push(`  Status: ${statusLabels[item.status.toLowerCase()] ?? item.status}.`);
    if (item.rincian_informasi) lines.push(`  Informasi yang diminta: ${item.rincian_informasi}.`);
    const submittedAt = item.submitted_at ?? item.created_at ?? item.updated_at;
    if (submittedAt) lines.push(`  Diajukan: ${formatTimestamp(submittedAt)} WIB.`);
    if (item.processed_at) lines.push(`  Diproses: ${formatTimestamp(item.processed_at)} WIB.`);
    if (item.admin_response) lines.push(`  Keterangan PPID: ${item.admin_response}`);
  }
  if (page.page < page.total_pages) {
    lines.push("Masih ada riwayat di halaman berikutnya. Saya dapat menampilkannya jika Anda mau.");
  } else {
    lines.push("Ini seluruh riwayat yang ditemukan.");
  }
  return lines.join("\n");
}

function statusLookupUnavailableMessage(): string {
  return "Status belum dapat diverifikasi dari layanan instansi. Silakan coba lagi.";
}

function isStatusContinuationRequest(text: string): boolean {
  return /\b(halaman\s+berikut(?:nya)?|lanjutan|sisa\s+riwayat|next\s+page)\b/i.test(text);
}

function nextStatusPageFromHistory(history: StoredConversationMessage[]): number {
  for (const message of [...history].reverse()) {
    if (message.role !== "assistant") continue;
    const match = message.content.match(/halaman\s+(\d+)\s+dari\s+(\d+)/i);
    if (match) return Number(match[1]) + 1;
  }
  return 2;
}

function lastNikFromHistory(history: StoredConversationMessage[]): string | null {
  for (const message of [...history].reverse()) {
    if (message.role !== "user") continue;
    const match = message.content.match(/\b\d{16}\b/);
    if (match) return match[0];
  }
  return null;
}

function parseApprovalArguments(raw: unknown): Record<string, unknown> {
  try {
    const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function newMessage(
  role: "user" | "assistant",
  content: string,
  citations: NewSafeMessage["citations"] = [],
  attachmentIds: string[] = [],
): NewSafeMessage {
  return {
    id: crypto.randomUUID(),
    role,
    content,
    status: "committed",
    attachmentIds,
    citations,
  };
}

function finalMutationMessage(result: RunControl["mutationResult"], modelText: string): string {
  if (!result) return modelText;
  if (result.outcome === "handoff") return result.message;
  if (result.outcome === "submitted" && result.ticketNumber) {
    return modelText.includes(result.ticketNumber) ? modelText : result.message;
  }
  return modelText;
}

function shouldRefuseUnreadableAttachmentRead(input: {
  turn: TurnInput;
  attachments: TurnAttachment[];
}): boolean {
  return (
    input.turn.type === "message" &&
    input.attachments.length > 0 &&
    isUnreadableAttachmentReadRequest(input.turn.text) &&
    input.attachments.every((attachment) => isUnreadableAttachmentContext(attachment.contextState))
  );
}

export async function runGovAgentTurn(input: {
  gateState: GateState | null;
  runState: string | null;
  turn: TurnInput;
  live: LiveGovAgent;
  conversationId: string;
  correlationId: string;
  signal: AbortSignal;
  attachments: TurnAttachment[];
  availableAttachments?: TurnAttachment[];
  deps: TurnRunnerDeps;
  skillRuntime?: GovSkillRegistry;
  skillResourceReader?: SkillResourceReader;
  skillActivationVersion?: number;
  onEvent?: (event: StreamEvent) => void;
}): Promise<TurnBoundary> {
  ensureGovAgentSdkBootstrap();
  const {
    live,
    conversationId,
    correlationId,
    signal,
    attachments,
    availableAttachments = attachments,
    deps,
  } = input;

  const events: StreamEvent[] = [];
  const emit = (event: StreamEvent) => {
    events.push(event);
    input.onEvent?.(event);
  };

  const messages: NewSafeMessage[] = [];
  let gate: GateState = input.gateState ?? initialGateState();
  let publicState: PublicWorkflowState = "active";
  let terminal = false;
  let mutationOutcome: TurnBoundary["mutationOutcome"] = "none";
  let serializedRunState: string | null = null;
  let lastFinalOutput: unknown = "";
  let lastStatusPage: SafeStatusPage | null = null;
  let statusLookupInvalid = false;

  // Read through closures so control-flow analysis does not assume these are
  // still at their initial values: both are assigned inside async callbacks
  // (driveRun/consumeSdkEvent) that run earlier in this turn.
  const runStateNotSerialized = () => serializedRunState === null;
  const statusPageNotLoaded = () => lastStatusPage === null;

  const finish = (overrides?: Partial<TurnBoundary>): TurnBoundary => ({
    gateState: gate,
    runState: serializedRunState,
    publicState,
    events,
    messages,
    audit: {
      action: terminal ? "turn_terminal" : "turn_pending",
      state: publicState,
      timestamp: new Date().toISOString(),
      correlationId,
    },
    terminal,
    mutationOutcome,
    skillState: input.skillRuntime?.getState() ?? { schemaVersion: 1, activations: [] },
    ...overrides,
  });

  const failSnapshotInvalid = (): TurnBoundary => {
    publicState = "failed";
    terminal = true;
    gate = initialGateState();
    emit({ version: 1, type: "error", code: "SNAPSHOT_INVALID", retryable: false });
    return finish({ gateState: gate, runState: null });
  };

  const emitState = (state: PublicWorkflowState) => {
    if (state === publicState) return;
    publicState = state;
    emit({ version: 1, type: "state", state });
  };

  const emitPrompt = (prompt: PromptDescriptor) => {
    emit({ version: 1, type: "prompt", prompt });
  };

  const control: RunControl = {
    handoffRequested: null,
    knowledgeAnswer: null,
    attachmentAnswer: null,
    mutationOutcome: null,
    mutationResult: null,
  };
  const refuseUnreadableAttachmentRead = shouldRefuseUnreadableAttachmentRead({
    turn: input.turn,
    attachments,
  });
  const gateRef = { current: gate };
  const submitToolNames = new Set(
    live.tools
      .filter((tool) => tool.available && tool.mutation)
      .map((tool) => submitToolName(tool.runtimeName)),
  );

  if (input.skillRuntime && input.turn.type === "message") {
    const explicitName = parseExplicitSkillMention(input.turn.text);
    if (explicitName) {
      emit({ version: 1, type: "tool_status", tool: "activate_skill", status: "started" });
      const activation = input.skillRuntime.activate(
        explicitName,
        input.skillActivationVersion ?? 0,
      );
      emit({
        version: 1,
        type: "tool_status",
        tool: "activate_skill",
        status: activation.kind === "unavailable" ? "failed" : "succeeded",
      });
    }
  }
  const built = buildGovConversationAgent({
    live,
    conversationId,
    gate: gateRef,
    attachments,
    availableAttachments,
    signal,
    sink: { emit },
    control,
    deps: {
      dispatch: deps.dispatch,
      answerInformation: deps.answerInformation,
      mcpServerFactory: deps.mcpServerFactory,
      model: deps.model,
      readAttachments: deps.readAttachments,
      prepareAttachments: deps.prepareAttachments,
      skillRuntime: input.skillRuntime,
      skillResourceReader: input.skillResourceReader,
      skillActivationVersion: input.skillActivationVersion,
    },
  });
  const session =
    deps.session ??
    new GovConversationSession({
      sessionId: conversationId,
      load: () => deps.loadHistory(conversationId),
    });

  const recoverStatusContinuation = async (): Promise<{
    attempted: boolean;
    page: SafeStatusPage | null;
  }> => {
    if (input.turn.type !== "message" || !isStatusContinuationRequest(input.turn.text)) {
      return { attempted: false, page: null };
    }
    const history = await deps.loadHistory(conversationId);
    const nik = lastNikFromHistory(history);
    if (!nik) return { attempted: true, page: null };
    const statusTool = statusToolForHistory(live, history);
    if (!statusTool) return { attempted: true, page: null };
    const endpointIndex = live.mcpEndpoints.findIndex(
      (endpoint) => endpoint.connectionId === statusTool.connectionId,
    );
    const server = endpointIndex >= 0 ? built.mcpServers[endpointIndex] : undefined;
    if (!server) return { attempted: true, page: null };
    try {
      const output = await server.callTool(statusTool.name, {
        nik,
        page: nextStatusPageFromHistory(history),
        page_size: 5,
      });
      return { attempted: true, page: parseStatusPageOutput(output) };
    } catch {
      return { attempted: true, page: null };
    }
  };

  const consumeSdkEvent = (sdkEvent: Parameters<typeof mapSdkStreamEvent>[0]) => {
    const statusOutput = statusPageFromEvent(sdkEvent, live);
    if (statusOutput.isStatusTool) {
      statusLookupInvalid = statusOutput.page === null;
      if (statusOutput.page) lastStatusPage = statusOutput.page;
    }
    for (const mapped of mapSdkStreamEvent(sdkEvent, { submitToolNames })) emit(mapped);
  };

  const resumeWithDecision = async (
    decision: "approve" | { rejectWith: string },
  ): Promise<void> => {
    let state: RunState<unknown, never>;
    try {
      if (input.runState === null) throw new SnapshotInvalidError();
      state = await RunState.fromString(built.agent as never, input.runState);
    } catch {
      throw new SnapshotInvalidError();
    }
    const interruptions = state.getInterruptions();
    if (interruptions.length === 0) {
      throw new SnapshotInvalidError();
    }
    if (decision !== "approve") {
      for (const interruption of interruptions) {
        state.reject(interruption, { message: decision.rejectWith });
      }
    }
    await driveRun(state);
  };

  const driveRun = async (
    runInput: string | RunState<unknown, never> | AgentInputItem[],
  ): Promise<void> => {
    const runOptions = {
      stream: true as const,
      session,
      maxTurns: null,
      signal,
    };
    let stream = await run(built.agent, runInput as never, {
      ...runOptions,
    });
    for await (const sdkEvent of stream) {
      consumeSdkEvent(sdkEvent);
    }
    await stream.completed;
    lastFinalOutput = stream.finalOutput;

    while (stream.interruptions.length > 0) {
      const interruption = stream.interruptions[0];
      const operation =
        live.tools.find(
          (candidate) =>
            candidate.mutation && submitToolName(candidate.runtimeName) === interruption.name,
        )?.runtimeName ?? null;
      if (!operation) {
        stream.state.reject(interruption, {
          message: "Tool ini tidak tersedia untuk warga.",
        });
      } else {
        const args = parseApprovalArguments((interruption as { arguments?: unknown }).arguments);
        const prepared = await deps.listPreparedAttachments({
          conversationId,
          operation,
          ...(gateRef.current.reviewVersion > 0
            ? { reviewVersion: gateRef.current.reviewVersion }
            : {}),
        });
        const validation = await deps.validateSubmission({
          operation,
          arguments: args,
          preparedAttachments: prepared,
          signal,
        });
        if (validation.status !== "valid") {
          stream.state.reject(interruption, { message: validation.message });
          stream = await run(built.agent, stream.state, runOptions);
          for await (const sdkEvent of stream) {
            consumeSdkEvent(sdkEvent);
          }
          await stream.completed;
          lastFinalOutput = stream.finalOutput;
          continue;
        }
        const linked = await deps.listLinkedFormAttachments({ conversationId, operation });
        const { gate: updated, decision } = handleMutationInterruption({
          gate: gateRef.current,
          live,
          operation,
          args,
          linkedDocumentFieldKeys: linked.map((entry) => entry.fieldKey),
          preparedAttachments: prepared,
          validationFingerprint: validation.fingerprint,
        });
        gateRef.current = updated;
        if (decision.kind === "reject") {
          emit({
            version: 1,
            type: "tool_status",
            tool: toGovAgentStreamToolName(interruption.name ?? "submit"),
            status: "started",
          });
          stream.state.reject(interruption, { message: decision.message });
        } else if (decision.kind === "prompt") {
          emit({
            version: 1,
            type: "tool_status",
            tool: toGovAgentStreamToolName(interruption.name ?? "submit"),
            status: "started",
          });
          emitState(decision.publicState);
          emitPrompt(decision.prompt);
          serializedRunState = serializeRunStateWithoutBinary({
            toString: () => stream.state.toString(),
          });
          return;
        } else if (decision.kind === "approve-and-resume") {
          emitState("executing_tool");
          if (gateRef.current.operation && gateRef.current.reviewVersion > 0) {
            await deps.lockAttachmentReview({
              conversationId,
              operation: gateRef.current.operation,
              reviewVersion: gateRef.current.reviewVersion,
            });
          }
          stream.state.approve(interruption);
          // The approved interruption is resumed through the SDK so the
          // submit tool's execute function dispatches the MCP call and returns
          // its result to the model. A validation_failed result is therefore a
          // normal tool turn: the model can correct the arguments and emit a
          // fresh submit call, while the safety gate will re-review changed
          // arguments before the next mutation.
        }
      }
      stream = await run(built.agent, stream.state, runOptions);
      for await (const sdkEvent of stream) {
        consumeSdkEvent(sdkEvent);
      }
      await stream.completed;
      lastFinalOutput = stream.finalOutput;
    }
  };

  try {
    if (!refuseUnreadableAttachmentRead) await built.connect();
    try {
      let preparedForTransition: PreparedAttachment[] | undefined;
      if (
        (gateRef.current.pendingPrompt?.kind === "review_consent" ||
          gateRef.current.pendingPrompt?.kind === "consent") &&
        gateRef.current.operation
      ) {
        preparedForTransition = await deps.listPreparedAttachments({
          conversationId,
          operation: gateRef.current.operation,
          ...(gateRef.current.reviewVersion > 0
            ? { reviewVersion: gateRef.current.reviewVersion }
            : {}),
        });
      }
      const { gate: transitioned, transition } = transitionGate({
        gate: gateRef.current,
        live,
        turn: input.turn,
        preparedAttachments: preparedForTransition,
      });
      gateRef.current = transitioned;
      gate = transitioned;

      if (transition.kind === "invalid-turn") {
        if (transition.prompt) emitPrompt(transition.prompt);
        publicState = gateRef.current.pendingPrompt
          ? publicStateFor(gateRef.current.pendingPrompt)
          : "active";
        return finish();
      }

      if (transition.kind === "prompt") {
        emitState(transition.publicState);
        emitPrompt(transition.prompt);
        serializedRunState = input.runState;
        return finish();
      }

      if (transition.kind === "approve-and-resume") {
        emitState("executing_tool");

        // Chat replies reach this branch only after the review summary has been
        // accepted. Lock the persisted review immediately before dispatch,
        // regardless of whether the boundary was typed or free-chat.
        if (gateRef.current.operation && gateRef.current.reviewVersion > 0) {
          try {
            await deps.lockAttachmentReview({
              conversationId,
              operation: gateRef.current.operation,
              reviewVersion: gateRef.current.reviewVersion,
            });
          } catch (lockError) {
            // Lock failure - reload current assignments and re-prompt
            const prepared = await deps.listPreparedAttachments({
              conversationId,
              operation: gateRef.current.operation,
            });
            gateRef.current.checklist.reviewAcknowledged = false;
            gateRef.current.checklist.consentRecorded = false;
            gateRef.current.checklist.confirmationAccepted = false;
            gateRef.current.consentId = null;
            gateRef.current.pendingPrompt = null;
            gateRef.current.validationFingerprint = null;
            const { decision: reloadDecision } = handleMutationInterruption({
              gate: gateRef.current,
              live,
              operation: gateRef.current.operation,
              args: gateRef.current.pendingArguments ?? {},
              linkedDocumentFieldKeys: prepared.map((entry) => entry.fieldKey),
              preparedAttachments: prepared,
            });
            gate = gateRef.current;
            if (reloadDecision.kind === "prompt") {
              emitState(reloadDecision.publicState);
              emitPrompt(reloadDecision.prompt);
              serializedRunState = input.runState;
              return finish();
            }
            throw lockError;
          }
        }

        if (input.runState === null) throw new SnapshotInvalidError();
        await resumeWithDecision("approve");
      } else if (transition.kind === "reject-and-resume") {
        // Invalidate review on rejection/edit.
        if (
          gateRef.current.operation &&
          gateRef.current.reviewVersion > 0 &&
          (gateRef.current.pendingPrompt?.kind === "review" ||
            gateRef.current.pendingPrompt?.kind === "review_consent")
        ) {
          await deps
            .invalidateAttachmentReview({
              conversationId,
              operation: gateRef.current.operation,
              reviewVersion: gateRef.current.reviewVersion,
            })
            .catch(() => {});
        }
        await resumeWithDecision({ rejectWith: transition.message });
      } else {
        if (input.turn.type === "message") {
          const preservedRunState = input.runState;
          messages.push(newMessage("user", input.turn.text, [], input.turn.attachmentIds));

          if (refuseUnreadableAttachmentRead) {
            messages.push(newMessage("assistant", UNREADABLE_ATTACHMENT_MESSAGE));
          } else if (attachments.length > 0 || availableAttachments.length > 0) {
            const preparedInput: PreparedTurnModelInput = buildTurnModelInput({
              text: input.turn.text,
              conversationId,
              attachments,
              availableAttachments,
              currentTurnAttachmentIds: input.turn.attachmentIds,
            });
            try {
              await driveRun(preparedInput.input);
            } finally {
              preparedInput.cleanup();
            }
          } else {
            await driveRun(input.turn.text);
          }

          if (runStateNotSerialized() && gateRef.current.pendingPrompt !== null) {
            emitState(publicStateFor(gateRef.current.pendingPrompt));
            serializedRunState = preservedRunState;
          }
        }
      }

      if (statusPageNotLoaded()) {
        const recovery = await recoverStatusContinuation();
        if (recovery.attempted) {
          statusLookupInvalid = recovery.page === null;
          if (recovery.page) lastStatusPage = recovery.page;
        }
      }

      if (serializedRunState !== null) {
        return finish();
      }

      if (control.handoffRequested) {
        emit({
          version: 1,
          type: "prompt",
          prompt: { kind: "handoff", reason: control.handoffRequested.reason },
        });
        emitState("handoff");
        terminal = true;
      } else if (control.mutationOutcome === "submitted") {
        emit({
          version: 1,
          type: "tool_status",
          tool: toGovAgentStreamToolName(gateRef.current.operation ?? "submit"),
          status: "succeeded",
        });
        emitState("completed");
        terminal = true;
        mutationOutcome = "known";
      } else if (control.mutationOutcome === "handoff") {
        emit({
          version: 1,
          type: "tool_status",
          tool: toGovAgentStreamToolName(gateRef.current.operation ?? "submit"),
          status: "unknown",
        });
        emit({ version: 1, type: "error", code: "MUTATION_UNKNOWN", retryable: false });
        emit({
          version: 1,
          type: "prompt",
          prompt: {
            kind: "handoff",
            reason: "Hasil pengajuan tidak dapat dipastikan; diteruskan ke petugas.",
          },
        });
        emitState("handoff");
        terminal = true;
        mutationOutcome = "unknown";
      }

      const cancelled =
        transition.kind === "reject-and-resume" &&
        control.mutationOutcome === null &&
        !control.handoffRequested;
      if (cancelled) {
        emitState("completed");
        terminal = true;
      }

      const modelText = typeof lastFinalOutput === "string" ? lastFinalOutput : "";
      const groundedStatusText = lastStatusPage
        ? !statusAnswerMatchesPage(modelText, lastStatusPage)
          ? formatStatusPage(lastStatusPage)
          : modelText
        : statusLookupInvalid
          ? statusLookupUnavailableMessage()
          : modelText;
      const assistantText = redactNiksFromAssistantText(
        control.knowledgeAnswer?.text ||
          finalMutationMessage(control.mutationResult, groundedStatusText),
      );

      const citations: NewSafeMessage["citations"] = [];

      if (control.attachmentAnswer?.citations) {
        citations.push(...control.attachmentAnswer.citations);
      }
      if (control.knowledgeAnswer?.citations) {
        citations.push(...control.knowledgeAnswer.citations);
      }

      if (assistantText.trim().length > 0 || citations.length > 0) {
        messages.push(newMessage("assistant", assistantText, citations));
      }

      if (terminal || cancelled) {
        gate = initialGateState();
        gateRef.current = gate;
      }
      return finish();
    } finally {
      await built.close();
    }
  } catch (error) {
    if (error instanceof SnapshotInvalidError) {
      return failSnapshotInvalid();
    }
    if (error instanceof ModelRefusalError) {
      if (lastStatusPage) {
        terminal = true;
        publicState = "active";
        messages.push(
          newMessage("assistant", redactNiksFromAssistantText(formatStatusPage(lastStatusPage))),
        );
        return finish({ runState: null });
      }
      if (statusLookupInvalid) {
        terminal = true;
        publicState = "active";
        messages.push(newMessage("assistant", statusLookupUnavailableMessage()));
        return finish({ runState: null });
      }
      emit({ version: 1, type: "error", code: "INTERNAL_ERROR", retryable: true });
      return finish({ runState: null });
    }
    if (!isModelConnectivityError(error) && !isRetryableDependencyError(error)) {
      throw error;
    }
    if (!events.some((event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE")) {
      emit({ version: 1, type: "error", code: "OLLAMA_UNAVAILABLE", retryable: true });
    }
    return finish({ runState: null });
  }
}

function isModelConnectivityError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    message.includes("fetch") ||
    message.includes("econnrefused") ||
    message.includes("etimedout") ||
    message.includes("timeout") ||
    message.includes("connection") ||
    message.includes("socket")
  );
}

function isRetryableDependencyError(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return (
    code === "DEPENDENCY_UNAVAILABLE" || message.toUpperCase().includes("DEPENDENCY_UNAVAILABLE")
  );
}

class SnapshotInvalidError extends Error {}

function publicStateFor(prompt: PromptDescriptor): PublicWorkflowState {
  if (prompt.kind === "consent" || prompt.kind === "review_consent") return "awaiting_consent";
  if (prompt.kind === "review") return "awaiting_review";
  if (prompt.kind === "confirmation") return "awaiting_confirmation";
  return "active";
}
