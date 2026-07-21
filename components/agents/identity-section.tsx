"use client";

import type { UseFormReturn } from "react-hook-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentDraft } from "@/lib/agents/types";

export function IdentitySection({ form }: { form: UseFormReturn<AgentDraft> }) {
  const { formState: { errors }, register } = form;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Identitas agent</CardTitle>
        <CardDescription>Atur nama, batas instruksi, dan jawaban saat sumber resmi belum tersedia.</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field data-invalid={Boolean(errors.name)}>
            <FieldLabel htmlFor="agent-name">Nama agent</FieldLabel>
            <Input id="agent-name" aria-invalid={Boolean(errors.name)} {...register("name")} />
            <FieldError>{errors.name?.message}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.description)}>
            <FieldLabel htmlFor="agent-description">Deskripsi</FieldLabel>
            <Textarea id="agent-description" aria-invalid={Boolean(errors.description)} {...register("description")} />
            <FieldError>{errors.description?.message}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.instructions)}>
            <FieldLabel htmlFor="agent-instructions">Instruksi agent</FieldLabel>
            <Textarea id="agent-instructions" aria-invalid={Boolean(errors.instructions)} maxLength={8000} {...register("instructions")} />
            <FieldDescription>Maksimal 8.000 karakter.</FieldDescription>
            <FieldError>{errors.instructions?.message}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.fallbackMessage)}>
            <FieldLabel htmlFor="agent-fallback">Pesan fallback</FieldLabel>
            <Textarea id="agent-fallback" aria-invalid={Boolean(errors.fallbackMessage)} maxLength={2000} {...register("fallbackMessage")} />
            <FieldError>{errors.fallbackMessage?.message}</FieldError>
          </Field>
          <Field>
            <FieldLabel>Model percakapan</FieldLabel>
            <Input aria-label="Model percakapan terkunci" readOnly value="qwen3:14b" />
            <FieldDescription>qwen3:14b</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Model embedding</FieldLabel>
            <Input aria-label="Model embedding terkunci" readOnly value="nomic-embed-text" />
            <FieldDescription>nomic-embed-text</FieldDescription>
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
