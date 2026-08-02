"use client";

import { useRef, useState } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { FileTree } from "@/components/skill-studio/file-tree";
import { FileEditor } from "@/components/skill-studio/file-editor";
import { SkillChangeDiff } from "@/components/skill-studio/skill-change-diff";
import { McpReferencePanel } from "@/components/skill-studio/mcp-reference-panel";
import type { McpReferenceProps } from "@/components/skill-studio/skill-editor-surface";
import type {
  CreatorCriterion,
  CreatorEvaluationResult,
  CreatorEventEnvelope,
  CreatorFileOperation,
  CreatorTestCase,
} from "@/lib/skill-creator/contracts";
import type { SkillProposalOperation, SkillValidationIssue } from "@/lib/skills/types";
import type { SkillCreatorAction, SkillCreatorState } from "./reducer";

export function ArtifactDrawer({
  open,
  onClose,
  onClosed,
  artifact,
  creator,
  dispatch,
  onValidate,
  validatePending,
  onOpenFile,
  mcpReference,
}: {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  artifact: NonNullable<SkillCreatorState["selectedArtifact"]>;
  creator: SkillCreatorState;
  dispatch: (action: SkillCreatorAction) => void;
  onValidate: () => void;
  validatePending: boolean;
  onOpenFile: (path: string) => void;
  mcpReference: McpReferenceProps;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const lastFileEvent = useLastFileEvent(creator.events);
  const title =
    artifact.kind === "files"
      ? "File kerja"
      : artifact.kind === "validation"
        ? "Hasil validasi"
        : artifact.kind === "test_cases"
          ? "Kasus uji"
          : "Hasil evaluasi";

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      onOpenChangeComplete={(next) => { if (!next) onClosed?.(); }}
    >
      <SheetContent
        side="right"
        className="!inset-0 !h-dvh !w-screen !max-w-none sm:!inset-y-0 sm:!left-auto sm:!right-0 sm:!h-full sm:!w-3/4 sm:!max-w-sm"
        initialFocus={titleRef}
      >
        <SheetHeader>
          <SheetTitle ref={titleRef} tabIndex={-1}>{title}</SheetTitle>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-6">
          {artifact.kind === "files" ? (
            <FilesArtifact
              creator={creator}
              dispatch={dispatch}
              fileEvent={lastFileEvent}
              onValidate={onValidate}
              validatePending={validatePending}
              onOpenFile={onOpenFile}
              mcpReference={mcpReference}
            />
          ) : null}
          {artifact.kind === "validation" ? (
            <ValidationArtifact
              issues={creator.studio.validation?.errors ?? []}
              onOpenFile={onOpenFile}
            />
          ) : null}
          {artifact.kind === "test_cases" ? (
            <TestCasesArtifact
              testCases={creator.testCases}
              dispatch={dispatch}
            />
          ) : null}
          {artifact.kind === "evaluation" ? (
            <EvaluationArtifact
              result={
                creator.evaluationResults.find(
                  (entry) => entry.id === artifact.resultId,
                ) ?? null
              }
            />
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function useLastFileEvent(
  events: CreatorEventEnvelope[],
): (CreatorEventEnvelope & { type: "working_files_changed" }) | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]!.type === "working_files_changed") {
      return events[index] as CreatorEventEnvelope & { type: "working_files_changed" };
    }
  }
  return null;
}

function FilesArtifact({
  creator,
  dispatch,
  fileEvent,
  onValidate,
  validatePending,
  onOpenFile,
  mcpReference,
}: {
  creator: SkillCreatorState;
  dispatch: (action: SkillCreatorAction) => void;
  fileEvent: (CreatorEventEnvelope & { type: "working_files_changed" }) | null;
  onValidate: () => void;
  validatePending: boolean;
  onOpenFile: (path: string) => void;
  mcpReference: McpReferenceProps;
}) {
  const studio = creator.studio;
  const activeFile = studio.files.find((file) => file.path === studio.selectedPath);

  return (
    <div className="flex flex-col gap-4">
      {fileEvent ? (
        <section aria-label="Perubahan file">
          <h3 className="mb-2 text-sm font-medium">Perubahan dari AI</h3>
          <div className="flex flex-col gap-2">
            {toProposalOperations(fileEvent.operations).map((operation) => (
              <SkillChangeDiff
                key={operation.id}
                operation={operation}
                accepted
                rejected={false}
                onAccept={() => {}}
                onReject={() => {}}
              />
            ))}
          </div>
        </section>
      ) : null}

      <FileTree
        files={studio.files}
        activePath={studio.selectedPath}
        onSelect={(path) => dispatch({ type: "STUDIO_ACTION", action: { type: "SET_SELECTED_PATH", path } })}
        onAdd={() => {
          const name = window.prompt("Nama file baru:");
          if (name) {
            dispatch({
              type: "STUDIO_ACTION",
              action: {
                type: "SET_FILES",
                files: [...studio.files, {
                  id: crypto.randomUUID(),
                  path: name,
                  mimeType: "text/plain",
                  byteSize: 0,
                  checksum: "",
                  isText: true,
                  text: "",
                  stagedFileToken: null,
                  origin: { kind: "inline" },
                }],
              },
            });
            dispatch({
              type: "STUDIO_ACTION",
              action: { type: "SET_SELECTED_PATH", path: name },
            });
          }
        }}
        onRename={(from, to) => {
          if (from === "SKILL.md") return;
          dispatch({
            type: "STUDIO_ACTION",
            action: {
              type: "SET_FILES",
              files: studio.files.map((file) =>
                file.path === from ? { ...file, path: to } : file,
              ),
            },
          });
          dispatch({
            type: "STUDIO_ACTION",
            action: { type: "SET_SELECTED_PATH", path: studio.selectedPath === from ? to : studio.selectedPath },
          });
        }}
        onDelete={(path) => {
          if (path === "SKILL.md" || !window.confirm(`Hapus ${path}?`)) return;
          const files = studio.files.filter((file) => file.path !== path);
          dispatch({ type: "STUDIO_ACTION", action: { type: "SET_FILES", files } });
          if (studio.selectedPath === path) {
            dispatch({
              type: "STUDIO_ACTION",
              action: { type: "SET_SELECTED_PATH", path: files.length > 0 ? files[0].path : "SKILL.md" },
            });
          }
        }}
      />

      {activeFile ? (
        <FileEditor
          file={activeFile}
          onTextChange={(text) =>
            dispatch({
              type: "STUDIO_ACTION",
              action: { type: "UPDATE_FILE", path: activeFile.path, text },
            })
          }
        />
      ) : (
        <p className="text-muted-foreground p-4 text-center">Pilih file dari daftar di atas.</p>
      )}

      {studio.validation?.errors && studio.validation.errors.length > 0 ? (
        <section aria-label="Masalah validasi">
          <h3 className="mb-2 text-sm font-medium">Masalah validasi</h3>
          <ul className="flex flex-col gap-1">
            {studio.validation.errors.map((issue, index) => (
              <li key={index}>
                <button
                  type="button"
                  className="w-full rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => onOpenFile(issue.path ?? studio.selectedPath)}
                >
                  {issue.path ? <span className="font-mono text-xs text-muted-foreground">{issue.path}: </span> : null}
                  {issue.message}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Button type="button" variant="outline" onClick={onValidate} disabled={validatePending}>
        Validasi
      </Button>

      {mcpReference.initialConnections.length > 0 || mcpReference.error ? (
        <McpReferencePanel
          initialConnections={mcpReference.initialConnections}
          onRefresh={mcpReference.onRefresh}
          error={mcpReference.error}
        />
      ) : null}
    </div>
  );
}

function toProposalOperations(operations: CreatorFileOperation[]): SkillProposalOperation[] {
  return operations.map((operation) => {
    switch (operation.kind) {
      case "create":
        return { id: operation.id, kind: "create", path: operation.path, before: null, after: operation.text };
      case "update":
        return { id: operation.id, kind: "update", path: operation.path, before: null, after: operation.text };
      case "rename":
        return {
          id: operation.id,
          kind: "update",
          path: `${operation.from} \u2192 ${operation.to}`,
          before: null,
          after: null,
        };
      case "delete":
        return { id: operation.id, kind: "delete", path: operation.path, before: null, after: null };
    }
  });
}

function groupIssuesByPath(issues: SkillValidationIssue[]): Map<string, SkillValidationIssue[]> {
  const grouped = new Map<string, SkillValidationIssue[]>();
  for (const issue of issues) {
    const key = issue.path ?? "Tanpa path";
    const list = grouped.get(key) ?? [];
    list.push(issue);
    grouped.set(key, list);
  }
  return grouped;
}

function ValidationArtifact({
  issues,
  onOpenFile,
}: {
  issues: SkillValidationIssue[];
  onOpenFile: (path: string) => void;
}) {
  const grouped = groupIssuesByPath(issues);
  if (issues.length === 0) {
    return (
      <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
        Tidak ada error validasi.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {[...grouped.entries()].map(([path, groupIssues]) => (
        <section key={path} className="rounded-lg border border-border p-3">
          <h3 className="font-mono text-xs font-medium text-muted-foreground">{path}</h3>
          <ul className="mt-2 flex flex-col gap-1">
            {groupIssues.map((issue, index) => (
              <li key={index}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto w-full justify-start whitespace-normal text-left"
                  onClick={() => onOpenFile(issue.path ?? "SKILL.md")}
                >
                  {issue.message}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function TestCasesArtifact({
  testCases,
  dispatch,
}: {
  testCases: CreatorTestCase[];
  dispatch: (action: SkillCreatorAction) => void;
}) {
  const [draft, setDraft] = useState<CreatorTestCase[]>(testCases);

  const updateCase = (id: string, patch: Partial<CreatorTestCase>) => {
    setDraft((prev) => prev.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
  };

  if (draft.length === 0) {
    return (
      <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
        Belum ada kasus uji.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {draft.map((entry) => (
        <section key={entry.id} className="rounded-lg border border-border p-3">
          <div className="mb-2 flex items-start justify-between gap-2">
            <label className="flex flex-1 flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">Nama</span>
              <input
                aria-label="Nama kasus uji"
                className="rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                value={entry.name}
                onChange={(event) => updateCase(entry.id, { name: event.target.value })}
              />
            </label>
            <div className="flex shrink-0 gap-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Ganti kasus uji ${entry.name}`}
                onClick={() =>
                  updateCase(entry.id, {
                    name: "Kasus uji baru",
                    prompt: "",
                    criteria: [{ kind: "contains", value: "" }],
                  })
                }
              >
                Ganti
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Hapus kasus uji ${entry.name}`}
                onClick={() => setDraft((prev) => prev.filter((item) => item.id !== entry.id))}
              >
                <Trash2Icon className="h-3.5 w-3.5" />
                Hapus
              </Button>
            </div>
          </div>

          <label className="mb-2 flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Prompt</span>
            <textarea
              aria-label={`Prompt ${entry.name}`}
              className="min-h-20 rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={entry.prompt}
              onChange={(event) => updateCase(entry.id, { prompt: event.target.value })}
            />
          </label>

          <fieldset>
            <legend className="mb-1 text-xs font-medium text-muted-foreground">Kriteria</legend>
            <div className="flex flex-col gap-2">
              {entry.criteria.map((criterion, index) => (
                <CriterionEditor
                  key={index}
                  criterion={criterion}
                  onChange={(next) => {
                    const criteria = entry.criteria.map((item, itemIndex) =>
                      itemIndex === index ? next : item,
                    );
                    updateCase(entry.id, { criteria });
                  }}
                  onRemove={() => {
                    const criteria = entry.criteria.filter((_, itemIndex) => itemIndex !== index);
                    updateCase(entry.id, { criteria });
                  }}
                />
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() =>
                updateCase(entry.id, {
                  criteria: [...entry.criteria, { kind: "contains", value: "" }],
                })
              }
            >
              <PlusIcon />
              Tambahkan kriteria
            </Button>
          </fieldset>
        </section>
      ))}

      <Button type="button" onClick={() => dispatch({ type: "SET_TEST_CASES", testCases: draft })}>
        Simpan kasus uji
      </Button>
    </div>
  );
}

function CriterionEditor({
  criterion,
  onChange,
  onRemove,
}: {
  criterion: CreatorCriterion;
  onChange: (criterion: CreatorCriterion) => void;
  onRemove: () => void;
}) {
  const kind = criterion.kind;
  const valueField = (() => {
    switch (kind) {
      case "contains":
        return { label: "Nilai", value: criterion.value };
      case "not_contains":
        return { label: "Nilai", value: criterion.value };
      case "regex":
        return { label: "Pola", value: criterion.pattern };
      case "tool_called":
        return { label: "Tool", value: criterion.toolName };
      case "tool_not_called":
        return { label: "Tool", value: criterion.toolName };
      case "rubric":
        return { label: "Deskripsi", value: criterion.description };
    }
  })();

  return (
    <div className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
      <Badge variant="outline">{kind}</Badge>
      <input
        aria-label={valueField.label}
        className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={valueField.value}
        onChange={(event) => {
          const value = event.target.value;
          switch (kind) {
            case "contains":
              return onChange({ kind: "contains", value });
            case "not_contains":
              return onChange({ kind: "not_contains", value });
            case "regex":
              return onChange({ kind: "regex", pattern: value, flags: criterion.flags });
            case "tool_called":
              return onChange({ kind: "tool_called", toolName: value });
            case "tool_not_called":
              return onChange({ kind: "tool_not_called", toolName: value });
            case "rubric":
              return onChange({ kind: "rubric", description: value });
          }
        }}
      />
      <Button type="button" size="sm" variant="ghost" aria-label="Hapus kriteria" onClick={onRemove}>
        <Trash2Icon className="h-3 w-3" />
      </Button>
    </div>
  );
}

function EvaluationArtifact({
  result,
}: {
  result: CreatorEvaluationResult | null;
}) {
  if (!result) {
    return (
      <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
        Hasil evaluasi tidak ditemukan.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-2">
        <EvaluationSide label="Kandidat" side={result.candidate} />
        <EvaluationSide label="Baseline" side={result.baseline} />
      </div>

      <section aria-label="Perbandingan" className="rounded-lg border border-border p-3">
        <h3 className="text-sm font-medium">Perbandingan</h3>
        <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Kandidat</dt>
            <dd>{result.comparison.candidatePassed ? "Lulus" : "Gagal"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Baseline</dt>
            <dd>{result.comparison.baselinePassed ? "Lulus" : "Gagal"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Peningkatan</dt>
            <dd>{result.comparison.improved ? "Ya" : "Tidak"}</dd>
          </div>
        </dl>
        <p className="mt-2 text-sm text-muted-foreground">{result.comparison.summary}</p>
      </section>
    </div>
  );
}

const TRUNCATE_LIMIT = 2_000;

function TruncatedText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const truncated = text.length > TRUNCATE_LIMIT;
  const visible = truncated && !expanded ? `${text.slice(0, TRUNCATE_LIMIT)}\u2026` : text;
  return (
    <>
      <p className={className}>{visible}</p>
      {truncated ? (
        <button
          type="button"
          aria-expanded={expanded}
          className="mt-1 text-xs underline hover:no-underline"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Tutup" : "Lihat selengkapnya"}
        </button>
      ) : null}
    </>
  );
}

function EvaluationSide({
  label,
  side,
}: {
  label: string;
  side: CreatorEvaluationResult["candidate"];
}) {
  return (
    <section aria-label={`Sisi ${label}`} className="rounded-lg border border-border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{label}</h3>
        <Badge variant={side.passed ? "default" : "destructive"}>
          {side.passed ? "Lulus" : "Gagal"}
        </Badge>
      </div>
      {side.errorCode ? (
        <p className="font-mono text-xs text-destructive">{side.errorCode}</p>
      ) : null}
      <TruncatedText text={side.response} className="whitespace-pre-wrap text-sm" />
      {side.toolCalls.length > 0 ? (
        <div className="mt-2">
          <p className="mb-1 text-xs font-medium text-muted-foreground">Tool dipanggil</p>
          <ul className="flex flex-wrap gap-1">
            {side.toolCalls.map((tool, index) => (
              <li key={index}>
                <Badge variant="outline">{tool}</Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {side.criteria.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1.5">
          {side.criteria.map((entry, index) => (
            <li key={index} className="rounded-md border border-border px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">{criterionLabel(entry.criterion)}</span>
                <Badge variant={entry.passed ? "default" : "destructive"}>
                  {entry.passed ? "Lulus" : "Gagal"}
                </Badge>
              </div>
              {entry.evidence ? (
                <TruncatedText
                  text={entry.evidence}
                  className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground"
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function criterionLabel(criterion: CreatorCriterion): string {
  switch (criterion.kind) {
    case "contains":
      return `Memuat: ${criterion.value}`;
    case "not_contains":
      return `Tidak memuat: ${criterion.value}`;
    case "regex":
      return `Pola: ${criterion.pattern}`;
    case "tool_called":
      return `Memanggil tool: ${criterion.toolName}`;
    case "tool_not_called":
      return `Tidak memanggil tool: ${criterion.toolName}`;
    case "rubric":
      return "Rubrik";
  }
}
