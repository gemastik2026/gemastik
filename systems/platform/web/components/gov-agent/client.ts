import {
  streamEventSchema,
  type ConversationView,
  type TurnInput,
} from "@/lib/gov-agent/contracts";
import type { ClientAction } from "./reducer";

export async function createConversation(
  dispatch: (action: ClientAction) => void,
): Promise<void> {
  try {
    const res = await fetch("/api/gov-agent/conversations", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!res.ok) {
      dispatch({ type: "error", code: "CREATE_FAILED", retryable: true });
      return;
    }
    const conversation: ConversationView = await res.json();
    dispatch({ type: "connected", conversation });
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
  }
}

export async function sendTurn(
  conversationId: string,
  expectedVersion: number,
  input: TurnInput,
  dispatch: (action: ClientAction) => void,
  signal?: AbortSignal,
): Promise<void> {
  const body = {
    expectedVersion,
    idempotencyKey: crypto.randomUUID(),
    input,
  };

  let res: Response;
  try {
    res = await fetch(
      `/api/gov-agent/conversations/${conversationId}/turns`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
        signal,
      },
    );
  } catch {
    dispatch({ type: "error", code: "NETWORK_ERROR", retryable: true });
    return;
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    dispatch({
      type: "error",
      code: body?.error ?? "UNKNOWN",
      retryable: res.status === 409,
    });
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    dispatch({ type: "error", code: "NO_STREAM", retryable: false });
    return;
  }

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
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
              dispatch({ type: "citation", ...event.citation });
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
              });
              break;
          }
        } catch {
          /* skip invalid lines */
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    dispatch({ type: "error", code: "STREAM_ERROR", retryable: true });
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}
