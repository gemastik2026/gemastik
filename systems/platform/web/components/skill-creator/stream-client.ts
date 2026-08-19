import {
  CREATOR_PROTOCOL_VERSION,
  type CreatorEventEnvelope,
  type CreatorRunRequest,
} from "@/lib/skill-creator/contracts";
import { consumeCreatorEventStream } from "@/lib/skill-creator/ndjson";
import type { CreatorWorkspaceSnapshot } from "@/lib/skill-creator/workspace-contracts";
import type { SkillWorkingFile } from "@/lib/skills/types";
import { decodeStrictBase64, getCreatorSession, stopCreatorSession } from "./workspace-client";
import type { SkillCreatorAction, SkillCreatorState } from "./reducer";

const MAX_BOUNDARY_INSTRUCTION_BYTES = 32_000;
const API_ENDPOINT = "/api/skill-creator/run";

const TERMINAL_DISPLAY_EVENT_TYPES: ReadonlySet<CreatorEventEnvelope["type"]> = new Set([
  "ready",
  "stopped",
  "error",
]);

export type CreatorStreamController = {
  start(instruction: string): void;
  queue(instruction: string): void;
  stop(reason?: "admin" | "page_unload"): void;
  retry(): void;
  dispose(skipServerStop?: boolean): void;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function compareUtf8Bytes(a: string, b: string): number {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  const shared = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < shared; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.byteLength - right.byteLength;
}

export async function computeRootChecksum(
  files: Array<Pick<SkillWorkingFile, "path" | "checksum" | "byteSize">>,
): Promise<string> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const file of [...files].sort((a, b) => compareUtf8Bytes(a.path, b.path))) {
    parts.push(encoder.encode(`${file.path}\0${file.checksum}\0${file.byteSize}\n`));
  }
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return sha256Hex(bytes);
}

async function verifySnapshotChecksums(snapshot: CreatorWorkspaceSnapshot): Promise<boolean> {
  const encoder = new TextEncoder();
  for (const file of snapshot.files) {
    if (file.isText) {
      if (file.text === null) return false;
      const bytes = encoder.encode(file.text);
      if (bytes.byteLength !== file.byteSize || await sha256Hex(bytes) !== file.checksum) return false;
    } else if (file.contentBase64 === null) {
      return false;
    } else {
      try {
        const bytes = decodeStrictBase64(file.contentBase64);
        if (bytes.byteLength !== file.byteSize || await sha256Hex(bytes) !== file.checksum) return false;
      } catch {
        return false;
      }
    }
  }
  return await computeRootChecksum(snapshot.files) === snapshot.rootChecksum;
}

/** Defense-in-depth validation for a server-owned snapshot. */
export async function verifyCreatorSnapshot(
  _previous: SkillWorkingFile[],
  next: SkillWorkingFile[],
  expectedRootChecksum: string,
): Promise<boolean> {
  for (const file of next) {
    if (file.isText) {
      if (file.text === null) return false;
      const bytes = new TextEncoder().encode(file.text);
      if (bytes.byteLength !== file.byteSize || await sha256Hex(bytes) !== file.checksum) return false;
    }
  }
  return await computeRootChecksum(next) === expectedRootChecksum;
}

function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) return error.name === "AbortError";
  return (error as { name?: unknown } | null)?.name === "AbortError";
}

type HeldOperationCompletion = { event: Extract<CreatorEventEnvelope, { type: "operation_completed" }> | null };

export function createCreatorStreamController(input: {
  getState(): SkillCreatorState;
  dispatch(action: SkillCreatorAction): void;
  scope: CreatorRunRequest["scope"];
  fetchImpl?: typeof fetch;
}): CreatorStreamController {
  const fetchImpl = input.fetchImpl ?? fetch;
  let disposed = false;
  let isFetching = false;
  let activeController: AbortController | null = null;
  // React state/ref commits are asynchronous. Keep a transport-local copy of
  // submissions made while a boundary is in flight so a terminal response
  // cannot observe an empty reducer queue and silently park the instruction.
  let pendingBoundaryInstructions: string[] = [];

  async function responseErrorCode(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error.length > 0) return body.error;
    } catch {
      // Fall through to the status mapping.
    }
    return response.status >= 500 ? "CREATOR_SERVER_ERROR" : "CREATOR_REQUEST_FAILED";
  }

  async function runNextBoundary(
    force = false,
    immediateInstruction = "",
    workspaceVersionOverride?: number,
  ): Promise<void> {
    if (disposed || isFetching) return;
    isFetching = true;
    try {
      const stateBefore = input.getState();
      const submittedInstruction = immediateInstruction.trim();
      if (!force) {
        if (stateBefore.sessionId === null || stateBefore.sessionState !== "active") return;
        if (stateBefore.status === "stopped" || (stateBefore.status === "ready" && submittedInstruction.length === 0)) return;
        if (stateBefore.status === "error" && stateBefore.error?.retryable === false) return;
      }
      const sessionId = stateBefore.sessionId;
      if (sessionId === null) return;
      if (stateBefore.status === "error") input.dispatch({ type: "RETRY" });

      // Each local pending instruction also dispatches COMPOSER_SUBMITTED.
      // Prefer the reducer copy once it has committed; append only entries
      // that React has not committed yet, avoiding duplicate boundaries.
      const queuedInstructions = stateBefore.queuedBoundaryInstructions.length >= pendingBoundaryInstructions.length
        ? stateBefore.queuedBoundaryInstructions
        : [
          ...stateBefore.queuedBoundaryInstructions,
          ...pendingBoundaryInstructions.slice(stateBefore.queuedBoundaryInstructions.length),
        ];
      const boundaryInstruction = queuedInstructions.length > 0
        ? queuedInstructions.join("\n").slice(0, MAX_BOUNDARY_INSTRUCTION_BYTES)
        : submittedInstruction.length > 0 ? submittedInstruction.slice(0, MAX_BOUNDARY_INSTRUCTION_BYTES) : null;
      if (queuedInstructions.length > 0) pendingBoundaryInstructions = [];
      const runReason = boundaryInstruction !== null
        ? "admin_instruction" as const
        : stateBefore.events.length === 0 && stateBefore.transcript.length === 0
          ? "handshake" as const
          : "automatic_continuation" as const;
      // React commits reducer state after the event handler returns. When a
      // user submits while the controller is idle, `COMPOSER_SUBMITTED` may
      // therefore not be visible through stateRef yet. Keep that instruction
      // on the wire immediately; the reducer action will still commit the
      // canonical transcript entry on the next render.
      const transcriptInstruction = submittedInstruction.length > 0
        ? immediateInstruction
        : boundaryInstruction ?? "";
      const lastTranscript = stateBefore.transcript.at(-1);
      const requestTranscript = transcriptInstruction.length > 0
        && !(lastTranscript?.role === "admin" && lastTranscript.content === transcriptInstruction)
        ? [
          ...stateBefore.transcript,
          {
            id: crypto.randomUUID(),
            role: "admin" as const,
            content: transcriptInstruction,
            createdAt: new Date().toISOString(),
          },
        ]
        : stateBefore.transcript;
      const operationId = crypto.randomUUID();
      input.dispatch({ type: "OPERATION_STARTED", operationId, baseRootChecksum: "" });

      const request: CreatorRunRequest = {
        version: CREATOR_PROTOCOL_VERSION,
        sessionId,
        operationId,
        expectedWorkspaceVersion: workspaceVersionOverride ?? stateBefore.workspaceVersion,
        scope: input.scope,
        mode: "autopilot",
        transcript: requestTranscript,
        context: stateBefore.context,
        testCases: stateBefore.testCases,
        evaluationResults: stateBefore.evaluationResults,
        boundaryInstruction,
        runReason,
      };

      const controller = new AbortController();
      activeController = controller;
      let response: Response;
      try {
        response = await fetchImpl(API_ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/x-ndjson" },
          body: JSON.stringify(request),
          credentials: "same-origin",
          signal: controller.signal,
        });
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) input.dispatch({ type: "STOPPED" });
        else input.dispatch({ type: "ERROR", error: { code: "CREATOR_NETWORK_FAILURE", message: "Gagal menghubungi server Creator.", retryable: true } });
        return;
      }

      if (!response.ok) {
        const code = await responseErrorCode(response);
        if (code === "CREATOR_SESSION_GONE") input.dispatch({ type: "SESSION_GONE" });
        else input.dispatch({ type: "ERROR", error: { code, message: `Request Creator gagal (HTTP ${response.status}).`, retryable: response.status >= 500 } });
        return;
      }
      if (response.body === null) {
        input.dispatch({ type: "ERROR", error: { code: "CREATOR_STREAM_UNAVAILABLE", message: "Stream Creator tidak tersedia.", retryable: true } });
        return;
      }

      const held: HeldOperationCompletion = { event: null };
      const bufferedTerminalEvents: CreatorEventEnvelope[] = [];
      try {
        await consumeCreatorEventStream({
          stream: response.body,
          operationId,
          sessionId,
          onEvent: (event) => {
            if (event.type === "operation_completed") {
              held.event = event;
              return;
            }
            if (TERMINAL_DISPLAY_EVENT_TYPES.has(event.type)) {
              bufferedTerminalEvents.push(event);
              return;
            }
            input.dispatch({ type: "EVENT", event });
          },
        });
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) input.dispatch({ type: "STOPPED" });
        else input.dispatch({ type: "ERROR", error: { code: "CREATOR_STREAM_INVALID", message: "Stream Creator tidak valid.", retryable: true } });
        return;
      }

      const completion = held.event;
      if (completion === null) {
        input.dispatch({ type: "ERROR", error: { code: "CREATOR_STREAM_INCOMPLETE", message: "Stream Creator berakhir tanpa snapshot final.", retryable: true } });
        return;
      }
      if (!await verifySnapshotChecksums(completion.snapshot)) {
        input.dispatch({ type: "ERROR", error: { code: "CREATOR_SNAPSHOT_INVALID", message: "Snapshot akhir Creator gagal diverifikasi.", retryable: false } });
        return;
      }

      const beforeVersion = input.getState().workspaceVersion;
      // A single server operation can contain multiple promoted shell edits.
      // Accept any forward checkpoint because the complete snapshot and its
      // checksum are verified immediately below; reject only stale snapshots.
      if (completion.workspaceVersion < beforeVersion) {
        const currentSessionId = input.getState().sessionId;
        if (currentSessionId !== null) {
          try {
            const latest = await getCreatorSession({ sessionId: currentSessionId, scope: input.scope, fetchImpl });
            input.dispatch({ type: "SESSION_CONFLICT", info: latest });
            return;
          } catch {
            // The explicit conflict remains the user-visible recovery path.
          }
        }
        input.dispatch({ type: "ERROR", error: { code: "CREATOR_WORKSPACE_VERSION_GAP", message: "Versi workspace berubah di server. Muat ulang checkpoint sebelum melanjutkan.", retryable: true } });
        return;
      }

      const statusBeforeCommit = input.getState().status;
      if (statusBeforeCommit === "stopped" || statusBeforeCommit === "error") return;
      input.dispatch({ type: "EVENT", event: completion });
      input.dispatch({ type: "OPERATION_FINISHED" });
      for (const event of bufferedTerminalEvents) input.dispatch({ type: "EVENT", event });

      if (completion.continue) {
        // React may not have committed the completion snapshot when this
        // microtask runs. The server completion is authoritative, including
        // multi-edit workspace versions, so carry that version into the next
        // automatic request instead of replaying the stale stateRef value.
        queueMicrotask(() => void runNextBoundary(true, "", completion.workspaceVersion));
      } else {
        const after = input.getState();
        // An admin can submit while the automatic handshake is still in
        // flight. Preserve that instruction even when the handshake itself
        // reaches a terminal-looking state (for example, an over-eager model
        // reports ready without an admin request), then run it as the next
        // explicit boundary.
        if (pendingBoundaryInstructions.length > 0 || after.queuedBoundaryInstructions.length > 0) {
          // Let React commit the completion snapshot/version before building
          // the queued request; a microtask can run before stateRef updates.
          // The completion carries the authoritative version, so use it even
          // if the render commit is still pending when the timer fires.
          setTimeout(() => void runNextBoundary(true, "", completion.workspaceVersion), 0);
        }
      }
    } finally {
      isFetching = false;
      activeController = null;
    }
  }

  function submit(instruction: string) {
    // The workspace starts one model turn automatically to establish the
    // session context. That handshake has no admin instruction; do not put an
    // empty transcript item on the wire because the protocol requires every
    // transcript message to contain content.
    if (instruction.trim().length > 0) {
      input.dispatch({ type: "COMPOSER_SUBMITTED", instruction });
      if (isFetching) pendingBoundaryInstructions.push(instruction);
    }
    void runNextBoundary(false, instruction);
  }

  return {
    start: submit,
    queue: submit,
    stop(reason = "admin") {
      if (disposed && reason !== "page_unload") return;
      disposed = true;
      pendingBoundaryInstructions = [];
      input.dispatch({ type: "SESSION_STOPPING" });
      activeController?.abort();
      const sessionId = input.getState().sessionId;
      if (sessionId !== null) {
        void stopCreatorSession({ sessionId, scope: input.scope, keepalive: reason === "page_unload", fetchImpl })
          .catch(() => undefined)
          .finally(() => input.dispatch({ type: "STOPPED" }));
      } else {
        input.dispatch({ type: "STOPPED" });
      }
    },
    retry() {
      if (!disposed) void runNextBoundary(true);
    },
    dispose(skipServerStop = false) {
      if (!disposed && skipServerStop) {
        disposed = true;
        activeController?.abort();
      } else if (!disposed) {
        this.stop("page_unload");
      }
    },
  };
}
