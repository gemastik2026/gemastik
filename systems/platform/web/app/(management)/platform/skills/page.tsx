import { requirePlatformManagementContext } from "@/lib/auth/access";
import { getSkillCollection, getSkillOwnerFilterOptions } from "@/lib/skills/queries";
import { parseResourceOwnerFilter } from "@/lib/resources/management-context";
import { SkillCollection } from "@/components/agents/skill-collection";
import { PageHeader } from "@/components/admin/page-header";
import {
  loadSkillCollectionAction,
  publishSkillAction,
  unpublishSkillAction,
  archiveSkillAction,
  restoreSkillAction,
  hardDeleteSkillAction,
  duplicateSkillCollectionAction,
} from "./actions";

export default async function PlatformSkillsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const management = await requirePlatformManagementContext();
  const raw = await searchParams;
  const ownerFilter = parseResourceOwnerFilter(raw.owner);
  const ownerFilterValue = ownerFilter.kind === "all"
    ? undefined
    : ownerFilter.kind === "platform" ? "platform" : ownerFilter.institutionId;

  const [{ skills }, ownerOptions] = await Promise.all([
    getSkillCollection({
      management,
      ownerFilter,
      cursor: null,
    }),
    getSkillOwnerFilterOptions(management),
  ]);

  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Skills Platform"
        description="Kelola package Skill milik Platform dan institusi sesuai pemilik aktualnya."
      />
      <SkillCollection
        items={skills}
        skillsBasePath="/platform/skills"
        creatorEnabled={process.env.SKILL_CREATOR_ENABLED === "true"}
        ownerFilter={ownerFilterValue}
        ownerOptions={ownerOptions.map((option) => ({ value: option.institutionId!, label: `${option.institutionName ?? option.institutionSlug} · ${option.institutionStatus === "active" ? "Aktif" : "Tidak aktif"}` }))}
        onReloadCollection={loadSkillCollectionAction}
        onPublish={publishSkillAction}
        onUnpublish={unpublishSkillAction}
        onArchive={archiveSkillAction}
        onRestore={restoreSkillAction}
        onHardDelete={hardDeleteSkillAction}
        onDuplicate={duplicateSkillCollectionAction}
      />
    </div>
  );
}
