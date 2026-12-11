import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { SkillCatalogDetail } from "@/components/mcp/skill-detail";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { getMcpCatalogEntry } from "@/lib/mcp/catalog";

export default async function PlatformSkillCatalogPage({
  params,
}: {
  params: Promise<{ skillId: string }>;
}) {
  const { skillId } = await params;
  const management = await requirePlatformManagementContext();
  const detail = z.uuid().safeParse(skillId).success
    ? await getMcpCatalogEntry(management, skillId)
    : null;
  // Old editor links use local package ids that no longer exist in the MCP
  // catalogue. Send them to the catalogue instead of rendering a stale editor.
  if (!detail) redirect("/platform/skills");
  return (
    <div className="management-frame management-frame--start flex flex-col gap-4">
      <PageHeader
        title={detail.skill.name}
        description="Detail baca-saja dari hasil sinkronisasi Skill MCP."
      />
      <SkillCatalogDetail detail={detail} connectionsBasePath="/platform/mcp" />
    </div>
  );
}
