import {
  CREATOR_PROTOCOL_VERSION,
  type CreatorContextItem,
  type CreatorEventEnvelope,
  type CreatorRequest,
} from "@/lib/skill-creator/contracts";
import { consumeCreatorEventStream } from "@/lib/skill-creator/ndjson";
import type { SkillWorkingFile } from "@/lib/skills/types";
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
  dispose(): void;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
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
  const sorted = [...files].sort((a, b) => compareUtf8Bytes(a.path, b.path));
  const parts: Uint8Array[] = [];
  for (const file of sorted) {
    parts.push(encoder.encode(file.path));
    parts.push(new Uint8Array([0x00]));
    parts.push(encoder.encode(file.checksum));
    parts.push(new Uint8Array([0x00]));
    parts.push(encoder.encode(String(file.byteSize)));
    parts.push(new Uint8Array([0x0a]));
  }
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return sha256Hex(bytes);
}

async function computeEffectiveRootChecksum(files: SkillWorkingFile[]): Promise<string> {
  const effective: Array<{ path: string; checksum: string; byteSize: number }> = [];
  const encoder = new TextEncoder();
  for (const file of files) {
    if (file.isText && file.text !== null) {
      const bytes = encoder.encode(file.text);
      effective.push({
        path: file.path,
        checksum: await sha256Hex(bytes),
        byteSize: bytes.byteLength,
      });
    } else {
      effective.push({ path: file.path, checksum: file.checksum, byteSize: file.byteSize });
    }
  }
  return computeRootChecksum(effective);
}

async function normalizeWorkingFiles(files: SkillWorkingFile[]): Promise<SkillWorkingFile[]> {
  const encoder = new TextEncoder();
  const normalized: SkillWorkingFile[] = [];
  for (const file of files) {
    if (file.isText && file.text !== null) {
      const bytes = encoder.encode(file.text);
      normalized.push({
        ...file,
        byteSize: bytes.byteLength,
        checksum: await sha256Hex(bytes),
      });
    } else {
      normalized.push(file);
    }
  }
  return normalized;
}

function identicalBinaryIdentity(
  previous: SkillWorkingFile,
  next: SkillWorkingFile,
): boolean {
  if (previous.isText || next.isText) return false;
  if (previous.id !== next.id || previous.path !== next.path) return false;
  if (previous.mimeType !== next.mimeType) return false;
  if (previous.byteSize !== next.byteSize || previous.checksum !== next.checksum) {
    return false;
  }
  if (previous.origin.kind !== "stored" || next.origin.kind !== "stored") return false;
  return (
    previous.origin.fileId === next.origin.fileId
    && previous.origin.checksum === next.origin.checksum
  );
}

export async function verifyCreatorSnapshot(
  previous: SkillWorkingFile[],
  next: SkillWorkingFile[],
  expectedRootChecksum: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const previousBinary = new Map<string, SkillWorkingFile>();
  for (const file of previous) {
    if (!file.isText) previousBinary.set(file.id, file);
  }
  const seenPaths = new Set<string>();
  const nextBinary = new Map<string, SkillWorkingFile>();
  for (const file of next) {
    if (seenPaths.has(file.path)) return false;
    seenPaths.add(file.path);
    if (file.isText) {
      if (file.text === null) return false;
      const bytes = encoder.encode(file.text);
      if (bytes.byteLength !== file.byteSize) return false;
      if ((await sha256Hex(bytes)) !== file.checksum) return false;
    } else {
      nextBinary.set(file.id, file);
      const prior = previousBinary.get(file.id);
      if (!prior || !identicalBinaryIdentity(prior, file)) return false;
    }
  }
  if (nextBinary.size !== previousBinary.size) return false;
  for (const id of previousBinary.keys()) {
    if (!nextBinary.has(id)) return false;
  }
  return (await computeRootChecksum(next)) === expectedRootChecksum;
}

function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "AbortError";
  }
  return (error as { name?: unknown } | null)?.name === "AbortError";
}

type HeldOperationCompletion = {
  snapshot: { files: SkillWorkingFile[]; rootChecksum: string } | null;
  continueFlag: boolean;
};

export function createCreatorStreamController(input: {
  getState(): SkillCreatorState;
  dispatch(action: SkillCreatorAction): void;
  scope: CreatorRequest["scope"];
  fetchImpl?: typeof fetch;
}): CreatorStreamController {
  const fetchImpl = input.fetchImpl ?? fetch;
  let disposed = false;
  let isFetching = false;
  let sessionStarted = false;
  let activeController: AbortController | null = null;

  async function responseErrorCode(response: Response): Promise<string> {
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error.length > 0) return body.error;
    } catch {
      // non-JSON error body; fall through to status mapping
    }
    return response.status >= 500 ? "CREATOR_SERVER_ERROR" : "CREATOR_REQUEST_FAILED";
  }

  async function runNextBoundary(force = false): Promise<void> {
    if (disposed || isFetching) return;
    isFetching = true;
    try {
      const stateBefore = input.getState();
      if (!force) {
        if (stateBefore.status === "stopped") return;
        // Deliberately no waiting_admin early-return here: after an ask_admin
        // boundary the server closes the stream with operation_completed.continue
        // === false (orchestrator finish("waiting_admin", false)), so the session
        // can only resume through a new boundary request that carries the admin's
        // reply. Blocking a queued reply while waiting_admin would deadlock the
        // session; isFetching already prevents concurrent fetches.
        if (stateBefore.status === "ready") return;
        if (stateBefore.status === "error" && stateBefore.error?.retryable === false) {
          return;
        }
      }
      if (stateBefore.status === "error") {
        input.dispatch({ type: "RETRY" });
      }

      const boundaryInstruction =
        stateBefore.queuedBoundaryInstructions.length > 0
          ? stateBefore.queuedBoundaryInstructions.join("\n").slice(0, MAX_BOUNDARY_INSTRUCTION_BYTES)
          : null;
      const submittedFiles = stateBefore.lastStableFiles;
      const operationId = crypto.randomUUID();

      input.dispatch({
        type: "OPERATION_STARTED",
        operationId,
        baseRootChecksum: "",
      });

      const workingFiles = await normalizeWorkingFiles(stateBefore.studio.files);
      const request: CreatorRequest = {
        version: CREATOR_PROTOCOL_VERSION,
        sessionId: stateBefore.sessionId,
        operationId,
        emitSessionStarted: !sessionStarted,
        scope: input.scope,
        workflowRevisionId: stateBefore.workflowRevisionId,
        target: {
          skillId: stateBefore.targetSkillId,
          baselineRevisionId: stateBefore.baselineRevisionId,
        },
        mode: stateBefore.mode,
        transcript: stateBefore.transcript,
        context: stateBefore.context,
        workingFiles,
        validation: stateBefore.studio.validation,
        testCases: stateBefore.testCases,
        evaluationResults: stateBefore.evaluationResults,
        boundaryInstruction,
      };

      const submittedRootChecksum = await computeEffectiveRootChecksum(submittedFiles);
      input.dispatch({
        type: "OPERATION_BASE_CHECKSUM",
        baseRootChecksum: submittedRootChecksum,
      });

      const controller = new AbortController();
      activeController = controller;

      let response: Response;
      try {
        response = await fetchImpl(API_ENDPOINT, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/x-ndjson",
          },
          body: JSON.stringify(request),
          credentials: "same-origin",
          signal: controller.signal,
        });
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) {
          input.dispatch({ type: "STOPPED" });
        } else {
          input.dispatch({
            type: "ERROR",
            error: {
              code: "CREATOR_NETWORK_FAILURE",
              message: "Gagal menghubungi server Creator.",
              retryable: true,
            },
          });
        }
        return;
      }

      sessionStarted = true;

      if (!response.ok) {
        input.dispatch({
          type: "ERROR",
          error: {
            code: await responseErrorCode(response),
            message: `Request Creator gagal (HTTP ${response.status}).`,
            retryable: response.status >= 500,
          },
        });
        return;
      }
      if (response.body === null) {
        input.dispatch({
          type: "ERROR",
          error: {
            code: "CREATOR_STREAM_UNAVAILABLE",
            message: "Stream Creator tidak tersedia.",
            retryable: true,
          },
        });
        return;
      }

      let held: HeldOperationCompletion = { snapshot: null, continueFlag: false };
      const bufferedTerminalEvents: CreatorEventEnvelope[] = [];
      try {
        await consumeCreatorEventStream({
          stream: response.body,
          operationId,
          onEvent: (event) => {
            if (event.type === "operation_completed") {
              held = {
                snapshot: {
                  files: event.workingFiles,
                  rootChecksum: event.rootChecksum,
                },
                continueFlag: event.continue,
              };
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
        if (isAbortError(error) || controller.signal.aborted) {
          input.dispatch({ type: "STOPPED" });
        } else {
          input.dispatch({
            type: "ERROR",
            error: {
              code: "CREATOR_STREAM_INVALID",
              message: "Stream Creator tidak valid.",
              retryable: true,
            },
          });
        }
        return;
      }

      if (held.snapshot === null) {
        input.dispatch({
          type: "ERROR",
          error: {
            code: "CREATOR_STREAM_INCOMPLETE",
            message: "Stream Creator berakhir tanpa snapshot final.",
            retryable: true,
          },
        });
        return;
      }
      const finalSnapshot = held.snapshot;
      const continueFlag = held.continueFlag;

      const stateAfter = input.getState();
      const currentStableRoot = await computeEffectiveRootChecksum(stateAfter.lastStableFiles);
      if (currentStableRoot !== submittedRootChecksum) {
        const item: CreatorContextItem = {
          id: crypto.randomUUID(),
          kind: "local_edit_conflict",
          content: {
            code: "CREATOR_LOCAL_EDIT_CONFLICT",
            submittedRootChecksum,
            currentRootChecksum: currentStableRoot,
          },
        };
        input.dispatch({ type: "CONTEXT_APPENDED", item });
      } else {
        const verified = await verifyCreatorSnapshot(
          submittedFiles,
          finalSnapshot.files,
          finalSnapshot.rootChecksum,
        );
        if (!verified) {
          input.dispatch({
            type: "ERROR",
            error: {
              code: "CREATOR_SNAPSHOT_INVALID",
              message: "Snapshot akhir Creator gagal diverifikasi.",
              retryable: false,
            },
          });
          return;
        }
      }

      const statusBeforeCommit = input.getState().status;
      if (statusBeforeCommit === "stopped" || statusBeforeCommit === "error") {
        return;
      }

      if (currentStableRoot === submittedRootChecksum) {
        input.dispatch({
          type: "COMMIT_OPERATION_SNAPSHOT",
          files: finalSnapshot.files,
          rootChecksum: finalSnapshot.rootChecksum,
        });
      }

      input.dispatch({ type: "OPERATION_FINISHED" });
      for (const event of bufferedTerminalEvents) {
        input.dispatch({ type: "EVENT", event });
      }
      if (continueFlag) {
        queueMicrotask(() => {
          void runNextBoundary();
        });
        return;
      }
      // An empty start boundary that ends waiting_admin can otherwise leave a
      // typed instruction parked in the queue: nothing advances the session
      // after the boundary ends with continue === false. If the admin already
      // queued a boundary instruction while this operation was in flight, roll
      // straight into the next operation carrying it.
      const stateAfterCompletion = input.getState();
      if (
        stateAfterCompletion.status === "waiting_admin"
        && stateAfterCompletion.queuedBoundaryInstructions.length > 0
      ) {
        queueMicrotask(() => {
          void runNextBoundary();
        });
      }
    } finally {
      isFetching = false;
      activeController = null;
    }
  }

  return {
    start(instruction: string) {
      if (instruction.trim().length > 0) {
        input.dispatch({ type: "COMPOSER_SUBMITTED", instruction });
      }
      void runNextBoundary(true);
    },
    queue(instruction: string) {
      if (instruction.trim().length > 0) {
        input.dispatch({ type: "COMPOSER_SUBMITTED", instruction });
      }
      void runNextBoundary();
    },
    stop(reason: "admin" | "page_unload" = "admin") {
      if (reason === "page_unload") disposed = true;
      activeController?.abort();
      input.dispatch({ type: "STOPPED" });
    },
    retry() {
      if (input.getState().status === "error") {
        input.dispatch({ type: "RETRY" });
      }
      void runNextBoundary(true);
    },
    dispose() {
      disposed = true;
      activeController?.abort();
    },
  };
}
