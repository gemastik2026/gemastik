"use client";

import { useState } from "react";
import { useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { AgentDraft } from "@/lib/agents/types";

type Tool = { id: string; name: string; connectionName: string; active: boolean };
type Source = { id: string; title: string; status: string };
const draftId = () => crypto.randomUUID();

const fieldTypes = ["text", "textarea", "email", "phone", "date", "number", "select", "boolean"] as const;
const textValidationTypes = new Set<typeof fieldTypes[number]>(["text", "textarea", "email", "phone"]);

function numberOrUndefined(value: string) {
  return value === "" ? undefined : Number(value);
}

function splitOptions(value: string) {
  return value.split(",").map((option) => option.trim()).filter(Boolean);
}

export function SkillsSection({ form, sources, tools }: { form: UseFormReturn<AgentDraft>; sources: Source[]; tools: Tool[] }) {
  const { fields: skills, append } = useFieldArray({ control: form.control, name: "skills" });
  return (
    <div className="flex flex-col gap-4">
      {skills.map((skill, index) => <SkillCard key={skill.id} form={form} index={index} sources={sources} tools={tools} />)}
      <Button type="button" variant="outline" onClick={() => append({
        id: draftId(), name: "Keahlian baru", description: "", instructions: "", active: true,
        sortOrder: skills.length + 1, fields: [], knowledge: [], tools: [],
      })}>
        <PlusIcon data-icon="inline-start" />Tambah keahlian
      </Button>
    </div>
  );
}

function SkillCard({ form, index, sources, tools }: { form: UseFormReturn<AgentDraft>; index: number; sources: Source[]; tools: Tool[] }) {
  const { fields, append } = useFieldArray({ control: form.control, name: `skills.${index}.fields` });
  const skill = useWatch({ control: form.control, name: `skills.${index}` });
  if (!skill) return null;
  const mutationWithoutConfirmation = skill.tools.some((tool) => tool.mutation && !tool.requiresConfirmation);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Keahlian {index + 1}</CardTitle>
        <CardDescription>Urutan menentukan prioritas pemilihan keahlian.</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`skill-name-${index}`}>Nama keahlian</FieldLabel>
            <Input id={`skill-name-${index}`} {...form.register(`skills.${index}.name`)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`skill-sort-${index}`}>Urutan keahlian</FieldLabel>
            <Input id={`skill-sort-${index}`} type="number" min={0} {...form.register(`skills.${index}.sortOrder`, { valueAsNumber: true })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`skill-description-${index}`}>Deskripsi keahlian</FieldLabel>
            <Textarea id={`skill-description-${index}`} {...form.register(`skills.${index}.description`)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`skill-instructions-${index}`}>Instruksi keahlian</FieldLabel>
            <Textarea id={`skill-instructions-${index}`} maxLength={6000} {...form.register(`skills.${index}.instructions`)} />
          </Field>
          <Field orientation="horizontal">
            <Switch id={`skill-active-${index}`} checked={skill.active} onCheckedChange={(active) => form.setValue(`skills.${index}.active`, active, { shouldDirty: true })} />
            <FieldLabel htmlFor={`skill-active-${index}`}>Keahlian aktif</FieldLabel>
          </Field>
          <FieldGroup>
            {fields.map((field, fieldIndex) => <SkillFieldEditor key={field.id} form={form} skillIndex={index} fieldIndex={fieldIndex} />)}
            <Button type="button" variant="outline" onClick={() => append({
              id: draftId(), fieldKey: "field_baru", label: "Field baru", fieldType: "text", required: false,
              sortOrder: fields.length + 1, validation: {},
            })}><PlusIcon data-icon="inline-start" />Tambah field</Button>
          </FieldGroup>
          <FieldGroup>
            <FieldDescription>Sumber pengetahuan khusus untuk keahlian ini.</FieldDescription>
            {sources.map((source, sourceIndex) => {
              const mapIndex = skill.knowledge.findIndex((item) => item.sourceId === source.id);
              const mapping = mapIndex >= 0 ? skill.knowledge[mapIndex] : null;
              return <Card key={source.id}>
                <CardHeader><CardTitle>{source.title}</CardTitle><CardDescription>Status: {source.status}</CardDescription></CardHeader>
                <CardContent><FieldGroup>
                  <Field orientation="horizontal">
                    <Checkbox id={`skill-source-enabled-${index}-${sourceIndex}`} checked={Boolean(mapping)} onCheckedChange={(checked) => {
                      const next = [...skill.knowledge];
                      if (checked && !mapping) next.push({ sourceId: source.id, required: false });
                      if (!checked && mapping) next.splice(mapIndex, 1);
                      form.setValue(`skills.${index}.knowledge`, next, { shouldDirty: true, shouldValidate: true });
                    }} />
                    <FieldLabel htmlFor={`skill-source-enabled-${index}-${sourceIndex}`}>Petakan sumber: {source.title}</FieldLabel>
                  </Field>
                  {mapping ? <Field orientation="horizontal">
                    <Checkbox id={`skill-source-required-${index}-${sourceIndex}`} checked={mapping.required} onCheckedChange={(required) => form.setValue(`skills.${index}.knowledge.${mapIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
                    <FieldLabel htmlFor={`skill-source-required-${index}-${sourceIndex}`}>Sumber wajib tersedia: {source.title}</FieldLabel>
                  </Field> : null}
                </FieldGroup></CardContent>
              </Card>;
            })}
          </FieldGroup>
          {tools.map((tool, toolIndex) => {
            const mapIndex = skill.tools.findIndex((item) => item.toolId === tool.id);
            const mapping = mapIndex >= 0 ? skill.tools[mapIndex] : null;
            return (
              <Card key={tool.id}>
                <CardHeader><CardTitle>{tool.name}</CardTitle><CardDescription>{tool.connectionName}</CardDescription></CardHeader>
                <CardContent><FieldGroup>
                  <Field orientation="horizontal">
                    <Checkbox id={`tool-enabled-${index}-${toolIndex}`} checked={Boolean(mapping)} onCheckedChange={(checked) => {
                      const next = [...skill.tools];
                      if (checked && !mapping) next.push({ toolId: tool.id, required: false, mutation: false, requiresConfirmation: false });
                      if (!checked && mapping) next.splice(mapIndex, 1);
                      form.setValue(`skills.${index}.tools`, next, { shouldDirty: true, shouldValidate: true });
                    }} />
                    <FieldLabel htmlFor={`tool-enabled-${index}-${toolIndex}`}>Petakan tool {tool.name}</FieldLabel>
                  </Field>
                  {mapping ? <>
                    <Field orientation="horizontal">
                      <Checkbox id={`tool-required-${index}-${toolIndex}`} checked={mapping.required} onCheckedChange={(required) => form.setValue(`skills.${index}.tools.${mapIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
                      <FieldLabel htmlFor={`tool-required-${index}-${toolIndex}`}>Tool wajib tersedia</FieldLabel>
                    </Field>
                    <Field orientation="horizontal">
                      <Checkbox id={`tool-mutation-${index}-${toolIndex}`} checked={mapping.mutation} onCheckedChange={(mutation) => form.setValue(`skills.${index}.tools.${mapIndex}.mutation`, mutation, { shouldDirty: true, shouldValidate: true })} />
                      <FieldLabel htmlFor={`tool-mutation-${index}-${toolIndex}`}>Tool ini melakukan perubahan</FieldLabel>
                    </Field>
                    <Field orientation="horizontal">
                      <Checkbox id={`tool-confirm-${index}-${toolIndex}`} checked={mapping.requiresConfirmation} onCheckedChange={(requiresConfirmation) => form.setValue(`skills.${index}.tools.${mapIndex}.requiresConfirmation`, requiresConfirmation, { shouldDirty: true, shouldValidate: true })} />
                      <FieldLabel htmlFor={`tool-confirm-${index}-${toolIndex}`}>Memerlukan konfirmasi pengguna</FieldLabel>
                    </Field>
                  </> : null}
                </FieldGroup></CardContent>
              </Card>
            );
          })}
          {mutationWithoutConfirmation ? <FieldError>Tool yang melakukan perubahan wajib memerlukan konfirmasi.</FieldError> : null}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

function SkillFieldEditor({ form, skillIndex, fieldIndex }: { form: UseFormReturn<AgentDraft>; skillIndex: number; fieldIndex: number }) {
  const field = useWatch({ control: form.control, name: `skills.${skillIndex}.fields.${fieldIndex}` });
  const errors = form.formState.errors.skills?.[skillIndex]?.fields?.[fieldIndex];
  if (!field) return null;
  const validationPath = `skills.${skillIndex}.fields.${fieldIndex}.validation` as const;
  const supportsTextValidation = textValidationTypes.has(field.fieldType);

  return <Card>
    <CardHeader><CardTitle>Field {fieldIndex + 1}</CardTitle><CardDescription>Atur label, tipe, urutan, dan aturan validasi field.</CardDescription></CardHeader>
    <CardContent><FieldGroup>
      <Field data-invalid={Boolean(errors?.fieldKey)}>
        <FieldLabel htmlFor={`field-key-${skillIndex}-${fieldIndex}`}>Kunci field</FieldLabel>
        <Input id={`field-key-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.fieldKey)} {...form.register(`skills.${skillIndex}.fields.${fieldIndex}.fieldKey`)} />
        <FieldDescription>Gunakan huruf kecil, angka, dan garis bawah.</FieldDescription>
        <FieldError>{errors?.fieldKey?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors?.label)}>
        <FieldLabel htmlFor={`field-label-${skillIndex}-${fieldIndex}`}>Label field</FieldLabel>
        <Input id={`field-label-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.label)} {...form.register(`skills.${skillIndex}.fields.${fieldIndex}.label`)} />
        <FieldError>{errors?.label?.message}</FieldError>
      </Field>
      <Field>
        <FieldLabel>Tipe field</FieldLabel>
        <Select value={field.fieldType} onValueChange={(fieldType) => form.setValue(`skills.${skillIndex}.fields.${fieldIndex}.fieldType`, fieldType as AgentDraft["skills"][number]["fields"][number]["fieldType"], { shouldDirty: true, shouldValidate: true })}>
          <SelectTrigger aria-label="Tipe field"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{fieldTypes.map((fieldType) => <SelectItem key={fieldType} value={fieldType}>{fieldType}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </Field>
      <Field orientation="horizontal">
        <Checkbox id={`field-required-${skillIndex}-${fieldIndex}`} checked={field.required} onCheckedChange={(required) => form.setValue(`skills.${skillIndex}.fields.${fieldIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
        <FieldLabel htmlFor={`field-required-${skillIndex}-${fieldIndex}`}>Field wajib diisi</FieldLabel>
      </Field>
      <Field data-invalid={Boolean(errors?.sortOrder)}>
        <FieldLabel htmlFor={`field-sort-${skillIndex}-${fieldIndex}`}>Urutan field</FieldLabel>
        <Input id={`field-sort-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.sortOrder)} type="number" min={0} {...form.register(`skills.${skillIndex}.fields.${fieldIndex}.sortOrder`, { valueAsNumber: true })} />
        <FieldError>{errors?.sortOrder?.message}</FieldError>
      </Field>
      {supportsTextValidation ? <>
        <Field data-invalid={Boolean(errors?.validation?.minLength)}>
          <FieldLabel htmlFor={`field-min-${skillIndex}-${fieldIndex}`}>Panjang minimum</FieldLabel>
          <Input id={`field-min-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.validation?.minLength)} type="number" min={0} value={field.validation.minLength ?? ""} onChange={(event) => form.setValue(`${validationPath}.minLength`, numberOrUndefined(event.target.value), { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors?.validation?.minLength?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors?.validation?.maxLength)}>
          <FieldLabel htmlFor={`field-max-${skillIndex}-${fieldIndex}`}>Panjang maksimum</FieldLabel>
          <Input id={`field-max-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.validation?.maxLength)} type="number" min={1} value={field.validation.maxLength ?? ""} onChange={(event) => form.setValue(`${validationPath}.maxLength`, numberOrUndefined(event.target.value), { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors?.validation?.maxLength?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors?.validation?.pattern)}>
          <FieldLabel htmlFor={`field-pattern-${skillIndex}-${fieldIndex}`}>Pola validasi</FieldLabel>
          <Input id={`field-pattern-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors?.validation?.pattern)} value={field.validation.pattern ?? ""} onChange={(event) => form.setValue(`${validationPath}.pattern`, event.target.value || undefined, { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors?.validation?.pattern?.message}</FieldError>
        </Field>
      </> : null}
      {field.fieldType === "select" ? <SelectOptionsField form={form} path={`${validationPath}.options`} options={field.validation.options} error={errors?.validation?.options?.message} inputId={`field-options-${skillIndex}-${fieldIndex}`} /> : null}
    </FieldGroup></CardContent>
  </Card>;
}

function SelectOptionsField({ form, path, options, error, inputId }: { form: UseFormReturn<AgentDraft>; path: `skills.${number}.fields.${number}.validation.options`; options: string[] | undefined; error: string | undefined; inputId: string }) {
  const [rawOptions, setRawOptions] = useState(options?.join(", ") ?? "");
  return <Field data-invalid={Boolean(error)}>
    <FieldLabel htmlFor={inputId}>Pilihan field</FieldLabel>
    <Textarea id={inputId} aria-invalid={Boolean(error)} value={rawOptions} onChange={(event) => {
      setRawOptions(event.target.value);
      form.setValue(path, splitOptions(event.target.value), { shouldDirty: true, shouldValidate: true });
    }} />
    <FieldDescription>Pisahkan setiap pilihan dengan koma.</FieldDescription>
    <FieldError>{error}</FieldError>
  </Field>;
}
