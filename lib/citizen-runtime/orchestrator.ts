import type { RuntimePorts } from "@/lib/runtime/ports";
import type { RuntimeState, CitizenTurnResult, Citation } from "@/lib/runtime/types";

type AgentInfo = {
  id: string;
  name: string;
  institutionId: string;
  institutionName: string;
};

type PromptUnion =
  | { type: "clarification"; question: string }
  | { type: "consent"; consentId: string; purpose: string; fields: string[] }
  | { type: "field"; key: string; label: string; fieldType: string; required: boolean }
  | { type: "review"; fields: Array<{ key: string; label: string; displayValue: string }> }
  | { type: "confirmation"; confirmationId: string; summary: string }
  | { type: "handoff"; reason: string };

type ProcessContext = {
  ticketNumber?: string;
  nik?: string;
  collectedFields?: Record<string, unknown>;
};

type ParsedCommand =
  | { type: "message.send"; text: string }
  | { type: "field.submit"; fieldKey: string; value: unknown }
  | { type: "review.accept" }
  | { type: "review.edit"; fieldKey: string }
  | { type: "action.confirm"; confirmationId: string; accepted: boolean };

const STATUS_KEYWORDS = [
  /\b(status|cek|tracking|progress|follow\s*up)\b/i,
  /\b(permohonan|informasi|tiket|ticket)\b/i,
  /\b(nomor\s*tiket|no\s*tiket|ticket\s*number)\b/i,
];

const SUBMIT_KEYWORDS = [
  /\b(ajukan|daftar|buat|mohon|mengajukan|permohonan\s*baru)\b/i,
  /\b(informasi|rincian|data)\s*(baru|permohonan)\b/i,
];

const SYSTEM_PROMPT_TEMPLATE = `You are Gov-Agent, a government service assistant for {institution}.
Available skills:
- status_permohonan (PPID information request status lookup)
- ajukan_permohonan (PPID information request submission)
- informasi_ppid (general PPID information and procedures)

When a citizen asks about the status of their information request, route to the PPID agent's status_permohonan skill. Ask for their ticket number or NIK (16-digit national ID number) to look up the status.

When a citizen wants to submit a new PPID information request, route to ajukan_permohonan skill. Guide them through the submission process.

Analyze the user's message and respond with ONLY a JSON object (no other text):
{ "intent": "status_permohonan" | "ajukan_permohonan" | "informasi_ppid" | "unknown", "confidence": 0.0-1.0 }`;

const NIK_PATTERN = /^\d{16}$/;

const PPID_REQUEST_FIELDS = [
  { key: "nama_lengkap", label: "Nama Lengkap", fieldType: "text", required: true },
  { key: "nik", label: "NIK (16 digit)", fieldType: "text", required: true },
  { key: "alamat", label: "Alamat", fieldType: "text", required: true },
  { key: "pekerjaan", label: "Pekerjaan", fieldType: "text", required: true },
  { key: "no_telpon", label: "Nomor Telepon", fieldType: "text", required: true },
  { key: "email", label: "Email", fieldType: "text", required: true },
  { key: "rincian_informasi", label: "Rincian Informasi", fieldType: "text", required: true },
  { key: "tujuan_penggunaan", label: "Tujuan Penggunaan", fieldType: "text", required: true },
  { key: "cara_memperoleh", label: "Cara Memperoleh Informasi", fieldType: "text", required: true },
  { key: "cara_mendapatkan_salinan", label: "Cara Mendapatkan Salinan", fieldType: "text", required: true },
];

const NIK_FIELD_KEY = "nik";

function parseCommand(message: string): ParsedCommand {
  if (message.startsWith("field:")) {
    const eqIdx = message.indexOf("=", 6);
    if (eqIdx > 6) {
      return {
        type: "field.submit",
        fieldKey: message.slice(6, eqIdx),
        value: message.slice(eqIdx + 1),
      };
    }
  }
  if (message === "review:accept") {
    return { type: "review.accept" };
  }
  if (message.startsWith("review:edit:")) {
    return { type: "review.edit", fieldKey: message.slice(12) };
  }
  if (message.startsWith("confirm:")) {
    const rest = message.slice(8);
    const colonIdx = rest.indexOf(":");
    if (colonIdx > 0) {
      return {
        type: "action.confirm",
        confirmationId: rest.slice(0, colonIdx),
        accepted: rest.slice(colonIdx + 1) === "yes",
      };
    }
  }
  return { type: "message.send", text: message };
}

function buildAgentInfo(
  agentId: string,
  name: string,
  institutionId: string,
): AgentInfo {
  return { id: agentId, name, institutionId, institutionName: institutionId };
}

function getFieldLabel(key: string): string {
  const field = PPID_REQUEST_FIELDS.find((f) => f.key === key);
  return field?.label ?? key;
}

function makeReviewFields(
  collectedFields: Record<string, unknown>,
): Array<{ key: string; label: string; displayValue: string }> {
  return PPID_REQUEST_FIELDS.map((f) => ({
    key: f.key,
    label: f.label,
    displayValue: String(collectedFields[f.key] ?? ""),
  }));
}

function makeFieldPrompt(fieldKey: string): PromptUnion {
  const field = PPID_REQUEST_FIELDS.find((f) => f.key === fieldKey);
  return {
    type: "field",
    key: fieldKey,
    label: field?.label ?? fieldKey,
    fieldType: field?.fieldType ?? "text",
    required: field?.required ?? true,
  };
}

export class CitizenOrchestrator {
  constructor(private ports: RuntimePorts) {}

  async processTurn(
    agentId: string,
    institutionId: string,
    state: RuntimeState,
    message: string,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const agent = await this.ports.loadPublishedAgent(agentId, institutionId);
    const agentInfo = buildAgentInfo(agentId, agent.name, institutionId);
    const cmd = parseCommand(message);

    if (state === "discovering") {
      return this.handleDiscovering(agentId, institutionId, agentInfo, cmd, context);
    }

    if (state === "clarifying") {
      return this.handleIdentifierInput(agentId, institutionId, agentInfo, cmd);
    }

    if (state === "collecting") {
      return this.handleCollecting(agentId, institutionId, agentInfo, cmd, context);
    }

    if (state === "reviewing") {
      return this.handleReviewing(agentId, institutionId, agentInfo, cmd, context);
    }

    if (state === "confirmation_pending") {
      return this.handleConfirmationPending(agentId, institutionId, agentInfo, cmd, context);
    }

    if (state === "executing") {
      return this.handleExecuting(agentId, institutionId, agentInfo, cmd, context);
    }

    if (state === "case_created") {
      return this.handleCaseCreated(agentInfo, cmd);
    }

    return {
      revision: 0,
      state: "failed" as RuntimeState,
      agent: agentInfo,
      skill: null,
      message: "Maaf, terjadi kesalahan. Silakan coba lagi.",
      citations: [],
      prompt: null,
      caseReference: null,
      error: {
        code: "INVALID_STATE",
        message: `State tidak dikenal: ${state}`,
        retryable: true,
      },
    };
  }

  private async detectIntent(
    message: string,
    institutionId: string,
  ): Promise<string> {
    try {
      const systemPrompt = SYSTEM_PROMPT_TEMPLATE.replace(
        "{institution}",
        institutionId,
      );
      const result = await this.ports.generateModel(systemPrompt, [
        { role: "user", content: message },
      ]);

      try {
        const parsed = JSON.parse(result.content);
        if (
          parsed.intent &&
          typeof parsed.intent === "string" &&
          ["status_permohonan", "ajukan_permohonan", "informasi_ppid", "unknown"].includes(
            parsed.intent,
          )
        ) {
          return parsed.intent;
        }
      } catch {
        // JSON parse failed, fall through to keyword matching
      }
    } catch {
      // AI unavailable, fall through to keyword matching
    }

    if (STATUS_KEYWORDS.some((p) => p.test(message))) {
      return "status_permohonan";
    }

    if (SUBMIT_KEYWORDS.some((p) => p.test(message))) {
      return "ajukan_permohonan";
    }

    return "unknown";
  }

  private async handleDiscovering(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const text = cmd.type === "message.send" ? cmd.text : "";
    const intent = await this.detectIntent(text, institutionId);

    if (intent === "status_permohonan") {
      const skill = { id: "status_permohonan", name: "status_permohonan" };
      const ticketNumber = context?.ticketNumber;
      const nik = context?.nik;

      if (ticketNumber || nik) {
        return this.performLookup(
          agentId,
          institutionId,
          agentInfo,
          skill,
          ticketNumber,
          nik,
        );
      }

      return {
        revision: 0,
        state: "clarifying" as RuntimeState,
        agent: agentInfo,
        skill,
        message:
          "Untuk mengecek status permohonan, silakan masukkan nomor tiket atau NIK (16 digit) Anda.",
        citations: [],
        prompt: {
          type: "field",
          key: "identifier",
          label: "Nomor Tiket atau NIK",
          fieldType: "text",
          required: true,
        } as PromptUnion,
        caseReference: null,
        error: null,
      };
    }

    if (intent === "ajukan_permohonan") {
      const skill = { id: "informasi_ppid", name: "informasi_ppid" };
      const collectedFields = context?.collectedFields ?? {};

      const firstMissing = PPID_REQUEST_FIELDS.find(
        (f) => collectedFields[f.key] === undefined,
      );

      if (!firstMissing) {
        return {
          revision: 0,
          state: "reviewing" as RuntimeState,
          agent: agentInfo,
          skill,
          message: "Semua data sudah terkumpul. Silakan periksa kembali data Anda.",
          citations: [],
          prompt: {
            type: "review",
            fields: makeReviewFields(collectedFields),
          },
          caseReference: null,
          error: null,
        };
      }

      return {
        revision: 0,
        state: "collecting" as RuntimeState,
        agent: agentInfo,
        skill,
        message: `Silakan masukkan ${firstMissing.label}.`,
        citations: [],
        prompt: makeFieldPrompt(firstMissing.key),
        caseReference: null,
        error: null,
      };
    }

    const skill =
      intent !== "unknown" ? { id: intent, name: intent } : null;
    return {
      revision: 0,
      state: "completed" as RuntimeState,
      agent: agentInfo,
      skill,
      message:
        "Saya siap membantu Anda dengan informasi layanan publik. Silakan tanyakan apa yang Anda butuhkan.",
      citations: [],
      prompt: null,
      caseReference: null,
      error: null,
    };
  }

  private async handleIdentifierInput(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
  ): Promise<CitizenTurnResult> {
    const skill = { id: "status_permohonan", name: "status_permohonan" };
    const text = cmd.type === "message.send" ? cmd.text : "";
    const trimmed = text.trim();

    const isNIK = NIK_PATTERN.test(trimmed);
    const ticketNumber = isNIK ? undefined : trimmed;
    const nik = isNIK ? trimmed : undefined;

    return this.performLookup(
      agentId,
      institutionId,
      agentInfo,
      skill,
      ticketNumber,
      nik,
    );
  }

  private async handleCollecting(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const skill = { id: "informasi_ppid", name: "informasi_ppid" };
    const collectedFields = context?.collectedFields ?? {};

    if (cmd.type === "field.submit") {
      const currentFields = { ...collectedFields, [cmd.fieldKey]: cmd.value };

      const validationArgs: Record<string, unknown> = {};
      for (const field of PPID_REQUEST_FIELDS) {
        if (currentFields[field.key] !== undefined) {
          validationArgs[field.key] = currentFields[field.key];
        }
      }

      try {
        const toolResult = await this.ports.callTool(
          "ppid.validate_information_request",
          validationArgs,
          { agentId, institutionId, caseReference: null },
        );

        const resultData = toolResult.result as {
          ok: boolean;
          data?: { valid: boolean; missing_fields?: string[] };
          error?: { code: string; message: string; retryable: boolean };
        };

        if (!resultData.ok) {
          if (resultData.error?.code === "INVALID_INPUT") {
            const fieldLabel = getFieldLabel(cmd.fieldKey);
            return {
              revision: 0,
              state: "collecting" as RuntimeState,
              agent: agentInfo,
              skill,
              message: `${fieldLabel} tidak valid: ${resultData.error.message}. Silakan coba lagi.`,
              citations: toolResult.citations,
              prompt: makeFieldPrompt(cmd.fieldKey),
              caseReference: null,
              error: null,
            };
          }

          return {
            revision: 0,
            state: "failed" as RuntimeState,
            agent: agentInfo,
            skill,
            message: `Gagal memvalidasi data: ${resultData.error?.message ?? "Terjadi kesalahan"}`,
            citations: toolResult.citations,
            prompt: null,
            caseReference: null,
            error: {
              code: resultData.error?.code ?? "VALIDATION_FAILED",
              message: resultData.error?.message ?? "Validation failed",
              retryable: resultData.error?.retryable ?? true,
            },
          };
        }

        const storedFields = { ...currentFields };
        delete storedFields[NIK_FIELD_KEY];

        await this.ports.writeRuntimeStore(
          `draft:${agentId}:${institutionId}`,
          storedFields,
        );

        const nextField = PPID_REQUEST_FIELDS.find(
          (f) => currentFields[f.key] === undefined,
        );

        if (!nextField) {
          return {
            revision: 0,
            state: "reviewing" as RuntimeState,
            agent: agentInfo,
            skill,
            message: "Semua data sudah terkumpul. Silakan periksa kembali data Anda.",
            citations: toolResult.citations,
            prompt: {
              type: "review",
              fields: makeReviewFields(currentFields),
            },
            caseReference: null,
            error: null,
          };
        }

        return {
          revision: 0,
          state: "collecting" as RuntimeState,
          agent: agentInfo,
          skill,
          message: `Silakan masukkan ${nextField.label}.`,
          citations: toolResult.citations,
          prompt: makeFieldPrompt(nextField.key),
          caseReference: null,
          error: null,
        };
      } catch (error) {
        return {
          revision: 0,
          state: "failed" as RuntimeState,
          agent: agentInfo,
          skill,
          message: "Terjadi kesalahan saat memvalidasi data. Silakan coba lagi.",
          citations: [],
          prompt: null,
          caseReference: null,
          error: {
            code: "VALIDATION_ERROR",
            message: error instanceof Error ? error.message : "Unknown error",
            retryable: true,
          },
        };
      }
    }

    const firstMissing = PPID_REQUEST_FIELDS.find(
      (f) => collectedFields[f.key] === undefined,
    );

    if (!firstMissing) {
      return {
        revision: 0,
        state: "reviewing" as RuntimeState,
        agent: agentInfo,
        skill,
        message: "Semua data sudah terkumpul. Silakan periksa kembali data Anda.",
        citations: [],
        prompt: {
          type: "review",
          fields: makeReviewFields(collectedFields),
        },
        caseReference: null,
        error: null,
      };
    }

    return {
      revision: 0,
      state: "collecting" as RuntimeState,
      agent: agentInfo,
      skill,
      message: `Silakan masukkan ${firstMissing.label}.`,
      citations: [],
      prompt: makeFieldPrompt(firstMissing.key),
      caseReference: null,
      error: null,
    };
  }

  private async handleReviewing(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const skill = { id: "informasi_ppid", name: "informasi_ppid" };
    const collectedFields = context?.collectedFields ?? {};

    if (cmd.type === "review.edit") {
      return {
        revision: 0,
        state: "collecting" as RuntimeState,
        agent: agentInfo,
        skill,
        message: `Silakan masukkan nilai baru untuk ${getFieldLabel(cmd.fieldKey)}.`,
        citations: [],
        prompt: makeFieldPrompt(cmd.fieldKey),
        caseReference: null,
        error: null,
      };
    }

    if (cmd.type === "review.accept") {
      const idempotencyKey = this.ports.generateId();

      await this.ports.writeRuntimeStore(
        `idempotency:${agentId}:${institutionId}`,
        idempotencyKey,
      );

      const fieldsWithLabels = PPID_REQUEST_FIELDS.map((f) => {
        const val = collectedFields[f.key];
        return `- ${f.label}: ${val ?? "(belum diisi)"}`;
      }).join("\n");

      const summary = `Berikut ringkasan permohonan informasi Anda:\n\n${fieldsWithLabels}\n\nApakah Anda yakin ingin mengajukan permohonan ini?`;

      return {
        revision: 0,
        state: "confirmation_pending" as RuntimeState,
        agent: agentInfo,
        skill,
        message: summary,
        citations: [],
        prompt: {
          type: "confirmation",
          confirmationId: idempotencyKey,
          summary,
        },
        caseReference: null,
        error: null,
      };
    }

    return {
      revision: 0,
      state: "reviewing" as RuntimeState,
      agent: agentInfo,
      skill,
      message: "Silakan periksa data Anda. Ketik 'review:accept' untuk melanjutkan atau 'review:edit:<field>' untuk mengubah.",
      citations: [],
      prompt: {
        type: "review",
        fields: makeReviewFields(collectedFields),
      },
      caseReference: null,
      error: null,
    };
  }

  private async handleConfirmationPending(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const skill = { id: "informasi_ppid", name: "informasi_ppid" };
    const collectedFields = context?.collectedFields ?? {};

    if (cmd.type === "action.confirm") {
      if (!cmd.accepted) {
        return {
          revision: 0,
          state: "reviewing" as RuntimeState,
          agent: agentInfo,
          skill,
          message: "Baik, silakan perbaiki data yang perlu diubah.",
          citations: [],
          prompt: {
            type: "review",
            fields: makeReviewFields(collectedFields),
          },
          caseReference: null,
          error: null,
        };
      }

      return {
        revision: 0,
        state: "executing" as RuntimeState,
        agent: agentInfo,
        skill,
        message: "Mengajukan permohonan informasi Anda...",
        citations: [],
        prompt: null,
        caseReference: null,
        error: null,
      };
    }

    const idempotencyKey =
      (await this.ports.readRuntimeStore<string>(
        `idempotency:${agentId}:${institutionId}`,
      )) ?? this.ports.generateId();

    const fieldsWithLabels = PPID_REQUEST_FIELDS.map((f) => {
      const val = collectedFields[f.key];
      return `- ${f.label}: ${val ?? "(belum diisi)"}`;
    }).join("\n");

    const summary = `Berikut ringkasan permohonan informasi Anda:\n\n${fieldsWithLabels}\n\nApakah Anda yakin ingin mengajukan permohonan ini?`;

    return {
      revision: 0,
      state: "confirmation_pending" as RuntimeState,
      agent: agentInfo,
      skill,
      message: summary,
      citations: [],
      prompt: {
        type: "confirmation",
        confirmationId: idempotencyKey,
        summary,
      },
      caseReference: null,
      error: null,
    };
  }

  private async handleExecuting(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
    context?: ProcessContext,
  ): Promise<CitizenTurnResult> {
    const skill = { id: "informasi_ppid", name: "informasi_ppid" };
    const collectedFields = context?.collectedFields ?? {};

    const idempotencyKey = await this.ports.readRuntimeStore<string>(
      `idempotency:${agentId}:${institutionId}`,
    );

    if (!idempotencyKey) {
      return {
        revision: 0,
        state: "failed" as RuntimeState,
        agent: agentInfo,
        skill,
        message: "Terjadi kesalahan: kunci idempotensi tidak ditemukan.",
        citations: [],
        prompt: null,
        caseReference: null,
        error: {
          code: "IDEMPOTENCY_MISSING",
          message: "Idempotency key not found in runtime store",
          retryable: false,
        },
      };
    }

    const createArgs: Record<string, unknown> = {};
    for (const field of PPID_REQUEST_FIELDS) {
      if (collectedFields[field.key] !== undefined) {
        createArgs[field.key] = collectedFields[field.key];
      }
    }
    createArgs.idempotency_key = idempotencyKey;

    try {
      const toolResult = await this.ports.callTool(
        "ppid.create_information_request",
        createArgs,
        { agentId, institutionId, caseReference: null },
      );

      const resultData = toolResult.result as {
        ok: boolean;
        data?: { status: string; ticket_number: string };
        error?: { code: string; message: string; retryable: boolean };
      };

      if (!resultData.ok) {
        if (resultData.error?.code === "IDEMPOTENCY_CONFLICT") {
          return {
            revision: 0,
            state: "failed" as RuntimeState,
            agent: agentInfo,
            skill,
            message: `Terjadi konflik idempotensi: ${resultData.error.message}`,
            citations: toolResult.citations,
            prompt: null,
            caseReference: null,
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message: resultData.error.message,
              retryable: false,
            },
          };
        }

        return {
          revision: 0,
          state: "failed" as RuntimeState,
          agent: agentInfo,
          skill,
          message: resultData.error?.code === "TEMPORARY_FAILURE"
            ? `Gagal mengajukan permohonan: ${resultData.error.message}. Silakan coba lagi.`
            : `Gagal mengajukan permohonan: ${resultData.error?.message ?? "Terjadi kesalahan"}`,
          citations: toolResult.citations,
          prompt: null,
          caseReference: null,
          error: {
            code: resultData.error?.code ?? "CREATE_FAILED",
            message: resultData.error?.message ?? "Create failed",
            retryable: resultData.error?.code === "TEMPORARY_FAILURE",
          },
        };
      }

      const ticketNumber = resultData.data?.ticket_number ?? "";
      const isDuplicate = resultData.data?.status === "duplicate";

      await this.ports.writeRuntimeStore(
        `ticket:${agentId}:${institutionId}`,
        ticketNumber,
      );

      return {
        revision: 0,
        state: "case_created" as RuntimeState,
        agent: agentInfo,
        skill,
        message: isDuplicate
          ? `Permohonan sudah pernah diajukan. Nomor tiket: ${ticketNumber}`
          : `Permohonan berhasil diajukan! Nomor tiket Anda: ${ticketNumber}`,
        citations: toolResult.citations,
        prompt: null,
        caseReference: {
          opaqueId: idempotencyKey,
          externalReference: ticketNumber,
        },
        error: null,
      };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Unknown error";
      const isTimeout = errMsg.toLowerCase().includes("timeout");

      if (isTimeout) {
        try {
          const storedTicket = await this.ports.readRuntimeStore<string>(
            `ticket:${agentId}:${institutionId}`,
          );

          if (storedTicket) {
            const reconcileResult = await this.ports.callTool(
              "ppid.reconcile_information_request",
              { ticket_number: storedTicket },
              { agentId, institutionId, caseReference: null },
            );

            const reconcileData = reconcileResult.result as {
              ok: boolean;
              data?: Array<Record<string, unknown>>;
              error?: { code: string; message: string };
            };

            if (reconcileData.ok) {
              return {
                revision: 0,
                state: "case_created" as RuntimeState,
                agent: agentInfo,
                skill,
                message: `Permohonan berhasil diverifikasi. Nomor tiket: ${storedTicket}`,
                citations: reconcileResult.citations,
                prompt: null,
                caseReference: {
                  opaqueId: idempotencyKey,
                  externalReference: storedTicket,
                },
                error: null,
              };
            }
          }
        } catch {
          // Reconcile also failed
        }

        return {
          revision: 0,
          state: "failed" as RuntimeState,
          agent: agentInfo,
          skill,
          message: "Waktu pengajuan habis. Silakan coba lagi nanti.",
          citations: [],
          prompt: null,
          caseReference: null,
          error: {
            code: "TIMEOUT",
            message: errMsg,
            retryable: true,
          },
        };
      }

      return {
        revision: 0,
        state: "failed" as RuntimeState,
        agent: agentInfo,
        skill,
        message: "Terjadi kesalahan saat mengajukan permohonan. Silakan coba lagi.",
        citations: [],
        prompt: null,
        caseReference: null,
        error: {
          code: "CREATE_ERROR",
          message: errMsg,
          retryable: true,
        },
      };
    }
  }

  private handleCaseCreated(
    agentInfo: AgentInfo,
    cmd: ParsedCommand,
  ): Promise<CitizenTurnResult> {
    const result: CitizenTurnResult = {
      revision: 0,
      state: "completed" as RuntimeState,
      agent: agentInfo,
      skill: { id: "informasi_ppid", name: "informasi_ppid" },
      message: "Permohonan Anda telah berhasil diajukan. Silakan catat nomor tiket untuk pengecekan status selanjutnya.",
      citations: [],
      prompt: null,
      caseReference: null,
      error: null,
    };
    return Promise.resolve(result);
  }

  private async performLookup(
    agentId: string,
    institutionId: string,
    agentInfo: AgentInfo,
    skill: { id: string; name: string },
    ticketNumber?: string,
    nik?: string,
  ): Promise<CitizenTurnResult> {
    try {
      const args: Record<string, unknown> = {};
      if (ticketNumber) args.ticket_number = ticketNumber;
      if (nik) args.nik = nik;

      const toolResult = await this.ports.callTool("ppid.lookup_status", args, {
        agentId,
        institutionId,
        caseReference: null,
      });

      const resultData = toolResult.result as {
        ok: boolean;
        data?: Array<Record<string, unknown>>;
        error?: { code: string; message: string };
      };

      if (!resultData.ok) {
        return {
          revision: 0,
          state: "failed" as RuntimeState,
          agent: agentInfo,
          skill,
          message: `Gagal mencari status: ${resultData.error?.message ?? "Terjadi kesalahan"}`,
          citations: toolResult.citations,
          prompt: null,
          caseReference: null,
          error: {
            code: resultData.error?.code ?? "LOOKUP_FAILED",
            message: resultData.error?.message ?? "Lookup failed",
            retryable: true,
          },
        };
      }

      const items = resultData.data ?? [];
      if (items.length === 0) {
        return {
          revision: 0,
          state: "completed" as RuntimeState,
          agent: agentInfo,
          skill,
          message: `Tidak ditemukan permohonan dengan ${ticketNumber ? `nomor tiket ${ticketNumber}` : "NIK tersebut"}.`,
          citations: toolResult.citations,
          prompt: null,
          caseReference: null,
          error: null,
        };
      }

      const formattedItems = items
        .map((item: Record<string, unknown>) => {
          const parts: string[] = [];
          if (item.ticket_number)
            parts.push(`Tiket: ${item.ticket_number}`);
          if (item.rincian_informasi)
            parts.push(`Informasi: ${item.rincian_informasi}`);
          if (item.status) parts.push(`Status: ${item.status}`);
          if (item.created_at)
            parts.push(`Diajukan: ${item.created_at}`);
          if (item.processed_at)
            parts.push(`Diproses: ${item.processed_at}`);
          if (item.admin_response)
            parts.push(`Respon: ${item.admin_response}`);
          if (item.rejection_reason)
            parts.push(`Alasan: ${item.rejection_reason}`);
          return parts.join("\n");
        })
        .join("\n\n");

      return {
        revision: 0,
        state: "completed" as RuntimeState,
        agent: agentInfo,
        skill,
        message: `Berikut status permohonan Anda:\n\n${formattedItems}`,
        citations: toolResult.citations,
        prompt: null,
        caseReference: null,
        error: null,
      };
    } catch (error) {
      return {
        revision: 0,
        state: "failed" as RuntimeState,
        agent: agentInfo,
        skill,
        message:
          "Maaf, terjadi kesalahan saat mengecek status. Silakan coba lagi.",
        citations: [],
        prompt: null,
        caseReference: null,
        error: {
          code: "LOOKUP_ERROR",
          message:
            error instanceof Error ? error.message : "Unknown error",
          retryable: true,
        },
      };
    }
  }
}
