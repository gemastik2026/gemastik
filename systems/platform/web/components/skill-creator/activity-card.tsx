"use client";

import { LightbulbIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  CreatorEventEnvelope,
  CreatorToolName,
} from "@/lib/skill-creator/contracts";
import type { SkillCreatorState } from "./reducer";

export type ArtifactSelection = SkillCreatorState["selectedArtifact"];

const CAPABILITY_LABELS: Record<CreatorToolName, string> = {
  ask_admin: "Menanyakan admin",
  exec_shell: "Menjalankan pemeriksaan workspace",
  search_knowledge: "Membaca Knowledge",
  call_read_only_mcp: "Memanggil MCP baca-saja",
  define_test_cases: "Menyusun kasus uji",
  run_validation: "Validasi paket",
  run_behavioral_evaluation: "Evaluasi perilaku",
  report_ready: "Melaporkan kesiapan",
};

const ERROR_LABELS: Record<string, string> = {
  CREATOR_SHELL_TIMEOUT: "Pemeriksaan workspace terlalu lama; asisten akan mencoba cara lain.",
  CREATOR_SHELL_RESOURCE_LIMIT: "Pemeriksaan workspace membutuhkan resource lebih besar; asisten akan mencoba cara lain.",
  CREATOR_SHELL_OUTPUT_LIMIT: "Hasil pemeriksaan workspace terlalu besar; asisten akan mencoba cara yang lebih ringkas.",
  CREATOR_SHELL_COMMAND_FAILED: "Pemeriksaan workspace gagal; asisten akan memperbaikinya.",
  CREATOR_WORKSPACE_POLICY_DENIED: "Perubahan berada di luar batas workspace; asisten akan menyesuaikannya.",
  CREATOR_WORKSPACE_CONFLICT: "Workspace berubah; asisten akan memuat checkpoint terbaru.",
  CREATOR_WORKSPACE_VERSION_GAP: "Checkpoint workspace perlu disegarkan sebelum melanjutkan.",
  CREATOR_SNAPSHOT_INVALID: "Checkpoint workspace belum dapat diverifikasi; asisten akan mencoba lagi.",
  CREATOR_MAX_TURNS: "Asisten melanjutkan pemeriksaan pada langkah berikutnya.",
  CREATOR_PROVIDER_REFUSAL: "Asisten belum mendapat respons model dan akan menunggu arahan berikutnya.",
  CREATOR_PROVIDER_FAILURE: "Respons model belum selesai; asisten dapat dicoba lagi.",
  CREATOR_SESSION_GONE: "Sesi workspace sudah berakhir; mulai ulang dari draft tersimpan.",
  CREATOR_NOT_READY: "Bukti pengujian belum lengkap; asisten akan memperbaiki draft.",
};

function friendlyErrorMessage(code: string): string {
  return ERROR_LABELS[code] ?? "Langkah ini belum selesai; asisten akan mencoba memperbaikinya.";
}

function countOperations(diff: { created: string[]; updated: string[]; renamed: unknown[]; deleted: string[] }): string[] {
  const counts = { create: 0, update: 0, rename: 0, delete: 0 };
  counts.create = diff.created.length;
  counts.update = diff.updated.length;
  counts.rename = diff.renamed.length;
  counts.delete = diff.deleted.length;
  const parts: string[] = [];
  if (counts.create > 0) parts.push(`${counts.create} file dibuat`);
  if (counts.update > 0) parts.push(`${counts.update} file diubah`);
  if (counts.rename > 0) parts.push(`${counts.rename} file diganti nama`);
  if (counts.delete > 0) parts.push(`${counts.delete} file dihapus`);
  return parts;
}

function shortSummary(text: string, limit = 320): string {
  return text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
}

export function ActivityCard({
  event,
  onOpenArtifact,
  onRetry,
  onRestartFromSaved,
  savedTargetExists,
}: {
  event: CreatorEventEnvelope;
  onOpenArtifact: (artifact: ArtifactSelection) => void;
  onRetry: () => void;
  onRestartFromSaved: () => void;
  savedTargetExists: boolean;
}) {
  switch (event.type) {
    case "session_started":
      return (
        <CardShell>
          <CardHeading>Workflow Creator aktif</CardHeading>
          <CardBody>Asisten siap membantu menyusun dan menguji Skill.</CardBody>
        </CardShell>
      );

    case "assumption":
      return (
        <CardShell>
          <div className="flex items-center gap-2">
            <LightbulbIcon aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
            <CardHeading>Asumsi AI</CardHeading>
          </div>
          <CardBody>{shortSummary(event.summary)}</CardBody>
        </CardShell>
      );

    case "activity_started":
      return (
        <CardShell>
          <CardHeading>{event.title}</CardHeading>
          {event.detail ? <CardBody>{shortSummary(event.detail)}</CardBody> : null}
          <Badge variant="outline">{CAPABILITY_LABELS[event.capability]}</Badge>
        </CardShell>
      );

    case "activity_completed":
      return (
        <CardShell>
          <CardHeading>{event.title}</CardHeading>
          <Badge variant="outline">{CAPABILITY_LABELS[event.capability]}</Badge>
        </CardShell>
      );

    case "activity_failed":
      return (
        <CardShell>
          <CardHeading>{event.title}</CardHeading>
          <Badge variant="destructive">{CAPABILITY_LABELS[event.capability]}</Badge>
          <CardBody>{friendlyErrorMessage(event.errorCode)}</CardBody>
        </CardShell>
      );

    case "working_files_changed": {
      const counts = countOperations(event.diff);
      return (
        <CardShell>
          <CardHeading>AI memperbarui workspace Skill</CardHeading>
          {counts.length > 0 ? (
            <CardBody>
              <span className="font-mono text-xs">{counts.join(" · ")}</span>
            </CardBody>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              onOpenArtifact({
                kind: "files",
                paths: event.changedPaths.length > 0 ? event.changedPaths : ["SKILL.md"],
              })
            }
          >
            Lihat hasil
          </Button>
        </CardShell>
      );
    }

    case "validation_result": {
      const errorCount = event.errors.length;
      const warningCount = event.warnings.length;
      const summary =
        event.status === "valid"
          ? "Paket valid."
          : [
            errorCount > 0 ? `${errorCount} error` : null,
            warningCount > 0 ? `${warningCount} peringatan` : null,
          ].filter(Boolean).join(" · ") || "Perlu perhatian.";
      return (
        <CardShell>
          <CardHeading>Hasil validasi paket</CardHeading>
          <CardBody>{summary}</CardBody>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenArtifact({ kind: "validation" })}
          >
            Lihat hasil
          </Button>
        </CardShell>
      );
    }

    case "test_cases_defined":
      return (
        <CardShell>
          <CardHeading>Kasus uji ditetapkan</CardHeading>
          <CardBody>{event.testCases.length} kasus uji</CardBody>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenArtifact({ kind: "test_cases" })}
          >
            Lihat hasil
          </Button>
        </CardShell>
      );

    case "evaluation_result":
      return (
        <CardShell>
          <CardHeading>Pengujian Skill</CardHeading>
          <CardBody>
            {event.comparison.candidatePassed
              ? "Kasus uji ini berhasil dilalui."
              : "Kasus uji ini belum berhasil; asisten akan mencoba memperbaikinya."}
          </CardBody>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenArtifact({ kind: "evaluation", resultId: event.id })}
          >
            Lihat hasil
          </Button>
        </CardShell>
      );

    case "ready":
      return (
        <CardShell>
          <CardHeading>Skill siap ditinjau</CardHeading>
          {event.quality?.skillName ? <CardBody>Nama Skill: {event.quality.skillName}</CardBody> : null}
          <CardBody>{shortSummary(event.summary)}</CardBody>
          {event.quality ? (
            <CardBody>
              Validasi: Lolos · Pengujian: {event.quality.passedTests} dari {event.quality.totalTests} kasus berhasil.
            </CardBody>
          ) : null}
          {event.caveats.length > 0 ? (
            <ul className="mt-2 list-disc pl-4 text-xs text-muted-foreground">
              {event.caveats.map((caveat, index) => (
                <li key={index}>{caveat}</li>
              ))}
            </ul>
          ) : null}
        </CardShell>
      );

    case "stopped":
      return (
        <CardShell>
          <CardHeading>Dihentikan</CardHeading>
          <CardBody>Draft stabil terakhir tetap tersimpan di browser.</CardBody>
        </CardShell>
      );

    case "error":
      return (
        <div
          role="alert"
          data-creator-error=""
          tabIndex={-1}
          className="rounded-lg border border-destructive/40 bg-card p-3"
        >
          <CardHeading>{event.message}</CardHeading>
          <CardBody>
            {friendlyErrorMessage(event.code)}
          </CardBody>
          {savedTargetExists ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                Coba lagi
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={onRestartFromSaved}>
                Mulai ulang dari draft tersimpan
              </Button>
            </div>
          ) : null}
        </div>
      );

    default:
      return null;
  }
}

function CardShell({ children }: { children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-3">
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

function CardHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-sm font-medium">{children}</h2>;
}

function CardBody({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}
