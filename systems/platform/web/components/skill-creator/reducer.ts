import { skillStudioReducer, type SkillStudioAction } from "@/lib/skills/editor-state";
import type {
  SkillStudioState,
  SkillValidationResult,
  SkillWorkingFile,
} from "@/lib/skills/types";
import type {
  CreatorContextItem,
  CreatorEventEnvelope,
  CreatorEvaluationResult,
  CreatorMode,
  CreatorStatus,
  CreatorTestCase,
  CreatorTranscriptItem,
} from "@/lib/skill-creator/contracts";
import type {
  CreatorSessionInfo,
  CreatorWorkspacePatchOperation,
  CreatorWorkspaceSnapshot,
} from "@/lib/skill-creator/workspace-contracts";
import { workingFilesFromSnapshot } from "./workspace-client";

export type SkillCreatorState = {
  sessionId: string | null;
  workflowRevisionId: string;
  workspaceVersion: number;
  sessionState: "starting" | "active" | "gone" | "stopping";
  pendingManualPatch: CreatorWorkspacePatchOperation[];
  canRecoverSession: boolean;
  sessionConflict: CreatorSessionInfo | null;
  targetSkillId: string | null;
  baselineRevisionId: string | null;
  mode: CreatorMode;
  status: CreatorStatus;
  studio: SkillStudioState;
  savedFiles: SkillWorkingFile[];
  lastStableFiles: SkillWorkingFile[];
  lastStableSnapshot: CreatorWorkspaceSnapshot | null;
  transcript: CreatorTranscriptItem[];
  context: CreatorContextItem[];
  events: CreatorEventEnvelope[];
  timeline: Array<{ kind: "transcript" | "event"; id: string }>;
  testCases: CreatorTestCase[];
  evaluationResults: CreatorEvaluationResult[];
  activeOperationId: string | null;
  activeOperationBaseRootChecksum: string | null;
  queuedBoundaryInstructions: string[];
  selectedArtifact:
    | { kind: "files"; paths: string[] }
    | { kind: "validation" }
    | { kind: "test_cases" }
    | { kind: "evaluation"; resultId: string }
    | null;
  error: { code: string; message: string; retryable: boolean } | null;
};

export type SkillCreatorAction =
  | { type: "SET_MODE"; mode: CreatorMode }
  | { type: "COMPOSER_SUBMITTED"; instruction: string }
  | { type: "EVENT"; event: CreatorEventEnvelope }
  | { type: "CONTEXT_APPENDED"; item: CreatorContextItem }
  | { type: "OPERATION_STARTED"; operationId: string; baseRootChecksum: string }
  | { type: "OPERATION_BASE_CHECKSUM"; baseRootChecksum: string }
  | { type: "COMMIT_OPERATION_SNAPSHOT"; files: SkillWorkingFile[]; rootChecksum: string }
  | { type: "OPERATION_FINISHED" }
  | { type: "STOPPED" }
  | { type: "ERROR"; error: { code: string; message: string; retryable: boolean } }
  | { type: "RETRY" }
  | { type: "RESTART_FROM_SAVED" }
  | { type: "STUDIO_ACTION"; action: SkillStudioAction }
  | { type: "SELECT_ARTIFACT"; artifact: SkillCreatorState["selectedArtifact"] }
  | { type: "SET_TEST_CASES"; testCases: CreatorTestCase[] }
  | { type: "SESSION_CREATED"; info: CreatorSessionInfo; draft?: SkillWorkingFile[] }
  | { type: "SESSION_STOPPING" }
  | { type: "SESSION_GONE" }
  | { type: "SESSION_RETIRED" }
  | { type: "SESSION_CONFLICT"; info: CreatorSessionInfo }
  | { type: "PATCH_STARTED"; operations: CreatorWorkspacePatchOperation[] }
  | { type: "PATCH_SUCCEEDED"; info: CreatorSessionInfo }
  | { type: "PATCH_FAILED"; error: { code: string; message: string; retryable: boolean } }
  | { type: "SAVE_SUCCEEDED"; skillId: string; lockVersion: number }
  | { type: "PUBLISH_SUCCEEDED"; lockVersion: number };

const EVENT_STATUS: Partial<Record<CreatorEventEnvelope["type"], CreatorStatus>> = {
  session_started: "running",
  assistant_message: "running",
  admin_question: "waiting_admin",
  assumption: "running",
  activity_started: "running",
  activity_completed: "running",
  activity_failed: "running",
  working_files_changed: "running",
  validation_result: "running",
  test_cases_defined: "running",
  evaluation_result: "running",
  ready: "ready",
  stopped: "stopped",
  error: "error",
};

function transcriptItem(
  id: string,
  role: "admin" | "assistant",
  content: string,
  createdAt: string,
): CreatorTranscriptItem {
  return { id, role, content, createdAt };
}

function withSelectedPathValidated(
  studio: SkillStudioState,
  files: SkillWorkingFile[],
  dirty = true,
): SkillStudioState {
  const selectedPath = studio.files.some((file) => file.path === studio.selectedPath)
    ? studio.selectedPath
    : files.some((file) => file.path === "SKILL.md")
      ? "SKILL.md"
      : (files[0]?.path ?? "SKILL.md");
  return { ...studio, files, selectedPath, dirty };
}

export function skillCreatorReducer(
  state: SkillCreatorState,
  action: SkillCreatorAction,
): SkillCreatorState {
  switch (action.type) {
    case "SET_MODE":
      return { ...state, mode: action.mode };

    case "COMPOSER_SUBMITTED": {
      const item = transcriptItem(
        crypto.randomUUID(),
        "admin",
        action.instruction,
        new Date().toISOString(),
      );
      return {
        ...state,
        transcript: [...state.transcript, item],
        timeline: [...state.timeline, { kind: "transcript", id: item.id }],
        queuedBoundaryInstructions: [
          ...state.queuedBoundaryInstructions,
          action.instruction,
        ],
      };
    }

    case "EVENT": {
      const event = action.event;
      const timelineEntry: SkillCreatorState["timeline"][number] = {
        kind: "event",
        id: event.eventId,
      };

      if (event.type === "assistant_message") {
        const item = transcriptItem(
          event.messageId,
          "assistant",
          event.content,
          event.createdAt,
        );
        return {
          ...state,
          status: "running",
          error: null,
          transcript: [...state.transcript, item],
          timeline: [...state.timeline, { kind: "transcript", id: item.id }],
        };
      }

      if (event.type === "admin_question") {
        const item = transcriptItem(
          event.messageId,
          "assistant",
          event.question,
          event.createdAt,
        );
        return {
          ...state,
          status: "waiting_admin",
          error: null,
          transcript: [...state.transcript, item],
          timeline: [...state.timeline, { kind: "transcript", id: item.id }],
        };
      }

      if (event.type === "operation_completed") {
        if (!Number.isInteger(event.workspaceVersion) || event.workspaceVersion < state.workspaceVersion || event.workspaceVersion > state.workspaceVersion + 1) {
          return {
            ...state,
            status: "error",
            activeOperationId: null,
            activeOperationBaseRootChecksum: null,
            queuedBoundaryInstructions: [],
            error: {
              code: "CREATOR_WORKSPACE_VERSION_GAP",
              message: "Versi workspace Creator tidak berurutan. Muat ulang checkpoint server.",
              retryable: true,
            },
          };
        }
        const completedStatus: CreatorStatus = !event.continue && state.status === "running"
          ? "waiting_admin"
          : state.status;
        if (event.workspaceVersion === state.workspaceVersion) {
          return {
            ...state,
            status: completedStatus,
            error: null,
            events: [...state.events, event],
            timeline: [...state.timeline, timelineEntry],
          };
        }
        if (state.sessionId === null) return state;
        const files = workingFilesFromSnapshot(event.snapshot, state.sessionId);
        return {
          ...state,
          status: completedStatus,
          workspaceVersion: event.workspaceVersion,
          sessionState: "active",
          canRecoverSession: false,
          studio: withSelectedPathValidated(state.studio, files),
          lastStableFiles: files,
          lastStableSnapshot: event.snapshot,
          error: null,
          events: [...state.events, event],
          timeline: [...state.timeline, timelineEntry],
        };
      }

      const status = EVENT_STATUS[event.type];
      if (status === undefined) return state;

      let next: SkillCreatorState = {
        ...state,
        status,
        error: null,
        events: [...state.events, event],
        timeline: [...state.timeline, timelineEntry],
        sessionState: state.sessionId === null ? state.sessionState : "active",
        canRecoverSession: false,
      };

      if (event.type === "validation_result") {
        const validation: SkillValidationResult = {
          status: event.status,
          errors: event.errors,
          warnings: event.warnings,
        };
        next = { ...next, studio: { ...next.studio, validation } };
      } else if (event.type === "test_cases_defined") {
        next = { ...next, testCases: event.testCases };
      } else if (event.type === "evaluation_result") {
        const result: CreatorEvaluationResult = {
          id: event.id,
          testCaseId: event.testCaseId,
          candidate: event.candidate,
          baseline: event.baseline,
          comparison: event.comparison,
        };
        const existing = next.evaluationResults.some((entry) => entry.id === result.id);
        next = {
          ...next,
          evaluationResults: existing
            ? next.evaluationResults.map((entry) =>
                entry.id === result.id ? result : entry,
              )
            : [...next.evaluationResults, result],
        };
      } else if (event.type === "error") {
        next = {
          ...next,
          error: {
            code: event.code,
            message: event.message,
            retryable: event.retryable,
          },
        };
      }

      return next;
    }

    case "CONTEXT_APPENDED":
      return { ...state, context: [...state.context, action.item] };

    case "OPERATION_STARTED":
      return {
        ...state,
        status: "running",
        activeOperationId: action.operationId,
        activeOperationBaseRootChecksum: action.baseRootChecksum,
        queuedBoundaryInstructions: [],
        error: null,
      };

    case "OPERATION_BASE_CHECKSUM":
      return {
        ...state,
        activeOperationBaseRootChecksum: action.baseRootChecksum,
      };

    case "COMMIT_OPERATION_SNAPSHOT":
      return {
        ...state,
        studio: withSelectedPathValidated(state.studio, action.files),
        lastStableFiles: action.files,
      };

    case "OPERATION_FINISHED":
      return {
        ...state,
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
      };

    case "STOPPED":
      return {
        ...state,
        status: "stopped",
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
        queuedBoundaryInstructions: [],
        error: null,
        sessionState: "gone",
        canRecoverSession: true,
      };

    case "ERROR":
      return {
        ...state,
        status: "error",
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
        queuedBoundaryInstructions: [],
        error: action.error,
      };

    case "SESSION_CREATED": {
      const files = workingFilesFromSnapshot(action.info.snapshot, action.info.sessionId);
      const visibleFiles = action.draft ?? files;
      return {
        ...state,
        sessionId: action.info.sessionId,
        workflowRevisionId: action.info.workflowRevisionId,
        workspaceVersion: action.info.snapshot.workspaceVersion,
        sessionState: "active",
        canRecoverSession: false,
        sessionConflict: null,
        studio: withSelectedPathValidated(state.studio, visibleFiles, action.draft ? state.studio.dirty : false),
        lastStableFiles: files,
        lastStableSnapshot: action.info.snapshot,
        error: null,
      };
    }

    case "SESSION_STOPPING":
      return { ...state, sessionState: "stopping" };

    case "SESSION_GONE":
      return {
        ...state,
        sessionId: null,
        sessionState: "gone",
        status: "error",
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
        queuedBoundaryInstructions: [],
        canRecoverSession: true,
        sessionConflict: null,
        error: {
          code: "CREATOR_SESSION_GONE",
          message: "Sesi Creator sudah berakhir. Mulai sesi baru dari draft terakhir.",
          retryable: false,
        },
      };

    case "SESSION_RETIRED":
      return {
        ...state,
        sessionId: null,
        sessionState: "gone",
        canRecoverSession: false,
        sessionConflict: null,
        error: null,
      };

    case "SESSION_CONFLICT":
      return {
        ...state,
        status: "error",
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
        queuedBoundaryInstructions: [],
        sessionConflict: action.info,
        error: {
          code: "CREATOR_WORKSPACE_VERSION_GAP",
          message: "Versi workspace berubah di server. Muat ulang checkpoint sebelum melanjutkan.",
          retryable: true,
        },
      };

    case "PATCH_STARTED":
      return { ...state, pendingManualPatch: action.operations };

    case "PATCH_SUCCEEDED": {
      if (action.info.snapshot.workspaceVersion !== state.workspaceVersion + 1) {
        return {
          ...state,
          status: "error",
          pendingManualPatch: [],
          sessionConflict: action.info,
          error: {
            code: "CREATOR_WORKSPACE_VERSION_GAP",
            message: "Versi workspace berubah di server. Muat ulang checkpoint sebelum melanjutkan.",
            retryable: true,
          },
        };
      }
      const files = state.sessionId === null
        ? state.lastStableFiles
        : workingFilesFromSnapshot(action.info.snapshot, action.info.sessionId);
      return {
        ...state,
        sessionId: action.info.sessionId,
        workflowRevisionId: action.info.workflowRevisionId,
        workspaceVersion: action.info.snapshot.workspaceVersion,
        sessionState: "active",
        canRecoverSession: false,
        sessionConflict: null,
        lastStableFiles: files,
        lastStableSnapshot: action.info.snapshot,
        pendingManualPatch: [],
        error: null,
      };
    }

    case "PATCH_FAILED":
      return {
        ...state,
        pendingManualPatch: [],
        ...(action.error.code === "CREATOR_SESSION_GONE"
          ? {
              sessionId: null,
              sessionState: "gone" as const,
              status: "error" as const,
              canRecoverSession: true,
              sessionConflict: null,
            }
          : {}),
        error: action.error,
      };

    case "RETRY":
      return { ...state, status: "running", error: null };

    case "RESTART_FROM_SAVED":
      return {
        ...state,
        status: "idle",
        studio: {
          ...state.studio,
          files: state.savedFiles,
          selectedPath: state.savedFiles.some((file) => file.path === "SKILL.md")
            ? "SKILL.md"
            : (state.savedFiles[0]?.path ?? "SKILL.md"),
          validation: null,
          dirty: false,
        },
        lastStableFiles: state.savedFiles,
        pendingManualPatch: [],
        sessionConflict: null,
        transcript: [],
        context: [],
        events: [],
        timeline: [],
        testCases: [],
        evaluationResults: [],
        activeOperationId: null,
        activeOperationBaseRootChecksum: null,
        queuedBoundaryInstructions: [],
        selectedArtifact: null,
        error: null,
      };

    case "STUDIO_ACTION": {
      const nextStudio = skillStudioReducer(state.studio, action.action);
      return {
        ...state,
        studio: nextStudio,
        lastStableFiles: state.lastStableFiles,
      };
    }

    case "SELECT_ARTIFACT":
      return { ...state, selectedArtifact: action.artifact };

    case "SET_TEST_CASES":
      return { ...state, testCases: action.testCases };

    case "SAVE_SUCCEEDED":
      return {
        ...state,
        targetSkillId: action.skillId,
        savedFiles: state.studio.files,
        studio: {
          ...state.studio,
          skillId: action.skillId,
          lockVersion: action.lockVersion,
          dirty: false,
        },
      };

    case "PUBLISH_SUCCEEDED":
      return {
        ...state,
        studio: {
          ...state.studio,
          publicationStatus: "published",
          lockVersion: action.lockVersion,
        },
      };

    default:
      return state;
  }
}

export function createInitialSkillCreatorState(input: {
  sessionId: string | null;
  workflowRevisionId: string;
  targetSkillId: string | null;
  baselineRevisionId: string | null;
  mode?: CreatorMode;
  files: SkillWorkingFile[];
  validation?: SkillValidationResult | null;
  workspaceVersion?: number;
  sessionState?: SkillCreatorState["sessionState"];
}): SkillCreatorState {
  const selectedPath = input.files.some((file) => file.path === "SKILL.md")
    ? "SKILL.md"
    : (input.files[0]?.path ?? "SKILL.md");
  return {
    sessionId: input.sessionId,
    workflowRevisionId: input.workflowRevisionId,
    workspaceVersion: input.workspaceVersion ?? 1,
    sessionState: input.sessionState ?? (input.sessionId ? "active" : "starting"),
    pendingManualPatch: [],
    canRecoverSession: false,
    sessionConflict: null,
    targetSkillId: input.targetSkillId,
    baselineRevisionId: input.baselineRevisionId,
    mode: input.mode ?? "collaborative",
    status: "idle",
    studio: {
      skillId: input.targetSkillId,
      lockVersion: null,
      publicationStatus: "unpublished",
      archivedAt: null,
      files: input.files,
      selectedPath,
      validation: input.validation ?? null,
      dirty: false,
    },
    savedFiles: input.files,
    lastStableFiles: input.files,
    lastStableSnapshot: null,
    transcript: [],
    context: [],
    events: [],
    timeline: [],
    testCases: [],
    evaluationResults: [],
    activeOperationId: null,
    activeOperationBaseRootChecksum: null,
    queuedBoundaryInstructions: [],
    selectedArtifact: null,
    error: null,
  };
}
