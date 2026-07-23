"use client";

import { Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { parseSkillMarkdown } from "@/lib/skills/skill-md";
import type { SkillPackageFile } from "@/lib/skills/types";

export function MetadataCard({
  skillFile,
  onNameChange,
  onDescriptionChange,
  onImproveDescription,
}: {
  skillFile: SkillPackageFile | null;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onImproveDescription?: () => void;
}) {
  let name = "";
  let description = "";

  if (skillFile?.text) {
    try {
      const doc = parseSkillMarkdown(skillFile.text);
      name = doc.frontmatter.name;
      description = doc.frontmatter.description;
    } catch {
      // frontmatter not parseable
    }
  }

  return (
    <div className="rounded-lg border border-border p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-medium">Metadata Skill</h3>
        {onImproveDescription ? (
          <Button type="button" variant="ghost" size="sm" onClick={onImproveDescription} aria-label="Perbaiki deskripsi dengan AI">
            <Sparkles className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-3">
        <Field>
          <FieldLabel htmlFor="studio-skill-name">Nama</FieldLabel>
          <Input
            id="studio-skill-name"
            aria-label="Nama skill"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="studio-skill-description">Deskripsi</FieldLabel>
          <Textarea
            id="studio-skill-description"
            aria-label="Deskripsi skill"
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
          />
          <FieldDescription>
            Nama dan deskripsi disimpan di frontmatter SKILL.md.
          </FieldDescription>
        </Field>
      </div>
    </div>
  );
}
