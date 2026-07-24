import "server-only";

import { z } from "zod";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { callMcpTool } from "@/lib/mcp/gateway";
import { authorizeToolCall, validateToolArguments } from "@/lib/mcp/policy";
import type { McpCallResult } from "@/lib/mcp/types";

export type EvaluationMappedTool = {
  serverName: string;
  toolId: string;
  toolName: string;
  inputSchema: object;
  active: boolean;
  mapped: boolean;
  effect: "read" | "mutation";
  classificationRevision: number;
};

const uuid = z.string().uuid();

export function resolveEffect(
  tool: EvaluationMappedTool | null,
  sessionClassificationRevision: number,
): "read" | "mutation" {
  if (!tool || !tool.active || !tool.mapped) return "mutation";
  if (tool.classificationRevision !== sessionClassificationRevision) return "mutation";
  return tool.effect;
}

export function createConfirmationToken(
  secret: string,
  sessionId: string,
  institutionId: string,
  agentId: string,
  skillId: string,
  toolId: string,
  argumentHash: string,
  confirmationId: string,
  expiresAt: number,
): string {
  const payload = [sessionId, institutionId, agentId, skillId, toolId, argumentHash, confirmationId, String(expiresAt)].join("\n");
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${Buffer.from(payload).toString("base64url")}.${sig}`;
}

export function verifyConfirmationToken(
  token: string,
  secret: string,
): { sessionId: string; toolId: string; confirmationId: string; argumentHash: string } {
  const dot = token.lastIndexOf(".");
  if (dot === -1) throw new Error("INVALID_TOKEN");
  const payload = Buffer.from(token.slice(0, dot), "base64url").toString();
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    throw new Error("CONFIRMATION_TOKEN_INVALID");
  }
  const parts = payload.split("\n");
  return { sessionId: parts[0], toolId: parts[4], confirmationId: parts[6], argumentHash: parts[5] };
}

type EvaluationMcpCallInput = {
  sessionId: string;
  institutionId: string;
  agentId: string;
  skillId: string;
  toolName: string;
  arguments: Record<string, string>;
  confirmationToken?: string;
  idempotencyKey?: string;
};

type ReadCallResult = {
  type: "result";
  output: string;
};

type ConfirmationRequiredResult = {
  type: "confirmation_required";
  confirmationId: string;
  confirmationToken: string;
  expiresAt: number;
};

type ErrorResult = {
  type: "error";
  code: string;
  message: string;
};

export type EvaluationMcpCallResult = ReadCallResult | ConfirmationRequiredResult | ErrorResult;

function toError(code: string, message: string): ErrorResult {
  return { type: "error", code, message };
}

export async function requestEvaluationMcpCall(
  input: EvaluationMcpCallInput,
): Promise<EvaluationMcpCallResult> {
  uuid.parse(input.sessionId);
  uuid.parse(input.institutionId);
  uuid.parse(input.agentId);
  uuid.parse(input.skillId);

  const supabase = createAdminSupabase();

  const { data: session, error: sessionError } = await supabase
    .from("skill_evaluation_sessions")
    .select("id, institution_id, agent_id, skill_revision_id, state, mcp_confirmation_secret, classification_revision")
    .eq("id", input.sessionId)
    .eq("institution_id", input.institutionId)
    .maybeSingle();

  if (sessionError || !session) {
    return toError("SESSION_NOT_FOUND", "Sesi evaluasi tidak ditemukan.");
  }

  if (session.state !== "running" && session.state !== "waiting_confirmation") {
    return toError("SESSION_NOT_ACTIVE", "Sesi evaluasi tidak dalam status aktif.");
  }

  if (session.agent_id !== input.agentId) {
    return toError("AGENT_MISMATCH", "Agent tidak sesuai dengan sesi evaluasi.");
  }

  const { data: skillRevision, error: revError } = await supabase
    .from("skill_revisions")
    .select("id, skill_id, classification_revision, tools")
    .eq("id", session.skill_revision_id)
    .maybeSingle();

  if (revError || !skillRevision) {
    return toError("SKILL_REVISION_NOT_FOUND", "Revisi skill tidak ditemukan.");
  }

  const { data: mapping, error: mappingError } = await supabase
    .from("skill_mcp_tools")
    .select(`
      tool_id,
      is_mutation,
      requires_confirmation,
      mcp_tools!inner(id, name, input_schema, is_active, institution_id, connection_id,
        mcp_connections!inner(id, institution_id, endpoint, reference_adapter, auth_type, encrypted_credential, credential_iv, credential_tag))
    `)
    .eq("skill_id", skillRevision.skill_id)
    .eq("institution_id", input.institutionId)
    .eq("mcp_tools.name", input.toolName)
    .maybeSingle();

  const revisionTools = (skillRevision.tools as Array<{
    toolId: string;
    name: string;
    mutation: boolean;
    requiresConfirmation: boolean;
  }> | null) ?? [];

  const revisionTool = revisionTools.find((t) => t.name === input.toolName);

  const effect = resolveEffect(
    mapping
      ? {
          serverName: mapping.mcp_tools.mcp_connections.endpoint,
          toolId: mapping.tool_id,
          toolName: mapping.mcp_tools.name,
          inputSchema: mapping.mcp_tools.input_schema as object,
          active: mapping.mcp_tools.is_active && skillRevision.skill_id !== null,
          mapped: true,
          effect: mapping.is_mutation ? "mutation" : "read",
          classificationRevision: session.classification_revision,
        }
      : null,
    session.classification_revision,
  );

  const schema = mapping ? (mapping.mcp_tools.input_schema as object) : { type: "object" };
  const argumentsValid = validateToolArguments(schema, input.arguments);
  if (!argumentsValid.valid) {
    return toError("INVALID_ARGUMENTS", argumentsValid.errors.join("; "));
  }

  if (input.confirmationToken) {
    if (effect !== "mutation") {
      return toError("NOT_MUTATION", "Konfirmasi hanya diperlukan untuk tool mutation.");
    }

    if (!input.idempotencyKey) {
      return toError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency key diperlukan untuk mutation.");
    }

    if (!session.mcp_confirmation_secret) {
      return toError("CONFIRMATION_NOT_CONFIGURED", "Konfirmasi MCP tidak dikonfigurasi.");
    }

    let verified: ReturnType<typeof verifyConfirmationToken>;
    try {
      verified = verifyConfirmationToken(input.confirmationToken, session.mcp_confirmation_secret);
    } catch (e) {
      return toError(e instanceof Error ? e.message : "CONFIRMATION_TOKEN_INVALID", "Token konfirmasi tidak valid.");
    }

    if (verified.sessionId !== input.sessionId) {
      return toError("TOKEN_SESSION_MISMATCH", "Token konfirmasi tidak sesuai dengan sesi.");
    }

    if (verified.toolId !== mapping?.tool_id) {
      return toError("TOKEN_TOOL_MISMATCH", "Token konfirmasi tidak sesuai dengan tool.");
    }

    if (!mapping) {
      return toError("TOOL_NOT_MAPPED", "Tool tidak terpetakan.");
    }

    const argumentHash = createHmac("sha256", input.sessionId)
      .update(JSON.stringify(input.arguments))
      .digest("hex");
    if (verified.argumentHash !== argumentHash) {
      return toError("TOKEN_ARGUMENT_MISMATCH", "Token konfirmasi tidak sesuai dengan argumen.");
    }

    if (!revisionTool) {
      return toError("TOOL_NOT_IN_REVISION", "Tool tidak ada dalam revisi skill.");
    }

    authorizeToolCall({
      mapped: true,
      active: mapping.mcp_tools.is_active,
      schemaValid: true,
      mutation: true,
      confirmed: true,
      idempotencyKey: input.idempotencyKey,
    });

    const rpc = supabase.rpc.bind(supabase) as unknown as (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: boolean | null; error: { message: string } | null }>;

    const { data: claimed, error: claimError } = await rpc(
      "claim_mcp_mutation_idempotency",
      {
        target_institution_id: input.institutionId,
        target_tool_id: mapping.tool_id,
        idempotency_key: input.idempotencyKey,
      },
    );

    if (claimError) {
      return toError("IDEMPOTENCY_ERROR", claimError.message);
    }

    if (!claimed) {
      return toError("IDEMPOTENCY_KEY_REUSED", "Kunci idempotency sudah digunakan.");
    }

    const connection = {
      id: mapping.mcp_tools.mcp_connections.id,
      institutionId: mapping.mcp_tools.mcp_connections.institution_id,
      endpoint: mapping.mcp_tools.mcp_connections.endpoint,
      referenceAdapter: mapping.mcp_tools.mcp_connections.reference_adapter,
      authType: mapping.mcp_tools.mcp_connections.auth_type as "none" | "bearer_token",
      encryptedCredential: mapping.mcp_tools.mcp_connections.encrypted_credential
        ? Buffer.from(mapping.mcp_tools.mcp_connections.encrypted_credential.replace(/\\x/, ""), "hex")
        : null,
      credentialIv: mapping.mcp_tools.mcp_connections.credential_iv
        ? Buffer.from(mapping.mcp_tools.mcp_connections.credential_iv.replace(/\\x/, ""), "hex")
        : null,
      credentialTag: mapping.mcp_tools.mcp_connections.credential_tag
        ? Buffer.from(mapping.mcp_tools.mcp_connections.credential_tag.replace(/\\x/, ""), "hex")
        : null,
    };

    let result: McpCallResult;
    try {
      result = await callMcpTool(connection, mapping.mcp_tools.name, input.arguments, true, input.idempotencyKey);
    } catch (e) {
      return toError("MCP_CALL_FAILED", "Panggilan MCP gagal.");
    }

    if (result.status === "success") {
      const output = typeof result.result === "string" ? result.result : JSON.stringify(result.result);
      return { type: "result", output };
    }

    if (result.status === "unknown") {
      return toError("MCP_CALL_UNKNOWN", result.verificationHint ?? "Hasil panggilan MCP tidak diketahui.");
    }

    return toError("MCP_CALL_FAILED", result.error ?? "Panggilan MCP gagal.");
  }

  if (effect === "read") {
    if (!mapping) {
      return toError("TOOL_NOT_MAPPED", "Tool tidak terpetakan.");
    }

    const connection = {
      id: mapping.mcp_tools.mcp_connections.id,
      institutionId: mapping.mcp_tools.mcp_connections.institution_id,
      endpoint: mapping.mcp_tools.mcp_connections.endpoint,
      referenceAdapter: mapping.mcp_tools.mcp_connections.reference_adapter,
      authType: mapping.mcp_tools.mcp_connections.auth_type as "none" | "bearer_token",
      encryptedCredential: mapping.mcp_tools.mcp_connections.encrypted_credential
        ? Buffer.from(mapping.mcp_tools.mcp_connections.encrypted_credential.replace(/\\x/, ""), "hex")
        : null,
      credentialIv: mapping.mcp_tools.mcp_connections.credential_iv
        ? Buffer.from(mapping.mcp_tools.mcp_connections.credential_iv.replace(/\\x/, ""), "hex")
        : null,
      credentialTag: mapping.mcp_tools.mcp_connections.credential_tag
        ? Buffer.from(mapping.mcp_tools.mcp_connections.credential_tag.replace(/\\x/, ""), "hex")
        : null,
    };

    let lastError: ErrorResult | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await callMcpTool(connection, mapping.mcp_tools.name, input.arguments, false, undefined);
        if (result.status === "success") {
          const output = typeof result.result === "string" ? result.result : JSON.stringify(result.result);
          return { type: "result", output };
        }
        if (!result.retryable) break;
        lastError = toError("MCP_CALL_FAILED", result.error ?? "Panggilan MCP gagal.");
      } catch {
        lastError = toError("MCP_CALL_FAILED", "Panggilan MCP gagal.");
      }
    }
    return lastError ?? toError("MCP_CALL_FAILED", "Panggilan MCP gagal.");
  }

  if (!session.mcp_confirmation_secret) {
    return toError("CONFIRMATION_NOT_CONFIGURED", "Konfirmasi MCP tidak dikonfigurasi.");
  }

  const confirmationId = crypto.randomUUID();
  const expiresAt = Date.now() + 300_000;

  const argumentHash = createHmac("sha256", input.sessionId)
    .update(JSON.stringify(input.arguments))
    .digest("hex");

  const confirmationToken = createConfirmationToken(
    session.mcp_confirmation_secret,
    input.sessionId,
    input.institutionId,
    input.agentId,
    input.skillId,
    mapping?.tool_id ?? "unknown",
    argumentHash,
    confirmationId,
    expiresAt,
  );

  return {
    type: "confirmation_required",
    confirmationId,
    confirmationToken,
    expiresAt,
  };
}
