import { notFound } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createManualSkillMarkdown, normalizeSkillName } from "@/lib/skills/skill-md";
import { sha256 } from "@/lib/skills/checksum";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { inspectSkillUploadAction } from "../actions";
import type { SkillEditorState } from "@/lib/skills/types";

export default async function NewSkillPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);

  const repository = createSupabaseSkillRepository();
  const agentContext = await repository.loadAgentContext({
    institutionId: membership.institutionId,
    agentId,
    skillId: null,
  });
  if (!agentContext) notFound();

  const searchParamsResolved = await searchParams;
  const source = searchParamsResolved.mode === "manual" ? "manual" : "manual";

  const skillText = createManualSkillMarkdown("skill-baru");
  const encoder = new TextEncoder();
  const bytes = encoder.encode(skillText);

  const initialState: SkillEditorState = {
    mode: "create",
    source,
    agentId,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: agentContext.lockVersion,
    activePath: "SKILL.md",
    files: [{
      id: crypto.randomUUID(),
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text: skillText,
      stagedFileToken: null,
    }],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };

  return (
      <SkillStudio
        initialState={initialState}
        onSave={async () => ({ status: "success", message: "", data: { lockVersion: initialState.expectedLockVersion } })}
        onReload={async () => initialState}
        onInspect={inspectSkillUploadAction.bind(null, institutionSlug)}
        basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
      />
  );
}
