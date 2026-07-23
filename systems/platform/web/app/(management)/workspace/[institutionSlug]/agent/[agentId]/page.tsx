import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { AgentEditor } from "@/components/agents/agent-editor";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getAgentEditorData } from "@/lib/agents/service";
import { saveAgentAction, loadLatestAgentAction, duplicateSkillWithPackageAction } from "../actions";

export default async function AgentEditorPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; agentId: string }>;
}) {
  const { institutionSlug, agentId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  let data;
  try {
    data = await getAgentEditorData(membership.institutionId, agentId);
  } catch {
    notFound();
  }
  if (!data.draft) notFound();
  const agentBase = `/workspace/${institutionSlug}/agent/${agentId}`;
  return <div className="flex flex-col gap-6"><PageHeader title={data.draft.name} description="Simpan draf secara aman; konflik tidak akan menimpa perubahan orang lain." /><AgentEditor initialDraft={data.draft} sources={data.sources} tools={data.tools} agentBase={agentBase} onSave={saveAgentAction.bind(null, institutionSlug)} onReload={loadLatestAgentAction.bind(null, institutionSlug, agentId)} onDuplicateSkill={duplicateSkillWithPackageAction.bind(null, institutionSlug)} /></div>;
}
