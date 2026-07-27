import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { SkillCollection } from "@/components/agents/skill-collection";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getAgentSkillCollection } from "@/lib/agents/service";
import { loadSkillCollectionAction, publishSkillAction, unpublishSkillAction, archiveSkillAction, restoreSkillAction, hardDeleteSkillAction, duplicateSkillAction } from "../actions";

export default async function AgentEditorPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  let data;
  try {
    data = await getAgentSkillCollection(membership.institutionId, agentId);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code: string }).code === "PGRST116") {
      notFound();
    }
    throw error;
  }
  const skillsBasePath = `/workspace/${institutionSlug}/agent/${agentId}/skills`;
  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Skills"
        description="Kelola package Skill flat milik instansi. Setiap folder Skill berdiri sendiri dan berakar pada SKILL.md."
      />
      <SkillCollection
        items={data.skills}
        skillsBasePath={skillsBasePath}
        onReloadCollection={loadSkillCollectionAction.bind(null, institutionSlug, agentId)}
        onPublish={publishSkillAction.bind(null, institutionSlug, agentId)}
        onUnpublish={unpublishSkillAction.bind(null, institutionSlug, agentId)}
        onArchive={archiveSkillAction.bind(null, institutionSlug, agentId)}
        onRestore={restoreSkillAction.bind(null, institutionSlug, agentId)}
        onHardDelete={hardDeleteSkillAction.bind(null, institutionSlug, agentId)}
        onDuplicate={duplicateSkillAction.bind(null, institutionSlug, agentId)}
      />
    </div>
  );
}
