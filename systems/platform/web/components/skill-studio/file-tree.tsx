"use client";

import { FileIcon, FileTextIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SkillPackageFile } from "@/lib/skills/types";

export function FileTree({
  files,
  activePath,
  onSelect,
  onAdd,
  onRename,
  onDelete,
  readOnly = false,
}: {
  files: SkillPackageFile[];
  activePath: string;
  onSelect: (path: string) => void;
  onAdd?: () => void;
  onRename?: (from: string, to: string) => void;
  onDelete?: (path: string) => void;
  readOnly?: boolean;
}) {
  return (
    <div className="mt-7 rounded-lg border border-border">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-sm font-medium">File{readOnly ? " (baca saja)" : ""}</span>
        {!readOnly ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => onAdd?.()}
            aria-label="Tambah file"
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      <ul role="tree" className="divide-y divide-border">
        {files.map((file) => (
          <li key={file.id} role="treeitem" aria-selected={file.path === activePath}>
            <div
              className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-accent ${
                file.path === activePath ? "bg-accent font-medium" : ""
              }`}
              onClick={() => {
                onSelect(file.path);
              }}
            >
              {file.isText ? (
                <FileTextIcon className="h-4 w-4 shrink-0" />
              ) : (
                <FileIcon className="h-4 w-4 shrink-0" />
              )}
              <span className="flex-1 truncate">{file.path}</span>
              {!readOnly && file.path !== "SKILL.md" ? (
                <div className="flex shrink-0 gap-0.5">
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground p-0.5"
                    aria-label={`Ubah nama ${file.path}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const name = window.prompt("Nama baru:", file.path);
                      if (name && name !== file.path) onRename?.(file.path, name);
                    }}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-destructive p-0.5"
                    aria-label={`Hapus ${file.path}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete?.(file.path);
                    }}
                  >
                    <Trash2Icon className="h-3 w-3" />
                  </button>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
