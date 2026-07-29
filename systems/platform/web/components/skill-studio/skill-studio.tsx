"use client";

import { useCallback, useEffect, useReducer, useRef, useState, useTransition } from "react";
import { AlertCircleIcon, Check, Circle, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { skillStudioReducer, createInitialSkillStudioState } from "@/lib/skills/editor-state";
import { applySkillProposal } from "@/lib/skills/proposal";
import type { SkillStudioState, SkillWorkingFile, SkillPackageFile, SkillValidationResult } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { StudioHeader } from "./studio-header";
import { FileTree } from "./file-tree";
import { FileEditor } from "./file-editor";
import { UploadSurface } from "./upload-surface";
import { AiPanel, type AiMessage, type SkillGeneratorResponseData } from "./ai-panel";
import type { SkillProposal } from "@/lib/skills/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EvaluationWorkspace } from "./evaluation/evaluation-workspace";
import { McpReferencePanel } from "./mcp-reference-panel";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import {
  PpidSkillConversationPreview,
  type PpidSkillPreviewKey,
} from "./ppid-skill-conversation-preview";

type SkillSaveData = {
  lockVersion: number;
  skillId?: string;
  packageId?: string;
  revisionId?: string;
};

export function SkillStudio({
  initialState,
  onSave,
  onReload,
  onInspect,
  onValidate,
  onAiGenerate,
  onAiImproveDescription,
  basePath,
  revisionId,
  initialMcpConnections = [],
  onRefreshMcpReference,
  mcpReferenceError = null,
  evaluationContext,
  previewKey,
}: {
  initialState: SkillStudioState;
  onSave: (state: SkillStudioState) => Promise<ManagementActionResult<SkillSaveData>>;
  onReload: () => Promise<SkillStudioState>;
  onInspect: (formData: FormData) => Promise<ManagementActionResult<{
    importId: string;
    kind: "entrypoint" | "package";
    files: SkillWorkingFile[];
    rootChecksum: string;
    validation: SkillValidationResult;
  }>>;
  onValidate: (files: SkillWorkingFile[]) => Promise<ManagementActionResult<SkillValidationResult>>;
  onAiGenerate: (conversation: AiMessage[], files: SkillWorkingFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  onAiImproveDescription?: (conversation: AiMessage[], files: SkillWorkingFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  basePath: string;
  revisionId?: string;
  initialMcpConnections?: McpReferenceConnection[];
  onRefreshMcpReference?: () => void;
  mcpReferenceError?: string | null;
  evaluationContext?: { institutionSlug: string; agentId: string };
  previewKey?: PpidSkillPreviewKey | null;
}) {
  const [state, dispatch] = useReducer(skillStudioReducer, initialState);
  const [outcome, setOutcome] = useState<ManagementActionResult<SkillSaveData> | null>(null);
  const [conflict, setConflict] = useState<{ local: SkillStudioState; latest: SkillStudioState | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const summaryRef = useRef<HTMLDivElement>(null);
  const originalFilesRef = useRef(new Map<string, File>());
  useUnsavedChanges(state.dirty);

  const activeFile = state.files.find((f) => f.path === state.selectedPath);
  const hasSkillMd = state.files.some((f) => f.path === "SKILL.md");
  const validationStatus = state.validation?.status;
  const canSave = validationStatus !== "invalid" && hasSkillMd;

  useEffect(() => {
    if (outcome && outcome.status !== "success") {
      summaryRef.current?.focus();
    }
  }, [outcome]);

  const save = useCallback(() => startTransition(async () => {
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
  }), [state, onSave]);

  const handleReload = useCallback(() => startTransition(async () => {
    try {
      const latest = await onReload();
      setConflict((prev) => prev ? { ...prev, latest } : null);
    } catch {
      setOutcome({ status: "unavailable", message: "Gagal memuat versi terbaru." });
    }
  }), [onReload]);

  const handleUseServer = useCallback(() => {
    if (!conflict?.latest) return;
    dispatch({ type: "LOAD_STATE", state: conflict.latest });
    setConflict(null);
    setOutcome(null);
  }, [conflict]);

  const handleRebase = useCallback(() => {
    if (!conflict?.latest) return;
    const rebased = {
      ...state,
      lockVersion: conflict.latest.lockVersion,
    };
    dispatch({ type: "LOAD_STATE", state: rebased });
    setConflict(null);
    setOutcome(null);
  }, [state, conflict]);

  const handleApplyProposal = useCallback((proposal: SkillProposal) => {
    const nextFiles = applySkillProposal(state.files, proposal);
    dispatch({ type: "SET_FILES", files: nextFiles });
    dispatch({ type: "RESET_PROPOSAL" });
  }, [state.files]);

  const handleValidate = useCallback(() => startTransition(async () => {
    const result = await onValidate(state.files);
    if (result.status === "success") {
      dispatch({ type: "SET_VALIDATION", validation: result.data });
    } else {
      dispatch({ type: "SET_VALIDATION", validation: null });
    }
  }), [state.files, onValidate]);

  const renderAlerts = (
    <>
      {outcome && outcome.status !== "success" ? (
        <Alert ref={summaryRef} tabIndex={-1} role="alert" aria-label="Periksa input skill" variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>{outcome.status === "conflict" ? "Konflik penyimpanan" : "Skill belum tersimpan"}</AlertTitle>
          <AlertDescription>{outcome.message}</AlertDescription>
          {conflict && !conflict.latest ? (
            <Button type="button" variant="outline" onClick={handleReload}>
              Muat versi terbaru
            </Button>
          ) : null}
          {conflict?.latest ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={handleUseServer}>
                Gunakan versi server
              </Button>
              <Button type="button" onClick={handleRebase}>
                Terapkan ulang perubahan lokal
              </Button>
            </div>
          ) : null}
        </Alert>
      ) : null}

      {state.validation?.errors && state.validation.errors.length > 0 ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Validasi Skill</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {state.validation.errors.map((issue, i) => (
                <li key={i}>
                  {issue.path ? (
                    <button
                      type="button"
                      className="underline hover:no-underline"
                      onClick={() => dispatch({ type: "SET_SELECTED_PATH", path: issue.path! })}
                    >
                      {issue.message}
                    </button>
                  ) : (
                    issue.message
                  )}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.validation?.warnings && state.validation.warnings.length > 0 ? (
        <Alert variant="default">
          <AlertCircleIcon />
          <AlertTitle>Peringatan Skill</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {state.validation.warnings.map((issue, i) => (
                <li key={i}>
                  {issue.path ? (
                    <button
                      type="button"
                      className="underline hover:no-underline"
                      onClick={() => dispatch({ type: "SET_SELECTED_PATH", path: issue.path! })}
                    >
                      {issue.message}
                    </button>
                  ) : (
                    issue.message
                  )}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );

  const editorContent = (
    <>
      <div className="flex flex-col gap-4">
        <StudioHeader
          basePath={basePath}
          dirty={state.dirty}
          pending={pending}
          conflict={Boolean(conflict)}
          canSave={canSave}
          onSave={save}
        />

        <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
          <div className="flex flex-col gap-4">
            <FileTree
              files={state.files}
              activePath={state.selectedPath}
              onSelect={(path) => dispatch({ type: "SET_SELECTED_PATH", path })}
              onAdd={() => {
                const name = window.prompt("Nama file baru:");
                if (name) {
                  const files = [...state.files, {
                    id: crypto.randomUUID(),
                    path: name,
                    mimeType: "text/plain",
                    byteSize: 0,
                    checksum: "",
                    isText: true,
                    text: "",
                    stagedFileToken: null,
                    origin: { kind: "inline" } as const,
                  } as SkillWorkingFile];
                  dispatch({ type: "SET_FILES", files });
                  dispatch({ type: "SET_SELECTED_PATH", path: name });
                }
              }}
              onRename={(from, to) => {
                if (from === "SKILL.md") return;
                const files = state.files.map((f) =>
                  f.path === from ? { ...f, path: to } : f,
                );
                dispatch({ type: "SET_FILES", files });
                const path = state.selectedPath === from ? to : state.selectedPath;
                dispatch({ type: "SET_SELECTED_PATH", path });
              }}
              onDelete={(path) => {
                if (path === "SKILL.md" || !window.confirm(`Hapus ${path}?`)) return;
                const files = state.files.filter((f) => f.path !== path);
                dispatch({ type: "SET_FILES", files });
                if (state.selectedPath === path) {
                  dispatch({ type: "SET_SELECTED_PATH", path: files.length > 0 ? files[0].path : "SKILL.md" });
                }
              }}
            />
            <UploadSurface
              onInspect={onInspect}
              onApply={(importData) => {
                dispatch({ type: "SET_FILES", files: importData.files });
                dispatch({ type: "SET_SELECTED_PATH", path: importData.files.length > 0 ? importData.files[0].path : "SKILL.md" });
                originalFilesRef.current.forEach((_, key) => originalFilesRef.current.delete(key));
              }}
            />
            {initialState.skillId ? (
              <AiPanel
                files={state.files}
                onGenerate={onAiGenerate as (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>}
                onImproveDescription={(onAiImproveDescription ?? onAiGenerate) as (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>}
                onApplyProposal={(proposal) => handleApplyProposal(proposal)}
              />
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            {activeFile ? (
              <FileEditor
                file={activeFile}
                onTextChange={(text) => dispatch({ type: "UPDATE_FILE", path: activeFile.path, text })}
              />
            ) : (
              <p className="text-muted-foreground p-4 text-center">
                Pilih file dari daftar di samping.
              </p>
            )}
            {initialMcpConnections.length > 0 || mcpReferenceError || onRefreshMcpReference ? (
              <McpReferencePanel
                initialConnections={initialMcpConnections}
                onRefresh={onRefreshMcpReference ?? (() => {})}
                error={mcpReferenceError}
              />
            ) : null}
          </div>
        </div>
      </div>

      <div className="management-sticky-action sticky z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 pt-4 backdrop-blur">
        <div className="flex items-center gap-2">
          <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">
            {pending ? <><LoaderCircle aria-hidden="true" className="animate-spin" />Menyimpan</>
              : state.dirty ? <><Circle aria-hidden="true" />Belum disimpan</>
              : <><Check aria-hidden="true" />Tersimpan</>}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={handleValidate} disabled={pending}>
            Validasi
          </Button>
        </div>
        <Button disabled={pending || Boolean(conflict) || !canSave} type="button" onClick={save}>
          Simpan skill
        </Button>
      </div>
    </>
  );

  if (!revisionId) {
    return (
      <div className="flex flex-col gap-6">
        {renderAlerts}
        {editorContent}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {renderAlerts}
      <Tabs defaultValue="editor">
        <TabsList>
          <TabsTrigger value="editor">Editor</TabsTrigger>
          {previewKey ? <TabsTrigger value="preview">Demo percakapan</TabsTrigger> : null}
          <TabsTrigger value="evaluation">Evaluasi</TabsTrigger>
        </TabsList>
        <TabsContent value="editor">
          {editorContent}
        </TabsContent>
        {previewKey ? (
          <TabsContent value="preview">
            <PpidSkillConversationPreview skillName={previewKey} />
          </TabsContent>
        ) : null}
        <TabsContent value="evaluation">
          {evaluationContext ? (
            <EvaluationWorkspace
              slug={evaluationContext.institutionSlug}
              agentId={evaluationContext.agentId}
              skillId={initialState.skillId ?? revisionId}
              revisionId={revisionId}
            />
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
