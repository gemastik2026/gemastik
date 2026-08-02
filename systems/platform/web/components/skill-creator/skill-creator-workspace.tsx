"use client";

import { useCallback, useEffect, useReducer, useRef, useState, useTransition } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { UploadSurface } from "@/components/skill-studio/upload-surface";
import type { McpReferenceProps, SkillSaveData, SkillStudioConflict, SkillStudioInspectAction } from "@/components/skill-studio/skill-editor-surface";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { CreatorMode, CreatorRequest } from "@/lib/skill-creator/contracts";
import type { SkillStudioState, SkillValidationResult, SkillWorkingFile } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { createInitialSkillCreatorState, skillCreatorReducer } from "./reducer";
import type { SkillCreatorAction, SkillCreatorState } from "./reducer";
import { createCreatorStreamController } from "./stream-client";
import type { CreatorStreamController } from "./stream-client";
import { CreatorHeader } from "./creator-header";
import { ActivityStream } from "./activity-stream";
import { Composer } from "./composer";
import { ArtifactDrawer } from "./artifact-drawer";

export type SkillCreatorWorkspaceProps = {
  initialStudioState: SkillStudioState;
  creatorAvailability:
    | { status: "available"; workflowRevisionId: string }
    | { status: "unavailable"; code: string; message: string };
  scope: CreatorRequest["scope"];
  baselineRevisionId: string | null;
  basePath: string;
  onSave(state: SkillStudioState): Promise<ManagementActionResult<SkillSaveData>>;
  onPublish(
    skillId: string,
    lockVersion: number,
  ): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>>;
  onReload(): Promise<SkillStudioState>;
  onInspect: SkillStudioInspectAction;
  onValidate(files: SkillWorkingFile[]): Promise<ManagementActionResult<SkillValidationResult>>;
  mcpReference: McpReferenceProps;
};

export function SkillCreatorWorkspace({
  initialStudioState,
  creatorAvailability,
  scope,
  baselineRevisionId,
  basePath,
  onSave,
  onPublish,
  onReload,
  onInspect,
  onValidate,
  mcpReference,
}: SkillCreatorWorkspaceProps) {
  const available = creatorAvailability.status === "available";
  const [state, dispatch] = useReducer(
    skillCreatorReducer,
    undefined,
    () => {
      const initial = createInitialSkillCreatorState({
        sessionId: crypto.randomUUID(),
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
        },
      };
    },
  );

  const stateRef = useRef(state);
  stateRef.current = state;
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const controllerRef = useRef<CreatorStreamController | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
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
  const [attachOpen, setAttachOpen] = useState(false);
  const prevStatusRef = useRef<SkillCreatorState["status"]>(state.status);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);

  useUnsavedChanges(state.studio.dirty);

  useEffect(() => {
    if (creatorAvailability.status !== "available") return;
    const controller = createCreatorStreamController({
      getState: () => stateRef.current,
      dispatch: (action) => dispatchRef.current(action),
      scope: scopeRef.current,
    });
    controllerRef.current = controller;
    controller.start("");
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
    // Depend only on primitives: a fresh object identity for scope from the
    // parent must not tear down the controller mid-flight (which would abort
    // in-flight operations). A genuinely different scope (rare) changes the
    // serialized key and restarts the session, which is acceptable.
  }, [creatorAvailability.status, workflowRevisionId, scopeKey]);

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
    const result = await onSave(current);
    setOutcome(result);
    if (result.status === "success") {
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
      setConflict({ local: current, latest: null });
    }
  }), [onSave]);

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
    const files = stateRef.current.studio.files;
    const result = await onValidate(files);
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
  }), [onValidate]);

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

  const handleChangeMode = useCallback((mode: CreatorMode) => {
    dispatch({ type: "SET_MODE", mode });
  }, []);

  const handleStop = useCallback(() => {
    controllerRef.current?.stop("admin");
  }, []);

  const handleRetry = useCallback(() => {
    controllerRef.current?.retry();
  }, []);

  const handleRestartFromSaved = useCallback(() => {
    dispatch({ type: "RESTART_FROM_SAVED" });
  }, []);

  const handleContinueManual = useCallback(() => {
    dispatch({
      type: "SELECT_ARTIFACT",
      artifact: { kind: "files", paths: [stateRef.current.studio.selectedPath] },
    });
  }, []);

  const handleSelectArtifact = useCallback((artifact: SkillCreatorState["selectedArtifact"]) => {
    dispatch({ type: "SELECT_ARTIFACT", artifact });
  }, []);

  const handleOpenFile = useCallback((path: string) => {
    dispatch({ type: "STUDIO_ACTION", action: { type: "SET_SELECTED_PATH", path } });
    dispatch({ type: "SELECT_ARTIFACT", artifact: { kind: "files", paths: [path] } });
  }, []);

  const handleOpenEditor = useCallback(() => {
    dispatch({
      type: "SELECT_ARTIFACT",
      artifact: { kind: "files", paths: [stateRef.current.studio.selectedPath] },
    });
  }, []);

  const handleComposerSubmit = useCallback(() => {
    const instruction = composerValue.trim();
    if (instruction.length === 0) return;
    setComposerValue("");
    if (stateRef.current.status === "running") {
      controllerRef.current?.queue(instruction);
    } else {
      controllerRef.current?.start(instruction);
    }
  }, [composerValue]);

  const handleApplyImport = useCallback((importData: {
    importId: string;
    kind: "entrypoint" | "package";
    files: SkillWorkingFile[];
    rootChecksum: string;
    validation: SkillValidationResult;
  }) => {
    dispatch({ type: "STUDIO_ACTION", action: { type: "SET_FILES", files: importData.files } });
    dispatch({
      type: "STUDIO_ACTION",
      action: { type: "SET_SELECTED_PATH", path: importData.files[0]?.path ?? "SKILL.md" },
    });
    setAttachOpen(false);
  }, []);

  const hasSkillMd = state.studio.files.some((file) => file.path === "SKILL.md");
  const validationStatus = state.studio.validation?.status;
  const canSave = validationStatus !== "invalid" && hasSkillMd;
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
        publicationStatus={state.studio.publicationStatus}
        workflowRevisionId={state.workflowRevisionId}
        mode={state.mode}
        status={state.status}
        running={state.status === "running"}
        canSave={canSave}
        savePending={savePending}
        canPublish={canPublish}
        publishPending={publishPending}
        conflict={Boolean(conflict)}
        aiDisabled={aiDisabled}
        onChangeMode={handleChangeMode}
        onStop={handleStop}
        onSave={save}
        onPublish={publish}
        onOpenEditor={handleOpenEditor}
      />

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
        onContinueManual={handleContinueManual}
        onRestartFromSaved={handleRestartFromSaved}
      />

      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {savePending
          ? "Menyimpan\u2026"
          : state.studio.dirty
            ? "Belum disimpan"
            : "Tersimpan"}
      </p>

      {attachOpen ? (
        <UploadSurface onInspect={onInspect} onApply={handleApplyImport} />
      ) : null}

      <Composer
        value={composerValue}
        onChange={setComposerValue}
        onSubmit={handleComposerSubmit}
        disabled={aiDisabled}
        autoFocusKey={composerFocusKey}
        onToggleAttach={() => setAttachOpen((open) => !open)}
        attachOpen={attachOpen}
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
        mcpReference={mcpReference}
      />
    </div>
  );
}
