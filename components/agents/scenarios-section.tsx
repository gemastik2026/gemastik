"use client";

import { useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AgentDraft } from "@/lib/agents/types";

export function ScenariosSection({ form }: { form: UseFormReturn<AgentDraft> }) {
  const { fields, append } = useFieldArray({ control: form.control, name: "scenarios" });
  const scenarios = useWatch({ control: form.control, name: "scenarios" });
  return <div className="flex flex-col gap-4">
    {fields.map((scenario, index) => {
      const draftScenario = scenarios[index];
      return <Card key={scenario.id}><CardHeader><CardTitle>Skenario {index + 1}</CardTitle><CardDescription>Uji respons agent dengan ekspektasi yang terstruktur.</CardDescription></CardHeader><CardContent><FieldGroup>
      <Field><FieldLabel htmlFor={`scenario-name-${index}`}>Nama skenario</FieldLabel><Input id={`scenario-name-${index}`} {...form.register(`scenarios.${index}.name`)} /></Field>
      <Field><FieldLabel htmlFor={`scenario-input-${index}`}>Input skenario</FieldLabel><Textarea id={`scenario-input-${index}`} {...form.register(`scenarios.${index}.input`)} /></Field>
      <Field orientation="horizontal"><Checkbox id={`scenario-required-${index}`} checked={draftScenario?.required ?? false} onCheckedChange={(required) => form.setValue(`scenarios.${index}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} /><FieldLabel htmlFor={`scenario-required-${index}`}>Skenario wajib lulus</FieldLabel></Field>
      <Field orientation="horizontal"><Checkbox id={`scenario-citation-${index}`} checked={draftScenario?.assertions.citationRequired ?? false} onCheckedChange={(citationRequired) => form.setValue(`scenarios.${index}.assertions.citationRequired`, Boolean(citationRequired), { shouldDirty: true, shouldValidate: true })} /><FieldLabel htmlFor={`scenario-citation-${index}`}>Sitasi wajib ada</FieldLabel></Field>
      <Field><FieldLabel htmlFor={`scenario-skill-${index}`}>Keahlian yang diharapkan</FieldLabel><Input id={`scenario-skill-${index}`} value={draftScenario?.assertions.expectedSkillId ?? ""} onChange={(event) => form.setValue(`scenarios.${index}.assertions.expectedSkillId`, event.target.value || undefined, { shouldDirty: true, shouldValidate: true })} /><FieldDescription>Masukkan ID keahlian bila skenario harus memilih satu keahlian tertentu.</FieldDescription></Field>
      <ToolListInput form={form} scenarioIndex={index} name="allowedToolIds" label="Tool yang diizinkan" description="Pisahkan ID tool dengan koma." />
      <ToolListInput form={form} scenarioIndex={index} name="deniedToolIds" label="Tool yang ditolak" description="Pisahkan ID tool dengan koma." />
      <Field><FieldLabel>Status yang diharapkan</FieldLabel><Select value={draftScenario?.assertions.expectedStatus ?? "passed"} onValueChange={(expectedStatus) => form.setValue(`scenarios.${index}.assertions.expectedStatus`, expectedStatus as "passed" | "failed", { shouldDirty: true, shouldValidate: true })}><SelectTrigger aria-label="Status yang diharapkan"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="passed">Lulus</SelectItem><SelectItem value="failed">Gagal</SelectItem></SelectGroup></SelectContent></Select></Field>
    </FieldGroup></CardContent></Card>;
    })}
    <Button type="button" variant="outline" onClick={() => append({ id: crypto.randomUUID(), name: "Skenario baru", input: "Masukkan pertanyaan uji.", required: false, assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" } })}><PlusIcon data-icon="inline-start" />Tambah skenario</Button>
  </div>;
}

function ToolListInput({ form, scenarioIndex, name, label, description }: { form: UseFormReturn<AgentDraft>; scenarioIndex: number; name: "allowedToolIds" | "deniedToolIds"; label: string; description: string }) {
  const value = useWatch({ control: form.control, name: `scenarios.${scenarioIndex}.assertions.${name}` }) ?? [];
  return <Field><FieldLabel htmlFor={`scenario-${name}-${scenarioIndex}`}>{label}</FieldLabel><Textarea id={`scenario-${name}-${scenarioIndex}`} value={value.join(", ")} onChange={(event) => form.setValue(`scenarios.${scenarioIndex}.assertions.${name}`, event.target.value.split(",").map((item) => item.trim()).filter(Boolean), { shouldDirty: true, shouldValidate: true })} /><FieldDescription>{description}</FieldDescription></Field>;
}
