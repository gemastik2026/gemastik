import { conversationViewSchema, streamEventSchema } from "@/lib/gov-agent/contracts";
import type { PendingTurn } from "@/lib/gov-agent/errors";
import type { ClientAction } from "./reducer";

function readErrorCode(body: unknown): string | undefined {
  if (body !== null && typeof body === "object" && "error" in body) {
    return typeof body.error === "string" ? body.error : undefined;
  }
  return undefined;
}

export function buildRetryPendingTurn(
  pending: PendingTurn,
  errorCode: string | undefined,
  currentVersion: number,
): PendingTurn {
  if (errorCode !== "OLLAMA_UNAVAILABLE") return pending;

  return {
    ...pending,
    expectedVersion: currentVersion,
    idempotencyKey: crypto.randomUUID(),
  };
}

export async function createConversation(dispatch: (action: ClientAction) => void): Promise<void> {
  try {
    const res = await fetch("/api/gov-agent/conversations/current", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!res.ok) {
      dispatch({ type: "error", code: "CREATE_FAILED", retryable: true });
      return;
    }
    const conversation = conversationViewSchema.parse(await res.json());
    dispatch({ type: "connected", conversation });
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
  }
}

export async function startNewConversation(
  dispatch: (action: ClientAction) => void,
): Promise<void> {
  try {
    const res = await fetch("/api/gov-agent/conversations/current", {
      method: "DELETE",
      credentials: "same-origin",
    });
    if (!res.ok) {
      dispatch({ type: "error", code: "CREATE_FAILED", retryable: true });
      return;
    }
    const conversation = conversationViewSchema.parse(await res.json());
    dispatch({ type: "connected", conversation });
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
  }
}

export async function reloadConversation(
  conversationId: string,
  dispatch: (action: ClientAction) => void,
): Promise<boolean> {
  try {
    const res = await fetch(`/api/gov-agent/conversations/${conversationId}`, {
      method: "GET",
      credentials: "same-origin",
    });
    if (!res.ok) {
      dispatch({ type: "error", code: "LOAD_FAILED", retryable: true });
      return false;
    }
    const conversation = conversationViewSchema.parse(await res.json());
    dispatch({ type: "conversation_loaded", conversation });
    return true;
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
    return false;
  }
}

export async function sendTurn(
  conversationId: string,
  pending: PendingTurn,
  dispatch: (action: ClientAction) => void,
  signal?: AbortSignal,
): Promise<"done" | "reload" | "failed"> {
  const body = {
    expectedVersion: pending.expectedVersion,
    idempotencyKey: pending.idempotencyKey,
    input: pending.input,
  };

  let res: Response;
  try {
    res = await fetch(`/api/gov-agent/conversations/${conversationId}/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    });
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
    return "failed";
  }

  if (res.status === 409) {
    dispatch({
      type: "error",
      code: "VERSION_CONFLICT",
      retryable: true,
    });
    return "reload";
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as unknown;
    dispatch({
      type: "error",
      code: readErrorCode(body) ?? "UNKNOWN",
      retryable: res.status === 409,
    });
    return "failed";
  }

  const reader = res.body?.getReader();
  if (!reader) {
    dispatch({ type: "error", code: "NO_STREAM", retryable: false });
    return "failed";
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let receivedError = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          const event = streamEventSchema.parse(parsed);
          switch (event.type) {
            case "session":
              dispatch({ type: "session_started" });
              break;
            case "state":
              dispatch({ type: "state_changed", state: event.state });
              break;
            case "token":
              dispatch({ type: "token", delta: event.delta });
              break;
            case "citation":
              dispatch({ type: "citation", ...requiredValue(event.citation) });
              break;
            case "prompt":
              dispatch({ type: "prompt", prompt: event.prompt });
              break;
            case "tool_status":
              dispatch({
                type: "tool_status",
                tool: event.tool,
                status: event.status,
              });
              break;
            case "error":
              receivedError = true;
              dispatch({
                type: "error",
                code: event.code,
                retryable: event.retryable,
              });
              break;
            case "done":
              dispatch({
                type: "done",
                messageId: event.messageId,
                snapshotVersion: event.snapshotVersion,
                finalState: event.finalState,
              });
              break;
          }
        } catch {}
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return "failed";
    dispatch({ type: "error", code: "STREAM_ERROR", retryable: true });
    return "failed";
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }

  return receivedError ? "failed" : "done";
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
