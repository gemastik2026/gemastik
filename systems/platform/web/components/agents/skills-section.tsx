"use client";

import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { FileUpIcon, PlusIcon, SparklesIcon, WrenchIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentDraft } from "@/lib/agents/types";
import { duplicateField, moveSkills } from "@/lib/agents/draft-operations";
import { DraftItemActions } from "./draft-item-actions";

type Source = { id: string; title: string; status: string };
type Tool = { id: string; name: string; connectionName: string; active: boolean };

type StudioNavigationOptions = { ensurePersisted?: boolean };
type StudioNavigation = (
  href: string,
  options?: StudioNavigationOptions,
) => void;

const draftId = () => crypto.randomUUID();

export function SkillsSection({ sources, tools, agentBase, onNavigateToStudio }: {
  sources: Source[];
  tools: Tool[];
  agentBase: string;
  onNavigateToStudio: StudioNavigation;
}) {
  const { control, formState: { errors }, getValues, register, setValue } = useFormContext<AgentDraft>();
  const skills = useWatch({ control, name: "skills" }) ?? [];

  const addSkill = () => {
    const current = getValues("skills");
    const next = [...current, { id: draftId(), name: "Skill baru", description: "", instructions: "", active: true, sortOrder: current.length + 1, fields: [], knowledge: [], tools: [], packageRevisionId: null }];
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
    const original = current[index];
    setValue("skills", [...current, { ...original, id: draftId(), name: `${original.name.slice(0, 110)} (salinan)`, sortOrder: current.length + 1, fields: original.fields.map((f, fi) => duplicateField(f, fi + 1)) }], { shouldDirty: true, shouldValidate: true });
  };

  return <div className="flex flex-col gap-4">
    {skills.map((skill, index) => <SkillCard
      key={skill.id} index={index} sources={sources} tools={tools}
      agentBase={agentBase}
      onNavigateToStudio={onNavigateToStudio}
      first={index === 0} last={index === skills.length - 1}
      onUp={() => doMoveSkill(index, -1)}
      onDown={() => doMoveSkill(index, 1)}
      onDuplicate={() => doDuplicateSkill(index)}
      onDelete={() => removeSkill(index)}
    />)}
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline"><PlusIcon data-icon="inline-start" />Tambah Skill</Button>} />
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=manual`)}>
          <WrenchIcon data-icon="inline-start" />Buat manual
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=ai`)}>
          <SparklesIcon data-icon="inline-start" />Buat dengan AI
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=upload`)}>
          <FileUpIcon data-icon="inline-start" />Unggah Skill
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

function SkillCard({ index, sources, tools, agentBase, onNavigateToStudio, first, last, onUp, onDown, onDuplicate, onDelete }: {
  index: number;
  sources: Source[];
  tools: Tool[];
  agentBase: string;
  onNavigateToStudio: StudioNavigation;
  first: boolean;
  last: boolean;
  onUp: () => void;
  onDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { control } = useFormContext<AgentDraft>();
  const skill = useWatch({ control, name: `skills.${index}` });
  if (!skill) return null;

  void sources;
  void tools;

  return <Card>
    <CardHeader>
      <CardTitle>{skill.name}</CardTitle>
      <CardDescription>{skill.description || "Belum ada deskripsi Skill."}</CardDescription>
      <DraftItemActions kind="keahlian" label={skill.name} first={first} last={last} configured={false} onUp={onUp} onDown={onDown} onDuplicate={onDuplicate} onDelete={onDelete} />
    </CardHeader>
    <CardContent className="flex flex-wrap items-center gap-3">
      <Badge variant={skill.packageRevisionId ? "secondary" : "outline"}>
        {skill.packageRevisionId ? "Paket tersimpan" : "Skill legacy"}
      </Badge>
      <Button type="button" variant="outline" onClick={() => onNavigateToStudio(
        `${agentBase}/skills/${skill.id}`,
        { ensurePersisted: !skill.packageRevisionId },
      )}>
        Buka Skill editor
      </Button>
    </CardContent>
  </Card>;
}
