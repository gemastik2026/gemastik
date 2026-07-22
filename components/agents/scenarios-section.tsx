"use client";

import { useFormContext, useWatch } from "react-hook-form";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AgentDraft } from "@/lib/agents/types";
import { duplicateScenario, moveScenarios, scenarioHasConfiguration } from "@/lib/agents/draft-operations";
import { DraftItemActions } from "./draft-item-actions";

const draftId = () => crypto.randomUUID();

export function ScenariosSection() {
  const { control, formState: { errors }, getValues, register, setValue } = useFormContext<AgentDraft>();
  const scenarios = useWatch({ control, name: "scenarios" }) ?? [];

  const addScenario = () => {
    const current = getValues("scenarios");
    const next = [...current, { id: draftId(), name: "Skenario baru", input: "Masukkan pertanyaan uji.", required: false, sortOrder: current.length + 1, assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" as const } }];
    setValue("scenarios", next, { shouldDirty: true, shouldValidate: true });
  };

  const removeScenario = (index: number) => {
    const current = getValues("scenarios");
    current.splice(index, 1);
    setValue("scenarios", [...current], { shouldDirty: true, shouldValidate: true });
  };

  const doMove = (index: number, direction: -1 | 1) => {
    const current = getValues("scenarios");
    setValue("scenarios", moveScenarios(current, index, index + direction), { shouldDirty: true, shouldValidate: true });
  };

  const doDuplicate = (index: number) => {
    const current = getValues("scenarios");
    setValue("scenarios", [...current, duplicateScenario(current[index], current.length + 1)], { shouldDirty: true, shouldValidate: true });
  };

  return <div className="flex flex-col gap-4">
    {scenarios.map((scenario: { id: string; name: string }, index: number) => {
      const draftScenario = scenarios[index];
      return <Card key={scenario.id}><CardHeader><CardTitle>Skenario {index + 1}</CardTitle><CardDescription>Uji respons agent dengan ekspektasi yang terstruktur.</CardDescription>
        <DraftItemActions kind="skenario" label={scenario.name} first={index === 0} last={index === scenarios.length - 1} configured={scenarioHasConfiguration(draftScenario)} onUp={() => doMove(index, -1)} onDown={() => doMove(index, 1)} onDuplicate={() => doDuplicate(index)} onDelete={() => removeScenario(index)} />
      </CardHeader><CardContent><FieldGroup>
      <Field><FieldLabel htmlFor={`scenario-name-${index}`}>Nama skenario</FieldLabel><Input id={`scenario-name-${index}`} aria-label={`Nama skenario ${index + 1}`} {...register(`scenarios.${index}.name`)} /></Field>
      <Field><FieldLabel htmlFor={`scenario-input-${index}`}>Input skenario</FieldLabel><Textarea id={`scenario-input-${index}`} {...register(`scenarios.${index}.input`)} /></Field>
      <Field orientation="horizontal"><Checkbox id={`scenario-required-${index}`} checked={draftScenario?.required ?? false} onCheckedChange={(required) => setValue(`scenarios.${index}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} /><FieldLabel htmlFor={`scenario-required-${index}`}>Skenario wajib lulus</FieldLabel></Field>
      <Field orientation="horizontal"><Checkbox id={`scenario-citation-${index}`} checked={draftScenario?.assertions.citationRequired ?? false} onCheckedChange={(citationRequired) => setValue(`scenarios.${index}.assertions.citationRequired`, Boolean(citationRequired), { shouldDirty: true, shouldValidate: true })} /><FieldLabel htmlFor={`scenario-citation-${index}`}>Sitasi wajib ada</FieldLabel></Field>
      <Field><FieldLabel htmlFor={`scenario-skill-${index}`}>Keahlian yang diharapkan</FieldLabel><Input id={`scenario-skill-${index}`} value={draftScenario?.assertions.expectedSkillId ?? ""} onChange={(event) => setValue(`scenarios.${index}.assertions.expectedSkillId`, event.target.value || undefined, { shouldDirty: true, shouldValidate: true })} /><FieldDescription>Masukkan ID keahlian bila skenario harus memilih satu keahlian tertentu.</FieldDescription></Field>
      <ToolListInput scenarioIndex={index} name="allowedToolIds" label="Tool yang diizinkan" description="Pisahkan ID tool dengan koma." />
      <ToolListInput scenarioIndex={index} name="deniedToolIds" label="Tool yang ditolak" description="Pisahkan ID tool dengan koma." />
      <Field><FieldLabel>Status yang diharapkan</FieldLabel><Select value={draftScenario?.assertions.expectedStatus ?? "passed"} onValueChange={(expectedStatus) => setValue(`scenarios.${index}.assertions.expectedStatus`, expectedStatus as "passed" | "failed", { shouldDirty: true, shouldValidate: true })}><SelectTrigger aria-label="Status yang diharapkan"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="passed">Lulus</SelectItem><SelectItem value="failed">Gagal</SelectItem></SelectGroup></SelectContent></Select></Field>
    </FieldGroup></CardContent></Card>;
    })}
    <Button type="button" variant="outline" onClick={addScenario}><PlusIcon data-icon="inline-start" />Tambah skenario</Button>
  </div>;
}

function ToolListInput({ scenarioIndex, name, label, description }: { scenarioIndex: number; name: "allowedToolIds" | "deniedToolIds"; label: string; description: string }) {
  const { control, setValue } = useFormContext<AgentDraft>();
  const value = useWatch({ control, name: `scenarios.${scenarioIndex}.assertions.${name}` }) ?? [];
  return <Field><FieldLabel htmlFor={`scenario-${name}-${scenarioIndex}`}>{label}</FieldLabel><Textarea id={`scenario-${name}-${scenarioIndex}`} value={value.join(", ")} onChange={(event) => setValue(`scenarios.${scenarioIndex}.assertions.${name}`, event.target.value.split(",").map((item: string) => item.trim()).filter(Boolean), { shouldDirty: true, shouldValidate: true })} /><FieldDescription>{description}</FieldDescription></Field>;
}
