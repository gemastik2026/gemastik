"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";

export type ToolMappingInput = {
  skillId: string;
  toolId: string;
  isRequired: boolean;
  isMutation: boolean;
  requiresConfirmation: boolean;
};

type MappingKey = `${string}:${string}`;
const mappingKey = (skillId: string, toolId: string): MappingKey => `${skillId}:${toolId}`;

export function ToolMappingForm({ skills, tools, mappings, onSubmit }: {
  skills: Array<{ id: string; name: string }>;
  tools: Array<{ id: string; name: string }>;
  mappings: ToolMappingInput[];
  onSubmit: (mappings: ToolMappingInput[]) => Promise<unknown> | unknown;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [rows, setRows] = useState(() => {
    const activeToolIds = new Set(tools.map((tool) => tool.id));
    return new Map<MappingKey, ToolMappingInput>(mappings.filter((mapping) => activeToolIds.has(mapping.toolId)).map((mapping) => [
    mappingKey(mapping.skillId, mapping.toolId),
    { ...mapping, requiresConfirmation: mapping.isMutation ? true : mapping.requiresConfirmation },
    ]));
  });

  function update(skillId: string, toolId: string, patch: Partial<ToolMappingInput>) {
    setRows((current) => {
      const next = new Map(current);
      const key = mappingKey(skillId, toolId);
      const existing = next.get(key) ?? { skillId, toolId, isRequired: false, isMutation: false, requiresConfirmation: false };
      const value = { ...existing, ...patch };
      if (value.isMutation) value.requiresConfirmation = true;
      next.set(key, value);
      return next;
    });
  }

  function enabled(skillId: string, toolId: string, checked: boolean) {
    const key = mappingKey(skillId, toolId);
    if (checked) update(skillId, toolId, {});
    else setRows((current) => { const next = new Map(current); next.delete(key); return next; });
  }

  function submit() {
    const payload = [...rows.values()].map((mapping) => ({
      ...mapping,
      requiresConfirmation: mapping.isMutation ? true : mapping.requiresConfirmation,
    }));
    setError("");
    startTransition(async () => {
      try { await onSubmit(payload); }
      catch { setError("Pemetaan tool tidak dapat disimpan."); }
    });
  }

  return <div className="flex flex-col gap-4">
    {tools.map((tool) => <Card key={tool.id}>
      <CardHeader><CardTitle>{tool.name}</CardTitle><CardDescription>Pilih skill yang boleh menjalankan tool ini.</CardDescription></CardHeader>
      <CardContent><FieldGroup>
        {skills.map((skill) => {
          const key = mappingKey(skill.id, tool.id);
          const mapping = rows.get(key);
          return <FieldGroup key={key}>
            <Field orientation="horizontal">
              <Checkbox id={`map-${key}`} checked={Boolean(mapping)} onCheckedChange={(checked) => enabled(skill.id, tool.id, Boolean(checked))} />
              <FieldLabel htmlFor={`map-${key}`}>Petakan {tool.name} ke {skill.name}</FieldLabel>
            </Field>
            {mapping ? <div className="flex flex-wrap gap-4 pl-6">
              <Field orientation="horizontal">
                <Checkbox id={`required-${key}`} checked={mapping.isRequired} onCheckedChange={(checked) => update(skill.id, tool.id, { isRequired: Boolean(checked) })} />
                <FieldLabel htmlFor={`required-${key}`}>Wajib {tool.name} untuk {skill.name}</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <Checkbox id={`mutation-${key}`} checked={mapping.isMutation} onCheckedChange={(checked) => update(skill.id, tool.id, { isMutation: Boolean(checked) })} />
                <FieldLabel htmlFor={`mutation-${key}`}>Mutasi {tool.name} untuk {skill.name}</FieldLabel>
              </Field>
              <Field orientation="horizontal" data-disabled={mapping.isMutation || undefined}>
                <Checkbox id={`confirmation-${key}`} checked={mapping.requiresConfirmation} disabled={mapping.isMutation} onCheckedChange={(checked) => update(skill.id, tool.id, { requiresConfirmation: Boolean(checked) })} />
                <FieldLabel htmlFor={`confirmation-${key}`}>Wajib konfirmasi {tool.name} untuk {skill.name}</FieldLabel>
              </Field>
            </div> : null}
          </FieldGroup>;
        })}
      </FieldGroup></CardContent>
    </Card>)}
    {error ? <FieldError>{error}</FieldError> : null}
    <Button type="button" disabled={pending} onClick={submit}>{pending ? <Spinner data-icon="inline-start" /> : null}{pending ? "Menyimpan…" : "Simpan pemetaan"}</Button>
  </div>;
}
