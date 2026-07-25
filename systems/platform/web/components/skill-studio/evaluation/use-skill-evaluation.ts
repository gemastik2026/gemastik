"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import { initialEvaluationUiState, reduceEvaluationEvent } from "./reducer";
import type { EvaluationCommand } from "@/lib/skill-evaluations/contracts";

export function useSkillEvaluation(slug: string, skillId: string) {
  const [state, dispatch] = useReducer(reduceEvaluationEvent, undefined, initialEvaluationUiState);
  const abortRef = useRef<AbortController | null>(null);
  const cursorRef = useRef(0);

  const createSession = useCallback(async () => {
    const response = await fetch(`/api/workspaces/${slug}/skill-evaluations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skillId }) });
    const data = await response.json();
    dispatch({ type: "session_state", eventId: 0, sessionId: data.sessionId, occurredAt: new Date().toISOString(), state: "created" } as any);
    return data.sessionId;
  }, [slug, skillId]);

  const command = useCallback(async (cmd: EvaluationCommand) => {
    if (!state.sessionId) return;
    await fetch(`/api/workspaces/${slug}/skill-evaluations/${state.sessionId}/commands`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  }, [slug, state.sessionId]);

  const startEventStream = useCallback(async () => {
    if (!state.sessionId) return;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;

    try {
      const response = await fetch(`/api/workspaces/${slug}/skill-evaluations/${state.sessionId}/events?cursor=${cursorRef.current}`, { signal: abort.signal });
      const reader = response.body?.getReader();
      if (!reader) return;

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            try {
              const event = JSON.parse(line.slice(6));
              dispatch(event);
              cursorRef.current = event.eventId || 0;
            } catch {}
          }
        }
      }
    } catch (err: any) {
      if (err.name !== "AbortError") {
        setTimeout(startEventStream, 1000);
      }
    }
  }, [slug, state.sessionId]);

  useEffect(() => {
    if (state.sessionId && !abortRef.current) {
      startEventStream();
    }
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [state.sessionId, startEventStream]);

  return { state, createSession, command };
}
