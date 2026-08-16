"use client";

import { ArrowLeftIcon, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CreatorIntent, CreatorStatus } from "@/lib/skill-creator/contracts";
import type { SkillPublicationStatus } from "@/lib/skills/types";

const STATUS_LABELS: Record<CreatorStatus, string> = {
  idle: "Siap",
  running: "Berjalan",
  waiting_admin: "Menunggu jawaban Anda",
  ready: "Siap ditinjau",
  stopped: "Dihentikan",
  error: "Error",
};

export function CreatorHeader({
  basePath,
  targetSkillId,
  sessionState,
  workspaceVersion,
  canRecoverSession,
  publicationStatus,
  workflowRevisionId,
  intent,
  status,
  running,
  canSave,
  savePending,
  canPublish,
  publishPending,
  conflict,
  aiDisabled,
  onStop,
  onSave,
  onPublish,
}: {
  basePath: string;
  targetSkillId: string | null;
  sessionState: "starting" | "active" | "gone" | "stopping";
  workspaceVersion: number;
  canRecoverSession: boolean;
  publicationStatus: SkillPublicationStatus;
  workflowRevisionId: string;
  intent: CreatorIntent;
  status: CreatorStatus;
  running: boolean;
  canSave: boolean;
  savePending: boolean;
  canPublish: boolean;
  publishPending: boolean;
  conflict: boolean;
  aiDisabled: boolean;
  onStop: () => void;
  onSave: () => void;
  onPublish: () => void;
}) {
  const shortenedRevision =
    workflowRevisionId.length > 8
      ? `${workflowRevisionId.slice(0, 8)}\u2026`
      : workflowRevisionId;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <div className="flex min-w-0 items-center gap-3">
        <Button variant="ghost" size="icon" render={<Link href={basePath} aria-label="Kembali" />}>
          <ArrowLeftIcon />
        </Button>
        <h1 className="text-lg font-semibold">Skill Creator</h1>
        <Badge variant={publicationStatus === "published" ? "default" : "outline"}>
          {publicationStatus === "published" ? "Dipublikasikan" : "Belum dipublikasikan"}
        </Badge>
        <Badge variant="outline">
          {intent === "create" ? "Membuat Skill baru" : "Mengedit Skill existing"}
        </Badge>
        <span
          className="font-mono text-xs text-muted-foreground"
          title={`Revisi workflow: ${workflowRevisionId}`}
          aria-label={`Revisi workflow: ${workflowRevisionId}`}
        >
          {shortenedRevision}
        </span>
        <span className="font-mono text-xs text-muted-foreground" aria-label={`Versi workspace ${workspaceVersion}`}>
          workspace v{workspaceVersion} · {sessionState}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <p role="status" aria-live="polite" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {running && !aiDisabled ? (
            <LoaderCircle
              aria-hidden="true"
              className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
            />
          ) : null}
          {STATUS_LABELS[status]}
        </p>

        {running && !aiDisabled ? (
          <Button type="button" variant="outline" size="sm" onClick={onStop}>
            Hentikan AI
          </Button>
        ) : null}
        {canRecoverSession ? <Badge variant="destructive">Sesi perlu dipulihkan</Badge> : null}

        <Button
          type="button"
          size="sm"
          onClick={onSave}
          disabled={savePending || publishPending || conflict || !canSave}
        >
          Simpan
        </Button>

        {canPublish && targetSkillId !== null ? (
          <Button
            type="button"
            size="sm"
            onClick={onPublish}
            disabled={savePending || publishPending || conflict}
          >
            Publikasikan
          </Button>
        ) : null}
      </div>
    </div>
  );
}
