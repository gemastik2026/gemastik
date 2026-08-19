"use client";

import { useCallback, useEffect, useReducer, useRef, useState, useTransition } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { SkillSaveData, SkillStudioConflict } from "@/components/skill-studio/skill-editor-surface";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { CreatorIntent, CreatorRunRequest } from "@/lib/skill-creator/contracts";
import type { SkillStudioState, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import { PlatformOwnerSelect } from "@/components/admin/platform-owner-select";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { createInitialSkillCreatorState, skillCreatorReducer } from "./reducer";
import type { SkillCreatorState } from "./reducer";
import { createCreatorStreamController } from "./stream-client";
import type { CreatorStreamController } from "./stream-client";
import { CreatorHeader } from "./creator-header";
import { ActivityStream } from "./activity-stream";
import { Composer } from "./composer";
import { ArtifactDrawer } from "./artifact-drawer";
import {
  createCreatorSession,
  stopCreatorSession,
  workspaceSnapshotFromFiles,
} from "./workspace-client";

export type SkillCreatorWorkspaceProps = {
  agentId: string;
  initialStudioState: SkillStudioState;
  creatorAvailability:
    | { status: "available"; workflowRevisionId: string }
    | { status: "unavailable"; code: string; message: string };
  scope: CreatorRunRequest["scope"];
  intent: CreatorIntent;
  baselineRevisionId: string | null;
  basePath: string;
  onSaveCreator(
    sessionId: string,
    expectedWorkspaceVersion: number,
    expectedLockVersion: number,
    ownerRequest?: SkillStudioState["ownerRequest"],
  ): Promise<ManagementActionResult<SkillSaveData & { workspaceVersion: number }>>;
  onPublish(
    skillId: string,
    lockVersion: number,
  ): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>>;
  onReload(): Promise<SkillStudioState>;
  onValidate(files: SkillWorkingFile[]): Promise<ManagementActionResult<SkillValidationResult>>;
  onValidateCreator(
    sessionId: string,
    expectedWorkspaceVersion: number,
  ): Promise<ManagementActionResult<SkillValidationResult>>;
  ownerOptions?: PlatformOwnerOption[];
};

export function SkillCreatorWorkspace({
  initialStudioState,
  agentId,
  creatorAvailability,
  scope,
  intent,
  baselineRevisionId,
  basePath,
  onSaveCreator,
  onPublish,
  onReload,
  onValidate,
  onValidateCreator,
  ownerOptions = [],
}: SkillCreatorWorkspaceProps) {
  const [state, dispatch] = useReducer(
    skillCreatorReducer,
    undefined,
    () => {
      const initial = createInitialSkillCreatorState({
        sessionId: null,
        workflowRevisionId:
          creatorAvailability.status === "available"
            ? creatorAvailability.workflowRevisionId
            : "workflow-unavailable",
        targetSkillId: initialStudioState.skillId,
        baselineRevisionId,
        files: initialStudioState.files,
        validation: initialStudioState.validation,
      });
      return {
        ...initial,
        studio: {
          ...initial.studio,
          publicationStatus: initialStudioState.publicationStatus,
          lockVersion: initialStudioState.lockVersion,
          ownerRequest: initialStudioState.ownerRequest,
        },
      };
    },
  );

  const stateRef = useRef(state);
  const dispatchRef = useRef(dispatch);
  const controllerRef = useRef<CreatorStreamController | null>(null);
  const pendingComposerInstructionsRef = useRef<string[]>([]);
  const sessionGenerationRef = useRef(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef(scope);
  useEffect(() => {
    stateRef.current = state;
    dispatchRef.current = dispatch;
    scopeRef.current = scope;
  }, [dispatch, scope, state]);
  const scopeKey = JSON.stringify(scope);
  const workflowRevisionId =
    creatorAvailability.status === "available" ? creatorAvailability.workflowRevisionId : null;

  const [outcome, setOutcome] = useState<ManagementActionResult<SkillSaveData> | null>(null);
  const [conflict, setConflict] = useState<SkillStudioConflict | null>(null);
  const [savePending, startSaveTransition] = useTransition();
  const [publishPending, startPublishTransition] = useTransition();
  const [validatePending, startValidateTransition] = useTransition();
  const [composerValue, setComposerValue] = useState("");
  const [composerFocusKey, setComposerFocusKey] = useState(0);
  const prevStatusRef = useRef<SkillCreatorState["status"]>(state.status);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);

  useUnsavedChanges(state.studio.dirty);

  const startSession = useCallback(async (draft: SkillWorkingFile[], seedDraft = false, cancelled?: () => boolean) => {
    const generation = ++sessionGenerationRef.current;
    try {
      const initialSnapshot = seedDraft || stateRef.current.targetSkillId === null
        ? await workspaceSnapshotFromFiles(
            draft,
            1,
            seedDraft ? stateRef.current.lastStableSnapshot : null,
          )
        : null;
      const info = await createCreatorSession({
        scope: scopeRef.current,
        agentId,
        skillId: stateRef.current.targetSkillId,
        baselineRevisionId,
        initialSnapshot,
      });
      if (cancelled?.() || generation !== sessionGenerationRef.current) return;
      dispatchRef.current({ type: "SESSION_CREATED", info, draft: seedDraft ? draft : undefined });
    } catch (error) {
      if (cancelled?.() || generation !== sessionGenerationRef.current) return;
      const code = error instanceof Error && "code" in error ? String((error as { code: unknown }).code) : "CREATOR_SESSION_START_FAILED";
      dispatchRef.current({
        type: "ERROR",
        error: { code, message: "Sesi Creator tidak dapat dimulai. Draft manual tetap tersedia.", retryable: true },
      });
    }
  }, [agentId, baselineRevisionId]);

  useEffect(() => {
    if (creatorAvailability.status !== "available") return;
    let cancelled = false;
    void startSession(stateRef.current.studio.files, false, () => cancelled);
    return () => {
      cancelled = true;
      sessionGenerationRef.current += 1;
      controllerRef.current?.dispose();
      controllerRef.current = null;
    };
    // Depend only on primitives: a fresh object identity for scope from the
    // parent must not tear down the controller mid-flight (which would abort
    // in-flight operations). A genuinely different scope (rare) changes the
    // serialized key and restarts the session, which is acceptable.
  }, [creatorAvailability.status, workflowRevisionId, scopeKey, startSession]);

  useEffect(() => {
    if (state.sessionId === null || state.sessionState !== "active" || controllerRef.current !== null) return;
    const controller = createCreatorStreamController({
      getState: () => stateRef.current,
      dispatch: (action) => dispatchRef.current(action),
      scope: scopeRef.current,
    });
    controllerRef.current = controller;
    controller.start("");
    // The composer is intentionally available while the session/controller
    // effect is settling. Preserve an early admin submission instead of
    // dropping it when the ref has not been populated yet.
    const pendingInstructions = pendingComposerInstructionsRef.current.splice(0);
    for (const instruction of pendingInstructions) controller.queue(instruction);
    const handlePageHide = () => controller.stop("page_unload");
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, [state.sessionId, state.sessionState]);

  useEffect(() => {
    const previous = prevStatusRef.current;
    prevStatusRef.current = state.status;
    if (
      previous === "running"
      && state.status !== "running"
      && state.status !== "waiting_admin"
    ) {
      setComposerFocusKey((key) => key + 1);
    }
  }, [state.status]);

  useEffect(() => {
    if (state.status !== "error" || state.error === null) return;
    const alerts = document.querySelectorAll<HTMLElement>("[data-creator-error]");
    alerts.item(alerts.length - 1)?.focus();
  }, [state.status, state.error]);

  useEffect(() => {
    if (outcome && outcome.status !== "success") {
      summaryRef.current?.focus();
    }
  }, [outcome]);

  useEffect(() => {
    if (state.selectedArtifact !== null) {
      drawerTriggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
  }, [state.selectedArtifact]);

  const handleCloseDrawer = useCallback(() => {
    dispatch({ type: "SELECT_ARTIFACT", artifact: null });
  }, []);

  const handleDrawerClosed = useCallback(() => {
    const trigger = drawerTriggerRef.current;
    if (!trigger) return;
    const restore = () => {
      if (!document.contains(trigger)) return;
      const active = document.activeElement;
      if (active === trigger) return;
      if (active !== null && active !== document.body && document.contains(active)) return;
      trigger.focus();
    };
    restore();
    const first = window.setTimeout(restore, 50);
    const second = window.setTimeout(restore, 150);
    window.setTimeout(() => {
      window.clearTimeout(first);
      window.clearTimeout(second);
    }, 200);
  }, []);

  const save = useCallback(() => startSaveTransition(async () => {
    const current = stateRef.current.studio;
    setOutcome(null);
    const currentState = stateRef.current;
    const result = currentState.sessionId !== null && currentState.studio.lockVersion !== null
      ? currentState.studio.ownerRequest
        ? await onSaveCreator(currentState.sessionId, currentState.workspaceVersion, currentState.studio.lockVersion, currentState.studio.ownerRequest)
        : await onSaveCreator(currentState.sessionId, currentState.workspaceVersion, currentState.studio.lockVersion)
      : { status: "unavailable" as const, message: "Sesi Creator belum aktif. Tunggu AI menyelesaikan inisialisasi." };
    if (result.status === "success") {
      if (currentState.sessionId !== null) {
        dispatch({ type: "SESSION_STOPPING" });
        try {
          await stopCreatorSession({ sessionId: currentState.sessionId, scope: scopeRef.current });
        } catch {
          setOutcome({ status: "unavailable", message: "Sesi Creator tidak dapat dihentikan dengan aman setelah Save." });
          return;
        }
        controllerRef.current?.dispose(true);
        controllerRef.current = null;
        dispatch({ type: "SESSION_RETIRED" });
      }
      setOutcome(result);
      const skillId = result.data.skillId ?? current.skillId;
      if (skillId !== null) {
        dispatch({ type: "SAVE_SUCCEEDED", skillId, lockVersion: result.data.lockVersion });
      } else {
        dispatch({
          type: "STUDIO_ACTION",
          action: {
            type: "LOAD_STATE",
            state: { ...current, lockVersion: result.data.lockVersion, dirty: false },
          },
        });
      }
      setConflict(null);
    } else if (result.status === "conflict") {
      setOutcome(result);
      setConflict({ local: current, latest: null });
    } else {
      setOutcome(result);
    }
  }), [onSaveCreator]);

  const publish = useCallback(() => startPublishTransition(async () => {
    const current = stateRef.current;
    const skillId = current.targetSkillId ?? current.studio.skillId;
    if (skillId === null || current.studio.lockVersion === null) return;
    const result = await onPublish(skillId, current.studio.lockVersion);
    if (result.status === "success") {
      dispatch({ type: "PUBLISH_SUCCEEDED", lockVersion: result.data.lockVersion });
      setOutcome(null);
    } else {
      setOutcome(result);
    }
  }), [onPublish]);

  const handleReload = useCallback(() => startSaveTransition(async () => {
    try {
      const latest = await onReload();
      setConflict((prev) => (prev ? { ...prev, latest } : null));
    } catch {
      setOutcome({ status: "unavailable", message: "Gagal memuat versi terbaru." });
    }
  }), [onReload]);

  const handleValidate = useCallback(() => startValidateTransition(async () => {
    const current = stateRef.current;
    const result = current.sessionId !== null
      ? await onValidateCreator(current.sessionId, current.workspaceVersion)
      : await onValidate(current.studio.files);
    dispatch({
      type: "STUDIO_ACTION",
      action: {
        type: "SET_VALIDATION",
        validation: result.status === "success" ? result.data : null,
      },
    });
    if (result.status === "success") {
      dispatch({ type: "SELECT_ARTIFACT", artifact: { kind: "validation" } });
    }
  }), [onValidate, onValidateCreator]);

  const handleUseServer = useCallback(() => {
    if (!conflict?.latest) return;
    dispatch({ type: "STUDIO_ACTION", action: { type: "LOAD_STATE", state: conflict.latest } });
    setConflict(null);
    setOutcome(null);
  }, [conflict]);

  const handleRebase = useCallback(() => {
    if (!conflict?.latest) return;
    dispatch({
      type: "STUDIO_ACTION",
      action: {
        type: "LOAD_STATE",
        state: { ...stateRef.current.studio, lockVersion: conflict.latest.lockVersion },
      },
    });
    setConflict(null);
    setOutcome(null);
  }, [conflict]);

  const handleStop = useCallback(() => {
    controllerRef.current?.stop("admin");
  }, []);

  const handleRetry = useCallback(() => {
    controllerRef.current?.retry();
  }, []);

  const handleRecoverSession = useCallback(() => {
    controllerRef.current?.dispose();
    controllerRef.current = null;
    void startSession(stateRef.current.studio.files, true);
  }, [startSession]);

  const handleReloadSession = useCallback(() => {
    const latest = stateRef.current.sessionConflict;
    if (latest === null) return;
    dispatch({ type: "SESSION_CREATED", info: latest });
  }, []);

  const handleRestartFromSaved = useCallback(() => {
    dispatch({ type: "RESTART_FROM_SAVED" });
  }, []);

  const handleSelectArtifact = useCallback((artifact: SkillCreatorState["selectedArtifact"]) => {
    dispatch({ type: "SELECT_ARTIFACT", artifact });
  }, []);

  const handleOpenFile = useCallback((path: string) => {
    dispatch({ type: "STUDIO_ACTION", action: { type: "SET_SELECTED_PATH", path } });
    dispatch({ type: "SELECT_ARTIFACT", artifact: { kind: "files", paths: [path] } });
  }, []);

  const handleComposerSubmit = useCallback(() => {
    const instruction = composerValue.trim();
    if (instruction.length === 0) return;
    setComposerValue("");
    const controller = controllerRef.current;
    if (controller === null) {
      pendingComposerInstructionsRef.current.push(instruction);
    } else if (stateRef.current.status === "running") {
      controllerRef.current?.queue(instruction);
    } else {
      controllerRef.current?.start(instruction);
    }
  }, [composerValue]);

  const hasSkillMd = state.studio.files.some((file) => file.path === "SKILL.md");
  const validationStatus = state.studio.validation?.status;
  const canSave = state.sessionId !== null
    && state.sessionState === "active"
    && validationStatus !== "invalid"
    && hasSkillMd;
  const canPublish =
    (state.targetSkillId !== null || state.studio.skillId !== null)
    && state.studio.publicationStatus === "unpublished";
  const savedTargetExists = state.studio.skillId !== null;
  const aiDisabled = creatorAvailability.status === "unavailable";

  return (
    <div className="flex flex-col gap-4">
      <CreatorHeader
        basePath={basePath}
        targetSkillId={state.targetSkillId}
        sessionState={state.sessionState}
        workspaceVersion={state.workspaceVersion}
        canRecoverSession={state.canRecoverSession}
        publicationStatus={state.studio.publicationStatus}
        workflowRevisionId={state.workflowRevisionId}
        intent={intent}
        status={state.status}
        running={state.status === "running"}
        canSave={canSave}
        savePending={savePending}
        canPublish={canPublish}
        publishPending={publishPending}
        conflict={Boolean(conflict || state.sessionConflict)}
        aiDisabled={aiDisabled}
        onStop={handleStop}
        onSave={save}
        onPublish={publish}
      />

      {state.targetSkillId === null && state.studio.skillId === null && ownerOptions.length ? <PlatformOwnerSelect
        value={state.studio.ownerRequest ?? { kind: "platform" }}
        options={ownerOptions}
        onChange={(ownerRequest) => dispatch({ type: "STUDIO_ACTION", action: { type: "SET_OWNER_REQUEST", ownerRequest } })}
      /> : null}

      {creatorAvailability.status === "unavailable" ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>AI Creator tidak tersedia</AlertTitle>
          <AlertDescription>
            {creatorAvailability.message}
            <span className="mt-1 block font-mono text-xs">{creatorAvailability.code}</span>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.canRecoverSession ? (
        <Alert variant="destructive" data-creator-error tabIndex={-1}>
          <AlertCircleIcon />
          <AlertTitle>Sesi Creator sudah berakhir</AlertTitle>
          <AlertDescription>
            Draft terakhir tetap tersedia di workspace Creator. Mulai sesi baru dari draft terakhir untuk melanjutkan.
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={handleRecoverSession}>
              Mulai sesi baru dari draft terakhir
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.sessionConflict ? (
        <Alert variant="destructive" data-creator-error tabIndex={-1}>
          <AlertCircleIcon />
          <AlertTitle>Konflik versi workspace</AlertTitle>
          <AlertDescription>
            Workspace server berubah saat operasi berjalan. Draft lokal tetap utuh sampai Anda memilih versi server.
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={handleReloadSession}>
              Muat ulang checkpoint server
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {outcome && outcome.status !== "success" ? (
        <Alert
          ref={summaryRef}
          tabIndex={-1}
          role="alert"
          aria-label="Periksa input skill"
          variant="destructive"
        >
          <AlertCircleIcon />
          <AlertTitle>
            {outcome.status === "conflict" ? "Konflik penyimpanan" : "Skill belum tersimpan"}
          </AlertTitle>
          <AlertDescription>{outcome.message}</AlertDescription>
          {conflict && !conflict.latest ? (
            <div className="mt-2">
              <Button type="button" variant="outline" size="sm" onClick={handleReload}>
                Muat versi terbaru
              </Button>
            </div>
          ) : null}
          {conflict?.latest ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleUseServer}>
                Gunakan versi server
              </Button>
              <Button type="button" size="sm" onClick={handleRebase}>
                Terapkan ulang perubahan lokal
              </Button>
            </div>
          ) : null}
        </Alert>
      ) : null}

      <ActivityStream
        transcript={state.transcript}
        events={state.events}
        timeline={state.timeline}
        status={state.status}
        savedTargetExists={savedTargetExists}
        onSelectArtifact={handleSelectArtifact}
        onRetry={handleRetry}
        onRestartFromSaved={handleRestartFromSaved}
      />

      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {savePending
          ? "Menyimpan\u2026"
          : state.studio.dirty
            ? "Belum disimpan"
            : "Tersimpan"}
      </p>
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        Sesi workspace: {state.sessionState}; versi {state.workspaceVersion}
      </p>

      <Composer
        value={composerValue}
        onChange={setComposerValue}
        onSubmit={handleComposerSubmit}
        disabled={aiDisabled}
        autoFocusKey={composerFocusKey}
      />

      <ArtifactDrawer
        open={state.selectedArtifact !== null}
        onClose={handleCloseDrawer}
        onClosed={handleDrawerClosed}
        artifact={state.selectedArtifact ?? { kind: "files", paths: [state.studio.selectedPath] }}
        creator={state}
        dispatch={dispatch}
        onValidate={handleValidate}
        validatePending={validatePending}
        onOpenFile={handleOpenFile}
      />
    </div>
  );
}
