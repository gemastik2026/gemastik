import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { AgentEditor } from "@/components/agents/agent-editor";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createInitialAgentDraft } from "@/lib/agents/service";
import { getAgentSkillCollection } from "@/lib/agents/service";
import { saveAgentAction, loadLatestAgentAction, loadSkillCollectionAction, publishSkillAction, unpublishSkillAction, archiveSkillAction, restoreSkillAction, hardDeleteSkillAction, duplicateSkillAction } from "../actions";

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
  const agentBase = `/workspace/${institutionSlug}/agent/${agentId}`;
  const initialDraft = createInitialAgentDraft(data.agent);
  return <div className="flex flex-col gap-6"><PageHeader title={data.agent.name} description="Simpan draf secara aman; konflik tidak akan menimpa perubahan orang lain." /><AgentEditor initialDraft={initialDraft} agent={data.agent} skills={data.skills} agentBase={agentBase} onSave={saveAgentAction.bind(null, institutionSlug)} onReload={loadLatestAgentAction.bind(null, institutionSlug, agentId)} onReloadCollection={loadSkillCollectionAction.bind(null, institutionSlug, agentId)} onPublish={publishSkillAction.bind(null, institutionSlug, agentId)} onUnpublish={unpublishSkillAction.bind(null, institutionSlug, agentId)} onArchive={archiveSkillAction.bind(null, institutionSlug, agentId)} onRestore={restoreSkillAction.bind(null, institutionSlug, agentId)} onHardDelete={hardDeleteSkillAction.bind(null, institutionSlug, agentId)} onDuplicate={duplicateSkillAction.bind(null, institutionSlug, agentId)} /></div>;
}
