"use client";

import { useCallback, useEffect, useReducer, useRef, useState, useTransition } from "react";
import { AlertCircleIcon, Check, Circle, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { parseSkillMarkdown, serializeSkillMarkdown } from "@/lib/skills/skill-md";
import { applySkillProposal } from "@/lib/skills/proposal";
import type { SkillEditorState, SkillPackageFile, SkillValidationResult } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { StudioHeader } from "./studio-header";
import { FileTree } from "./file-tree";
import { FileEditor } from "./file-editor";
import { MetadataCard } from "./metadata-card";
import { UploadSurface } from "./upload-surface";
import { AiPanel, type AiMessage, type SkillGeneratorResponseData } from "./ai-panel";
import type { SkillProposal } from "@/lib/skills/proposal";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EvaluationWorkspace } from "./evaluation/evaluation-workspace";

type SkillSaveData = {
  lockVersion: number;
  skillId?: string;
  packageId?: string;
  revisionId?: string;
};

type EditorAction =
  | { type: "select"; path: string }
  | { type: "edit-text"; path: string; text: string }
  | { type: "set-name"; name: string }
  | { type: "set-description"; description: string }
  | { type: "add-text-file"; path: string }
  | { type: "rename"; from: string; to: string }
  | { type: "delete"; path: string }
  | { type: "replace"; state: SkillEditorState }
  | { type: "import-files"; files: SkillPackageFile[] };

function editorReducer(state: SkillEditorState, action: EditorAction): SkillEditorState {
  switch (action.type) {
    case "select":
      return { ...state, activePath: action.path };

    case "edit-text": {
      const files = state.files.map((f) =>
        f.path === action.path ? { ...f, text: action.text } : f,
      );
      return { ...state, files, dirty: true };
    }

    case "set-name":
    case "set-description": {
      const skillFile = state.files.find((f) => f.path === "SKILL.md");
      if (!skillFile || !skillFile.text) return state;
      try {
        const doc = parseSkillMarkdown(skillFile.text);
        const frontmatter = {
          ...doc.frontmatter,
          ...(action.type === "set-name" ? { name: action.name } : { description: action.description }),
        };
        const text = serializeSkillMarkdown({ ...doc, frontmatter });
        const files = state.files.map((f) =>
          f.path === "SKILL.md" ? { ...f, text } : f,
        );
        return { ...state, files, dirty: true };
      } catch {
        return state;
      }
    }

    case "add-text-file": {
      if (state.files.some((f) => f.path === action.path)) return state;
      const id = crypto.randomUUID();
      const newFile: SkillPackageFile = {
        id,
        path: action.path,
        mimeType: "text/plain",
        byteSize: 0,
        checksum: "",
        isText: true,
        text: "",
        stagedFileToken: null,
      };
      return {
        ...state,
        files: [...state.files, newFile],
        activePath: action.path,
        dirty: true,
      };
    }

    case "rename": {
      if (action.from === "SKILL.md") return state;
      if (state.files.some((f) => f.path === action.to)) return state;
      const files = state.files.map((f) =>
        f.path === action.from ? { ...f, path: action.to } : f,
      );
      const activePath = state.activePath === action.from ? action.to : state.activePath;
      return { ...state, files, activePath, dirty: true };
    }

    case "delete": {
      if (action.path === "SKILL.md") return state;
      const files = state.files.filter((f) => f.path !== action.path);
      const activePath = state.activePath === action.path
        ? files.length > 0 ? files[0].path : "SKILL.md"
        : state.activePath;
      return { ...state, files, activePath, dirty: true };
    }

    case "replace":
      return { ...action.state, dirty: false };

    case "import-files": {
      const files = action.files;
      const validation = { status: "valid" as const, errors: [] as Array<{ code: string; message: string; path: string | null }>, warnings: [] as Array<{ code: string; message: string; path: string | null }> };
      return {
        ...state,
        files,
        activePath: files.length > 0 ? files[0].path : "SKILL.md",
        validation,
        dirty: true,
        stagedUploadId: null,
      };
    }

    default:
      return state;
  }
}

export function SkillStudio({
  initialState,
  onSave,
  onReload,
  onInspect,
  onAiGenerate,
  onAiImproveDescription,
  basePath,
  revisionId,
}: {
  initialState: SkillEditorState;
  onSave: (state: SkillEditorState) => Promise<ManagementActionResult<SkillSaveData>>;
  onReload: () => Promise<SkillEditorState>;
  onInspect: (formData: FormData) => Promise<ManagementActionResult<{
    files: Array<{
      id: string; path: string; mimeType: string; byteSize: number;
      checksum: string; isText: boolean; text: string | null;
    }>;
    rootChecksum: string;
    validation: SkillValidationResult;
  }>>;
  onAiGenerate?: (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  onAiImproveDescription?: (conversation: AiMessage[], files: SkillPackageFile[]) => Promise<ManagementActionResult<SkillGeneratorResponseData>>;
  basePath: string;
  revisionId?: string;
}) {
  const [state, dispatch] = useReducer(editorReducer, initialState);
  const [outcome, setOutcome] = useState<ManagementActionResult<SkillSaveData> | null>(null);
  const [conflict, setConflict] = useState<{ local: SkillEditorState; latest: SkillEditorState | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const summaryRef = useRef<HTMLDivElement>(null);
  useUnsavedChanges(state.dirty);

  const activeFile = state.files.find((f) => f.path === state.activePath);

  const canSave = state.validation.status !== "invalid" && state.files.some((f) => f.path === "SKILL.md");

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
        type: "replace",
        state: {
          ...state,
          skillId: result.data.skillId ?? state.skillId,
          packageId: result.data.packageId ?? state.packageId,
          packageRevisionId: result.data.revisionId ?? state.packageRevisionId,
          expectedLockVersion: result.data.lockVersion,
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
    dispatch({ type: "replace", state: conflict.latest });
    setConflict(null);
    setOutcome(null);
  }, [conflict]);

  const handleRebase = useCallback(() => {
    if (!conflict?.latest) return;
    const rebased = { ...state, expectedLockVersion: conflict.latest.expectedLockVersion };
    dispatch({ type: "replace", state: rebased });
    setConflict(null);
    setOutcome(null);
  }, [state, conflict]);

  const handleApplyProposal = useCallback((proposal: SkillProposal, selected: Set<string>) => {
    const nextFiles = applySkillProposal(state.files, proposal, selected);
    dispatch({ type: "import-files", files: nextFiles });
  }, [state.files]);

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

      {state.validation.errors.length > 0 ? (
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
                      onClick={() => dispatch({ type: "select", path: issue.path! })}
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

      {state.validation.warnings.length > 0 ? (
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
                      onClick={() => dispatch({ type: "select", path: issue.path! })}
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
      <StudioHeader
        mode={state.mode}
        basePath={basePath}
        dirty={state.dirty}
        pending={pending}
        conflict={Boolean(conflict)}
        canSave={canSave}
        onSave={save}
      />

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <MetadataCard
            skillFile={state.files.find((f) => f.path === "SKILL.md") ?? null}
            onNameChange={(name) => dispatch({ type: "set-name", name })}
            onDescriptionChange={(description) => dispatch({ type: "set-description", description })}
          />
          <FileTree
            files={state.files}
            activePath={state.activePath}
            onSelect={(path) => dispatch({ type: "select", path })}
            onAdd={() => {
              const name = window.prompt("Nama file baru:");
              if (name) dispatch({ type: "add-text-file", path: name });
            }}
            onRename={(from, to) => dispatch({ type: "rename", from, to })}
            onDelete={(path) => {
              if (window.confirm(`Hapus ${path}?`)) dispatch({ type: "delete", path });
            }}
          />
          <UploadSurface
            onInspect={onInspect}
            onApply={(files) => dispatch({ type: "import-files", files })}
          />
          {onAiGenerate ? (
            <AiPanel
              files={state.files}
              onGenerate={onAiGenerate}
              onImproveDescription={onAiImproveDescription ?? onAiGenerate}
              onApplyProposal={handleApplyProposal}
            />
          ) : null}
        </div>

        <div className="min-w-0">
          {activeFile ? (
            <FileEditor
              file={activeFile}
              onTextChange={(text) => dispatch({ type: "edit-text", path: activeFile.path, text })}
            />
          ) : (
            <p className="text-muted-foreground p-4 text-center">
              Pilih file dari daftar di samping.
            </p>
          )}
        </div>
      </div>

      <div className="management-sticky-action sticky z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 pt-4 backdrop-blur">
        <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">
          {pending ? <><LoaderCircle aria-hidden="true" className="animate-spin" />Menyimpan</>
            : state.dirty ? <><Circle aria-hidden="true" />Belum disimpan</>
            : <><Check aria-hidden="true" />Tersimpan</>}
        </p>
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
          <TabsTrigger value="evaluation">Evaluasi</TabsTrigger>
        </TabsList>
        <TabsContent value="editor">
          {editorContent}
        </TabsContent>
        <TabsContent value="evaluation">
          <EvaluationWorkspace
            slug={basePath.split("/")[2]}
            agentId={initialState.agentId}
            skillId={initialState.skillId ?? revisionId}
            revisionId={revisionId}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
