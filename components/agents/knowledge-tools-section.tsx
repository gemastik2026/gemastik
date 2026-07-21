"use client";

import { useFormContext } from "react-hook-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import type { AgentDraft } from "@/lib/agents/types";

type Source = { id: string; title: string; status: string };

export function KnowledgeToolsSection({ sources }: { sources: Source[] }) {
  const { control, setValue, watch } = useFormContext<AgentDraft>();
  const knowledge = watch("agentKnowledge");
  return <Card><CardHeader><CardTitle>Sumber pengetahuan</CardTitle><CardDescription>Hanya sumber siap pakai yang dapat dipetakan ke agent.</CardDescription></CardHeader><CardContent><FieldGroup>
    {sources.map((source) => {
      const entry = knowledge.find((item) => item.sourceId === source.id);
      return <Field orientation="horizontal" key={source.id}>
        <Checkbox id={`source-${source.id}`} checked={Boolean(entry)} onCheckedChange={(checked) => {
          const next = checked ? [...knowledge, { sourceId: source.id, required: false }] : knowledge.filter((item) => item.sourceId !== source.id);
          setValue("agentKnowledge", next, { shouldDirty: true, shouldValidate: true });
        }} />
        <FieldLabel htmlFor={`source-${source.id}`}>{source.title}</FieldLabel>
      </Field>;
    })}
  </FieldGroup></CardContent></Card>;
}
