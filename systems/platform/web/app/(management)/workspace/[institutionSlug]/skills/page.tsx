import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { SkillCollection } from "@/components/agents/skill-collection";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { getAgentSkillCollection } from "@/lib/agents/service";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { loadSkillCollectionAction, publishSkillAction, unpublishSkillAction, archiveSkillAction, restoreSkillAction, hardDeleteSkillAction, duplicateSkillAction } from "./actions";

export default async function WorkspaceSkillsPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  let data;
  try {
    data = await getAgentSkillCollection(management, GLOBAL_AGENT_ID);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && (error as { code: string }).code === "PGRST116") {
      notFound();
    }
    throw error;
  }
  const skillsBasePath = `/workspace/${institutionSlug}/skills`;
  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Skills"
        description="Kelola koleksi Skill untuk instansi Anda. Setiap Skill disimpan dalam folder terpisah dan menggunakan file SKILL.md sebagai panduan utama untuk menentukan fungsi serta cara penggunaannya."
      />
      <SkillCollection
        items={data.skills}
        skillsBasePath={skillsBasePath}
        creatorEnabled={process.env.SKILL_CREATOR_ENABLED === "true"}
        onReloadCollection={loadSkillCollectionAction.bind(null, institutionSlug)}
        onPublish={publishSkillAction.bind(null, institutionSlug)}
        onUnpublish={unpublishSkillAction.bind(null, institutionSlug)}
        onArchive={archiveSkillAction.bind(null, institutionSlug)}
        onRestore={restoreSkillAction.bind(null, institutionSlug)}
        onHardDelete={hardDeleteSkillAction.bind(null, institutionSlug)}
        onDuplicate={duplicateSkillAction.bind(null, institutionSlug)}
      />
    </div>
  );
}
