"use client";

import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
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
import { duplicateField, duplicateSkill, fieldHasConfiguration, moveFields, moveSkills, skillHasConfiguration } from "@/lib/agents/draft-operations";
import { DraftItemActions } from "./draft-item-actions";

type Source = { id: string; title: string; status: string };
type Tool = { id: string; name: string; connectionName: string; active: boolean };

const fieldTypes = ["text", "textarea", "email", "phone", "date", "number", "select", "boolean"] as const;
const textValidationTypes = new Set<typeof fieldTypes[number]>(["text", "textarea", "email", "phone"]);

const draftId = () => crypto.randomUUID();

function numberOrUndefined(value: string) {
  return value === "" ? undefined : Number(value);
}

function splitOptions(value: string) {
  return value.split(",").map((option) => option.trim()).filter(Boolean);
}

export function SkillsSection({ sources, tools }: { sources: Source[]; tools: Tool[] }) {
  const { control, formState: { errors }, getValues, register, setValue } = useFormContext<AgentDraft>();
  const skills = useWatch({ control, name: "skills" }) ?? [];

  const addSkill = () => {
    const current = getValues("skills");
    const next = [...current, { id: draftId(), name: "Keahlian baru", description: "", instructions: "", active: true, sortOrder: current.length + 1, fields: [], knowledge: [], tools: [] }];
    setValue("skills", next, { shouldDirty: true, shouldValidate: true });
  };

  const removeSkill = (index: number) => {
    const current = getValues("skills");
    current.splice(index, 1);
    setValue("skills", [...current], { shouldDirty: true, shouldValidate: true });
  };

  const doMoveSkill = (index: number, direction: -1 | 1) => {
    const current = getValues("skills");
    setValue("skills", moveSkills(current, index, index + direction), { shouldDirty: true, shouldValidate: true });
  };

  const doDuplicateSkill = (index: number) => {
    const current = getValues("skills");
    setValue("skills", [...current, duplicateSkill(current[index], current.length + 1)], { shouldDirty: true, shouldValidate: true });
  };

  return <div className="flex flex-col gap-4">
    {skills.map((skill, index) => <SkillCard
      key={skill.id} index={index} sources={sources} tools={tools}
      first={index === 0} last={index === skills.length - 1}
      onUp={() => doMoveSkill(index, -1)}
      onDown={() => doMoveSkill(index, 1)}
      onDuplicate={() => doDuplicateSkill(index)}
      onDelete={() => removeSkill(index)}
    />)}
    <Button type="button" variant="outline" onClick={addSkill}>
      <PlusIcon data-icon="inline-start" />Tambah keahlian
    </Button>
  </div>;
}

function SkillCard({ index, sources, tools, first, last, onUp, onDown, onDuplicate, onDelete }: {
  index: number;
  sources: Source[];
  tools: Tool[];
  first: boolean;
  last: boolean;
  onUp: () => void;
  onDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { control, formState: { errors }, getValues, register, setValue } = useFormContext<AgentDraft>();
  const skill = useWatch({ control, name: `skills.${index}` });
  if (!skill) return null;

  const addField = () => {
    const current = getValues(`skills.${index}.fields`);
    setValue(`skills.${index}.fields`, [...current, { id: draftId(), fieldKey: "field_baru", label: "Field baru", fieldType: "text" as const, required: false, sortOrder: current.length + 1, validation: {} }], { shouldDirty: true, shouldValidate: true });
  };

  const removeField = (fieldIndex: number) => {
    const current = getValues(`skills.${index}.fields`);
    current.splice(fieldIndex, 1);
    setValue(`skills.${index}.fields`, [...current], { shouldDirty: true, shouldValidate: true });
  };

  const doMoveField = (fieldIndex: number, direction: -1 | 1) => {
    const current = getValues(`skills.${index}.fields`);
    setValue(`skills.${index}.fields`, moveFields(current, fieldIndex, fieldIndex + direction), { shouldDirty: true, shouldValidate: true });
  };

  const doDuplicateField = (fieldIndex: number) => {
    const current = getValues(`skills.${index}.fields`);
    setValue(`skills.${index}.fields`, [...current, duplicateField(current[fieldIndex], current.length + 1)], { shouldDirty: true, shouldValidate: true });
  };

  const fields = skill.fields ?? [];
  const mutationWithoutConfirmation = skill.tools?.some((tool: { mutation: boolean; requiresConfirmation: boolean }) => tool.mutation && !tool.requiresConfirmation) ?? false;

  return <Card>
    <CardHeader>
      <CardTitle>Keahlian {index + 1}</CardTitle>
      <CardDescription>Urutan menentukan prioritas pemilihan keahlian.</CardDescription>
      <DraftItemActions kind="keahlian" label={skill.name} first={first} last={last} configured={skillHasConfiguration(skill)} onUp={onUp} onDown={onDown} onDuplicate={onDuplicate} onDelete={onDelete} />
    </CardHeader>
    <CardContent>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`skill-name-${index}`}>Nama keahlian</FieldLabel>
          <Input id={`skill-name-${index}`} aria-label={`Nama keahlian ${index + 1}`} {...register(`skills.${index}.name`)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`skill-desc-${index}`}>Deskripsi keahlian</FieldLabel>
          <Textarea id={`skill-desc-${index}`} {...register(`skills.${index}.description`)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`skill-instr-${index}`}>Instruksi keahlian</FieldLabel>
          <Textarea id={`skill-instr-${index}`} maxLength={6000} {...register(`skills.${index}.instructions`)} />
        </Field>
        <Field orientation="horizontal">
          <Switch id={`skill-active-${index}`} checked={skill.active} onCheckedChange={(active) => setValue(`skills.${index}.active`, active, { shouldDirty: true })} />
          <FieldLabel htmlFor={`skill-active-${index}`}>Keahlian aktif</FieldLabel>
        </Field>
        <div className="flex flex-col gap-4">
          {fields.map((field: { id: string }, fieldIndex: number) => <FieldCard key={field.id} skillIndex={index} fieldIndex={fieldIndex} first={fieldIndex === 0} last={fieldIndex === fields.length - 1} onUp={() => doMoveField(fieldIndex, -1)} onDown={() => doMoveField(fieldIndex, 1)} onDuplicate={() => doDuplicateField(fieldIndex)} onDelete={() => removeField(fieldIndex)} />)}
          <Button type="button" variant="outline" onClick={addField}><PlusIcon data-icon="inline-start" />Tambah field</Button>
        </div>
        <FieldGroup>
          <FieldDescription>Sumber pengetahuan khusus untuk keahlian ini.</FieldDescription>
          {sources.map((source) => {
            const mapIndex = skill.knowledge.findIndex((item: { sourceId: string }) => item.sourceId === source.id);
            const mapping = mapIndex >= 0 ? skill.knowledge[mapIndex] : null;
            return <Card key={source.id}>
              <CardHeader><CardTitle>{source.title}</CardTitle><CardDescription>Status: {source.status}</CardDescription></CardHeader>
              <CardContent><FieldGroup>
                <Field orientation="horizontal">
                  <Checkbox id={`skill-source-enabled-${index}-${source.id}`} checked={Boolean(mapping)} onCheckedChange={(checked) => {
                    const next = [...skill.knowledge];
                    if (checked && !mapping) next.push({ sourceId: source.id, required: false });
                    if (!checked && mapping) next.splice(mapIndex, 1);
                    setValue(`skills.${index}.knowledge`, next, { shouldDirty: true, shouldValidate: true });
                  }} />
                  <FieldLabel htmlFor={`skill-source-enabled-${index}-${source.id}`}>Petakan sumber: {source.title}</FieldLabel>
                </Field>
                {mapping ? <Field orientation="horizontal">
                  <Checkbox id={`skill-source-required-${index}-${source.id}`} checked={mapping.required} onCheckedChange={(required) => setValue(`skills.${index}.knowledge.${mapIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
                  <FieldLabel htmlFor={`skill-source-required-${index}-${source.id}`}>Sumber wajib tersedia: {source.title}</FieldLabel>
                </Field> : null}
              </FieldGroup></CardContent>
            </Card>;
          })}
        </FieldGroup>
        {tools.map((tool) => {
          const mapIndex = skill.tools.findIndex((item: { toolId: string }) => item.toolId === tool.id);
          const mapping = mapIndex >= 0 ? skill.tools[mapIndex] : null;
          return <Card key={tool.id}>
            <CardHeader><CardTitle>{tool.name}</CardTitle><CardDescription>{tool.connectionName}</CardDescription></CardHeader>
            <CardContent><FieldGroup>
              <Field orientation="horizontal">
                <Checkbox id={`tool-enabled-${index}-${tool.id}`} checked={Boolean(mapping)} onCheckedChange={(checked) => {
                  const next = [...skill.tools];
                  if (checked && !mapping) next.push({ toolId: tool.id, required: false, mutation: false, requiresConfirmation: false });
                  if (!checked && mapping) next.splice(mapIndex, 1);
                  setValue(`skills.${index}.tools`, next, { shouldDirty: true, shouldValidate: true });
                }} />
                <FieldLabel htmlFor={`tool-enabled-${index}-${tool.id}`}>Petakan tool {tool.name}</FieldLabel>
              </Field>
              {mapping ? <>
                <Field orientation="horizontal">
                  <Checkbox id={`tool-required-${index}-${tool.id}`} checked={mapping.required} onCheckedChange={(required) => setValue(`skills.${index}.tools.${mapIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
                  <FieldLabel htmlFor={`tool-required-${index}-${tool.id}`}>Tool wajib tersedia</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox id={`tool-mutation-${index}-${tool.id}`} checked={mapping.mutation} onCheckedChange={(mutation) => setValue(`skills.${index}.tools.${mapIndex}.mutation`, mutation, { shouldDirty: true, shouldValidate: true })} />
                  <FieldLabel htmlFor={`tool-mutation-${index}-${tool.id}`}>Tool ini melakukan perubahan</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <Checkbox id={`tool-confirm-${index}-${tool.id}`} checked={mapping.requiresConfirmation} onCheckedChange={(requiresConfirmation) => setValue(`skills.${index}.tools.${mapIndex}.requiresConfirmation`, requiresConfirmation, { shouldDirty: true, shouldValidate: true })} />
                  <FieldLabel htmlFor={`tool-confirm-${index}-${tool.id}`}>Memerlukan konfirmasi pengguna</FieldLabel>
                </Field>
              </> : null}
            </FieldGroup></CardContent>
          </Card>;
        })}
        {mutationWithoutConfirmation ? <FieldError>Tool yang melakukan perubahan wajib memerlukan konfirmasi.</FieldError> : null}
      </FieldGroup>
    </CardContent>
  </Card>;
}

function FieldCard({ skillIndex, fieldIndex, first, last, onUp, onDown, onDuplicate, onDelete }: {
  skillIndex: number;
  fieldIndex: number;
  first: boolean;
  last: boolean;
  onUp: () => void;
  onDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { control, formState: { errors }, register, setValue } = useFormContext<AgentDraft>();
  const field = useWatch({ control, name: `skills.${skillIndex}.fields.${fieldIndex}` });
  const errors_ = errors.skills?.[skillIndex]?.fields?.[fieldIndex];
  if (!field) return null;
  const validationPath = `skills.${skillIndex}.fields.${fieldIndex}.validation` as const;
  const supportsTextValidation = textValidationTypes.has(field.fieldType);

  return <Card>
    <CardHeader><CardTitle>Field {fieldIndex + 1}</CardTitle><CardDescription>Atur label, tipe, urutan, dan aturan validasi field.</CardDescription>
      <DraftItemActions kind="field" label={field.label} first={first} last={last} configured={fieldHasConfiguration(field)} onUp={onUp} onDown={onDown} onDuplicate={onDuplicate} onDelete={onDelete} />
    </CardHeader>
    <CardContent><FieldGroup>
      <Field data-invalid={Boolean(errors_?.fieldKey)}>
        <FieldLabel htmlFor={`field-key-${skillIndex}-${fieldIndex}`}>Kunci field</FieldLabel>
        <Input id={`field-key-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.fieldKey)} {...register(`skills.${skillIndex}.fields.${fieldIndex}.fieldKey`)} />
        <FieldDescription>Gunakan huruf kecil, angka, dan garis bawah.</FieldDescription>
        <FieldError>{errors_?.fieldKey?.message}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors_?.label)}>
        <FieldLabel htmlFor={`field-label-${skillIndex}-${fieldIndex}`}>Label field</FieldLabel>
        <Input id={`field-label-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.label)} {...register(`skills.${skillIndex}.fields.${fieldIndex}.label`)} />
        <FieldError>{errors_?.label?.message}</FieldError>
      </Field>
      <Field>
        <FieldLabel>Tipe field</FieldLabel>
        <Select value={field.fieldType} onValueChange={(fieldType) => setValue(`skills.${skillIndex}.fields.${fieldIndex}.fieldType`, fieldType as AgentDraft["skills"][number]["fields"][number]["fieldType"], { shouldDirty: true, shouldValidate: true })}>
          <SelectTrigger aria-label="Tipe field"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{fieldTypes.map((fieldType) => <SelectItem key={fieldType} value={fieldType}>{fieldType}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </Field>
      <Field orientation="horizontal">
        <Checkbox id={`field-required-${skillIndex}-${fieldIndex}`} checked={field.required} onCheckedChange={(required) => setValue(`skills.${skillIndex}.fields.${fieldIndex}.required`, Boolean(required), { shouldDirty: true, shouldValidate: true })} />
        <FieldLabel htmlFor={`field-required-${skillIndex}-${fieldIndex}`}>Field wajib diisi</FieldLabel>
      </Field>
      <Field data-invalid={Boolean(errors_?.sortOrder)}>
        <FieldLabel htmlFor={`field-sort-${skillIndex}-${fieldIndex}`}>Urutan field</FieldLabel>
        <Input id={`field-sort-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.sortOrder)} type="number" min={0} {...register(`skills.${skillIndex}.fields.${fieldIndex}.sortOrder`, { valueAsNumber: true })} />
        <FieldError>{errors_?.sortOrder?.message}</FieldError>
      </Field>
      {supportsTextValidation ? <>
        <Field data-invalid={Boolean(errors_?.validation?.minLength)}>
          <FieldLabel htmlFor={`field-min-${skillIndex}-${fieldIndex}`}>Panjang minimum</FieldLabel>
          <Input id={`field-min-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.validation?.minLength)} type="number" min={0} value={field.validation.minLength ?? ""} onChange={(event) => setValue(`${validationPath}.minLength`, numberOrUndefined(event.target.value), { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors_?.validation?.minLength?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors_?.validation?.maxLength)}>
          <FieldLabel htmlFor={`field-max-${skillIndex}-${fieldIndex}`}>Panjang maksimum</FieldLabel>
          <Input id={`field-max-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.validation?.maxLength)} type="number" min={1} value={field.validation.maxLength ?? ""} onChange={(event) => setValue(`${validationPath}.maxLength`, numberOrUndefined(event.target.value), { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors_?.validation?.maxLength?.message}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors_?.validation?.pattern)}>
          <FieldLabel htmlFor={`field-pattern-${skillIndex}-${fieldIndex}`}>Pola validasi</FieldLabel>
          <Input id={`field-pattern-${skillIndex}-${fieldIndex}`} aria-invalid={Boolean(errors_?.validation?.pattern)} value={field.validation.pattern ?? ""} onChange={(event) => setValue(`${validationPath}.pattern`, event.target.value || undefined, { shouldDirty: true, shouldValidate: true })} />
          <FieldError>{errors_?.validation?.pattern?.message}</FieldError>
        </Field>
      </> : null}
      {field.fieldType === "select" ? <SelectOptionsField path={`${validationPath}.options` as const} options={field.validation.options} error={errors_?.validation?.options?.message} inputId={`field-options-${skillIndex}-${fieldIndex}`} /> : null}
    </FieldGroup></CardContent>
  </Card>;
}

function SelectOptionsField({ path, options, error, inputId }: { path: `skills.${number}.fields.${number}.validation.options`; options: string[] | undefined; error: string | undefined; inputId: string }) {
  const { setValue } = useFormContext<AgentDraft>();
  const [rawOptions, setRawOptions] = useState(options?.join(", ") ?? "");
  return <Field data-invalid={Boolean(error)}>
    <FieldLabel htmlFor={inputId}>Pilihan field</FieldLabel>
    <Textarea id={inputId} aria-invalid={Boolean(error)} value={rawOptions} onChange={(event) => {
      setRawOptions(event.target.value);
      setValue(path, splitOptions(event.target.value), { shouldDirty: true, shouldValidate: true });
    }} />
    <FieldDescription>Pisahkan setiap pilihan dengan koma.</FieldDescription>
    <FieldError>{error}</FieldError>
  </Field>;
}
