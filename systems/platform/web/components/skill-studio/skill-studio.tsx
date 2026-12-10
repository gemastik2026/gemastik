"use client";

import { useCallback, useReducer, useState, useTransition } from "react";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { skillStudioReducer } from "@/lib/skills/editor-state";
import type { SkillStudioState, SkillWorkingFile, SkillValidationResult } from "@/lib/skills/types";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import { PlatformOwnerSelect } from "@/components/admin/platform-owner-select";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { StudioHeader } from "./studio-header";
import {
  SkillEditorSurface,
  type SkillSaveData,
  type SkillStudioConflict,
} from "./skill-editor-surface";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  PpidSkillConversationPreview,
  type PpidSkillPreviewKey,
} from "./ppid-skill-conversation-preview";

export function SkillStudio({
  initialState,
  onSave,
  onReload,
  onInspect,
  onValidate,
  basePath,
  revisionId,
  initialMcpConnections = [],
  onRefreshMcpReference,
  mcpReferenceError = null,
  previewKey,
  ownerOptions = [],
}: {
  initialState: SkillStudioState;
  onSave: (state: SkillStudioState) => Promise<ManagementActionResult<SkillSaveData>>;
  onReload: () => Promise<SkillStudioState>;
  onInspect: (formData: FormData) => Promise<
    ManagementActionResult<{
      importId: string;
      kind: "entrypoint" | "package";
      files: SkillWorkingFile[];
      rootChecksum: string;
      validation: SkillValidationResult;
    }>
  >;
  onValidate: (files: SkillWorkingFile[]) => Promise<ManagementActionResult<SkillValidationResult>>;
  basePath: string;
  revisionId?: string;
  initialMcpConnections?: McpReferenceConnection[];
  onRefreshMcpReference?: (() => void) | (() => Promise<McpReferenceConnection[]>);
  mcpReferenceError?: string | null;
  previewKey?: PpidSkillPreviewKey | null;
  ownerOptions?: PlatformOwnerOption[];
}) {
  const [state, dispatch] = useReducer(skillStudioReducer, initialState);
  const [mcpReference, setMcpReference] = useState<{
    connections: McpReferenceConnection[];
    error: string | null;
  }>({ connections: initialMcpConnections, error: mcpReferenceError });
  const [outcome, setOutcome] = useState<ManagementActionResult<SkillSaveData> | null>(null);
  const [conflict, setConflict] = useState<SkillStudioConflict | null>(null);
  const [pending, startTransition] = useTransition();
  useUnsavedChanges(state.dirty);

  // The extracted surface resolves conflicts by dispatching LOAD_STATE; clearing
  // the parent-held conflict/outcome state here keeps both views in agreement.
  const surfaceDispatch = useCallback(
    (action: Parameters<typeof dispatch>[0]) => {
      dispatch(action);
      if (action.type === "LOAD_STATE") {
        setConflict(null);
        setOutcome(null);
      }
    },
    [dispatch],
  );

  const save = useCallback(() => {
    startTransition(async () => {
      setOutcome(null);
      const result = await onSave(state);
      setOutcome(result);
      if (result.status === "success") {
        dispatch({
          type: "LOAD_STATE",
          state: {
            ...state,
            skillId: result.data.skillId ?? state.skillId,
            lockVersion: result.data.lockVersion,
            dirty: false,
          },
        });
        setConflict(null);
      } else if (result.status === "conflict") {
        setConflict({ local: state, latest: null });
      }
    });
  }, [state, onSave]);

  const handleReload = useCallback(() => {
    startTransition(async () => {
      try {
        const latest = await onReload();
        setConflict((prev) => (prev ? { ...prev, latest } : null));
      } catch {
        setOutcome({ status: "unavailable", message: "Gagal memuat versi terbaru." });
      }
    });
  }, [onReload]);

  const handleValidate = useCallback(() => {
    startTransition(async () => {
      const result = await onValidate(state.files);
      if (result.status === "success") {
        dispatch({ type: "SET_VALIDATION", validation: result.data });
      } else {
        dispatch({ type: "SET_VALIDATION", validation: null });
      }
    });
  }, [state.files, onValidate]);

  const refreshMcpReference = useCallback(() => {
    if (!onRefreshMcpReference) return;
    startTransition(async () => {
      try {
        const connections = await onRefreshMcpReference();
        if (Array.isArray(connections)) {
          setMcpReference({ connections, error: null });
        }
      } catch (error) {
        setMcpReference((previous) => ({
          ...previous,
          error: error instanceof Error ? error.message : "Gagal memuat referensi MCP.",
        }));
      }
    });
  }, [onRefreshMcpReference, startTransition]);

  const editorContent = (
    <div className="flex flex-col gap-4">
      <StudioHeader basePath={basePath} />

      {state.skillId === null && ownerOptions.length ? (
        <PlatformOwnerSelect
          value={state.ownerRequest ?? { kind: "platform" }}
          options={ownerOptions}
          onChange={(ownerRequest) => {
            dispatch({ type: "SET_OWNER_REQUEST", ownerRequest });
          }}
        />
      ) : null}

      <SkillEditorSurface
        state={state}
        dispatch={surfaceDispatch}
        onSave={save}
        onReload={handleReload}
        onInspect={onInspect}
        onValidate={handleValidate}
        pending={pending}
        conflict={conflict}
        outcome={outcome}
        mcpReference={{
          initialConnections: mcpReference.connections,
          onRefresh: refreshMcpReference,
          error: mcpReference.error,
          pending,
        }}
      />
    </div>
  );

  if (!revisionId) {
    return <div className="flex flex-col gap-6">{editorContent}</div>;
  }

  return (
    <div className="flex flex-col gap-6">
      <Tabs defaultValue="editor">
        <TabsList>
          <TabsTrigger value="editor">Editor</TabsTrigger>
          {previewKey ? <TabsTrigger value="preview">Demo percakapan</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="editor">{editorContent}</TabsContent>
        {previewKey ? (
          <TabsContent value="preview">
            <PpidSkillConversationPreview skillName={previewKey} />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
