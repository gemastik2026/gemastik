"use client";

import { useFormContext } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentDraft } from "@/lib/agents/types";
import { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, GENERATION_MODEL } from "@/lib/ai/types";

export function IdentitySection() {
  const { register, formState: { errors } } = useFormContext<AgentDraft>();
  return <div className="management-section-flow">
    <dl className="grid gap-3 rounded-[20px] border border-border p-4 sm:grid-cols-2">
      <div><dt className="text-sm text-muted-foreground">Model percakapan</dt><dd>{GENERATION_MODEL}</dd></div>
      <div><dt className="text-sm text-muted-foreground">Model embedding</dt><dd>{EMBEDDING_MODEL} ({EMBEDDING_DIMENSIONS} dimensi)</dd></div>
    </dl>
    <label className="flex flex-col gap-1.5 text-sm font-medium">Nama agent
      <Input aria-label="Nama agent" maxLength={160} {...register("name")} />
      {errors.name ? <span className="text-xs text-destructive">{errors.name.message}</span> : null}
    </label>
    <label className="flex flex-col gap-1.5 text-sm font-medium">Deskripsi
      <Textarea aria-label="Deskripsi" {...register("description")} />
    </label>
    <label className="flex flex-col gap-1.5 text-sm font-medium">Instruksi agent
      <Textarea aria-label="Instruksi agent" {...register("instructions")} className="min-h-32" />
    </label>
    <label className="flex flex-col gap-1.5 text-sm font-medium">Pesan fallback
      <Textarea aria-label="Pesan fallback" {...register("fallbackMessage")} />
    </label>
  </div>;
}
