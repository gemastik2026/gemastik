import { redirect } from "next/navigation";
import { getWorkspaceAgent } from "@/lib/agents/workspace-agent";
import { requireInstitutionAdmin } from "@/lib/auth/access";

export default async function WorkspaceAgentPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const agent = await getWorkspaceAgent(membership.institutionId);
  redirect(`/workspace/${institutionSlug}/agent/${agent.id}`);
}
