import { requirePlatformManagementContext } from "@/lib/auth/access";
import { getSkillCollection, getSkillOwnerFilterOptions } from "@/lib/skills/queries";
import { parseResourceOwnerFilter } from "@/lib/resources/management-context";
import { PLATFORM_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";
import { readSearchParam } from "@/lib/management/query";
import { SkillCollection } from "@/components/agents/skill-collection";
import { PageHeader } from "@/components/admin/page-header";
import type { SkillCollectionFilter } from "@/lib/skills/types";
import {
  loadSkillCollectionAction,
  publishSkillAction,
  unpublishSkillAction,
  archiveSkillAction,
  restoreSkillAction,
  hardDeleteSkillAction,
  duplicateSkillCollectionAction,
} from "./actions";

const skillStatuses = new Set<SkillCollectionFilter>([
  "all",
  "published",
  "unpublished",
  "archived",
]);

function parseSkillStatus(value: string | string[] | undefined): SkillCollectionFilter {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized && skillStatuses.has(normalized as SkillCollectionFilter)
    ? (normalized as SkillCollectionFilter)
    : "all";
}

export default async function PlatformSkillsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const management = await requirePlatformManagementContext();
  const raw = await searchParams;
  const ownerFilter = parseResourceOwnerFilter(raw.owner);
  const ownerFilterValue =
    ownerFilter.kind === "all"
      ? undefined
      : ownerFilter.kind === "platform"
        ? "platform"
        : ownerFilter.institutionId;
  const search = readSearchParam(raw.search)?.slice(0, 120);
  const status = parseSkillStatus(raw.status);
  const page = parsePageParam(raw.page);

  const [collection, ownerOptions] = await Promise.all([
    getSkillCollection({
      management,
      ownerFilter,
      search,
      status,
      cursor: null,
      page,
      pageSize: PLATFORM_PAGE_SIZE,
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
        items={collection.skills}
        skillsBasePath="/platform/skills"
        pathname="/platform/skills"
        ownerFilter={ownerFilterValue}
        ownerOptions={ownerOptions.flatMap((option) =>
          option.institutionId === null
            ? []
            : [
                {
                  value: option.institutionId,
                  label: `${String(option.institutionName ?? option.institutionSlug)} · ${option.institutionStatus === "active" ? "Aktif" : "Tidak aktif"}`,
                },
              ],
        )}
        searchValue={search}
        statusValue={status}
        pagination={collection}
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
