"use client";

import { useEffect, useRef } from "react";
import { AlertCircleIcon, Check, Circle, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { SkillStudioAction } from "@/lib/skills/editor-state";
import type { SkillImportPreview, SkillStudioState, SkillWorkingFile } from "@/lib/skills/types";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { FileTree } from "./file-tree";
import { FileEditor } from "./file-editor";
import { UploadSurface } from "./upload-surface";
import { McpReferencePanel } from "./mcp-reference-panel";

export type SkillSaveData = {
  lockVersion: number;
  skillId?: string;
  packageId?: string;
  revisionId?: string;
};

export type SkillStudioConflict = {
  local: SkillStudioState;
  latest: SkillStudioState | null;
};

export type SkillStudioInspectAction = (
  formData: FormData,
) => Promise<ManagementActionResult<SkillImportPreview>>;

export type McpReferenceProps = {
  initialConnections: McpReferenceConnection[];
  onRefresh: () => void;
  error: string | null;
  pending?: boolean;
};

export type SkillEditorSurfaceProps = {
  state: SkillStudioState;
  dispatch: (action: SkillStudioAction) => void;
  onSave: () => void;
  onReload: () => void;
  onInspect: SkillStudioInspectAction;
  onValidate: () => void;
  pending: boolean;
  conflict: SkillStudioConflict | null;
  outcome: ManagementActionResult<SkillSaveData> | null;
  mcpReference: McpReferenceProps;
};

export function SkillEditorSurface({
  state,
  dispatch,
  onSave,
  onReload,
  onInspect,
  onValidate,
  pending,
  conflict,
  outcome,
  mcpReference,
}: SkillEditorSurfaceProps) {
  const summaryRef = useRef<HTMLDivElement>(null);
  const originalFilesRef = useRef(new Map<string, File>());

  useEffect(() => {
    if (outcome && outcome.status !== "success") {
      summaryRef.current?.focus();
    }
  }, [outcome]);

  const activeFile = state.files.find((f) => f.path === state.selectedPath);
  const hasSkillMd = state.files.some((f) => f.path === "SKILL.md");
  const validationStatus = state.validation?.status;
  const canSave = validationStatus !== "invalid" && hasSkillMd;

  const renderAlerts = () => {
    const latestState = conflict?.latest ?? null;
    return (
      <>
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
              <Button type="button" variant="outline" onClick={onReload}>
                Muat versi terbaru
              </Button>
            ) : null}
            {latestState ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    dispatch({ type: "LOAD_STATE", state: latestState });
                  }}
                >
                  Gunakan versi server
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    dispatch({
                      type: "LOAD_STATE",
                      state: {
                        ...state,
                        lockVersion: latestState.lockVersion,
                      },
                    });
                  }}
                >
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
                {state.validation.errors.map((issue, i) => {
                  const issuePath = issue.path;
                  return (
                    <li key={i}>
                      {issuePath ? (
                        <button
                          type="button"
                          className="underline hover:no-underline"
                          onClick={() => {
                            dispatch({ type: "SET_SELECTED_PATH", path: issuePath });
                          }}
                        >
                          {issue.message}
                        </button>
                      ) : (
                        issue.message
                      )}
                    </li>
                  );
                })}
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
                {state.validation.warnings.map((issue, i) => {
                  const issuePath = issue.path;
                  return (
                    <li key={i}>
                      {issuePath ? (
                        <button
                          type="button"
                          className="underline hover:no-underline"
                          onClick={() => {
                            dispatch({ type: "SET_SELECTED_PATH", path: issuePath });
                          }}
                        >
                          {issue.message}
                        </button>
                      ) : (
                        issue.message
                      )}
                    </li>
                  );
                })}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
      </>
    );
  };

  const renderFileTree = () => (
    <FileTree
      files={state.files}
      activePath={state.selectedPath}
      onSelect={(path) => {
        dispatch({ type: "SET_SELECTED_PATH", path });
      }}
      onAdd={() => {
        const name = window.prompt("Nama file baru:");
        if (name) {
          const files = [
            ...state.files,
            {
              id: crypto.randomUUID(),
              path: name,
              mimeType: "text/plain",
              byteSize: 0,
              checksum: "",
              isText: true,
              text: "",
              stagedFileToken: null,
              origin: { kind: "inline" } as const,
            } as SkillWorkingFile,
          ];
          dispatch({ type: "SET_FILES", files });
          dispatch({ type: "SET_SELECTED_PATH", path: name });
        }
      }}
      onRename={(from, to) => {
        if (from === "SKILL.md") return;
        const files = state.files.map((f) => (f.path === from ? { ...f, path: to } : f));
        dispatch({ type: "SET_FILES", files });
        const path = state.selectedPath === from ? to : state.selectedPath;
        dispatch({ type: "SET_SELECTED_PATH", path });
      }}
      onDelete={(path) => {
        if (path === "SKILL.md" || !window.confirm(`Hapus ${path}?`)) return;
        const files = state.files.filter((f) => f.path !== path);
        dispatch({ type: "SET_FILES", files });
        if (state.selectedPath === path) {
          dispatch({
            type: "SET_SELECTED_PATH",
            path: files.length > 0 ? files[0].path : "SKILL.md",
          });
        }
      }}
    />
  );

  return (
    <>
      {renderAlerts()}

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          {renderFileTree()}
          <UploadSurface
            onInspect={onInspect}
            onApply={(importData) => {
              const imported = importData.files;
              const importedPaths = new Set(imported.map((f) => f.path.toLowerCase()));
              const files =
                importData.kind === "package"
                  ? imported
                  : [
                      ...state.files.filter((f) => !importedPaths.has(f.path.toLowerCase())),
                      ...imported,
                    ];
              dispatch({ type: "SET_FILES", files });
              dispatch({
                type: "SET_SELECTED_PATH",
                path: files.some((f) => f.path === "SKILL.md")
                  ? "SKILL.md"
                  : (files[0]?.path ?? "SKILL.md"),
              });
              originalFilesRef.current.forEach((_, key) => originalFilesRef.current.delete(key));
            }}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {activeFile ? (
            <FileEditor
              file={activeFile}
              onTextChange={(text) => {
                dispatch({ type: "UPDATE_FILE", path: activeFile.path, text });
              }}
            />
          ) : (
            <p className="text-muted-foreground p-4 text-center">
              Pilih file dari daftar di samping.
            </p>
          )}
          <McpReferencePanel
            initialConnections={mcpReference.initialConnections}
            onRefresh={mcpReference.onRefresh}
            error={mcpReference.error}
            pending={mcpReference.pending ?? false}
          />
        </div>
      </div>

      <div className="management-sticky-action sticky z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 pt-4 backdrop-blur">
        <div className="flex items-center gap-2">
          <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">
            {pending ? (
              <>
                <LoaderCircle aria-hidden="true" className="animate-spin" />
                Menyimpan
              </>
            ) : state.dirty ? (
              <>
                <Circle aria-hidden="true" />
                Belum disimpan
              </>
            ) : (
              <>
                <Check aria-hidden="true" />
                Tersimpan
              </>
            )}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onValidate} disabled={pending}>
            Validasi
          </Button>
        </div>
        <Button disabled={pending || Boolean(conflict) || !canSave} type="button" onClick={onSave}>
          Simpan skill
        </Button>
      </div>
    </>
  );
}
