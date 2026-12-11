import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { McpTabs } from "@/components/mcp/mcp-tabs";
import { SkillCatalogDetail } from "@/components/mcp/skill-detail";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { getMcpCatalogEntry } from "@/lib/mcp/catalog";

export default async function WorkspaceSkillCatalogPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; skillId: string }>;
}) {
  const { institutionSlug, skillId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  const detail = z.uuid().safeParse(skillId).success
    ? await getMcpCatalogEntry(management, skillId)
    : null;
  if (!detail) redirect(`/workspace/${institutionSlug}/skills`);
  return (
    <div className="management-frame management-frame--start flex flex-col gap-4">
      <PageHeader
        title={detail.skill.name}
        description="Detail baca-saja dari hasil sinkronisasi Skill MCP."
      />
      <McpTabs institutionSlug={institutionSlug} />
      <SkillCatalogDetail
        detail={detail}
        connectionsBasePath={`/workspace/${institutionSlug}/mcp`}
      />
    </div>
  );
}
