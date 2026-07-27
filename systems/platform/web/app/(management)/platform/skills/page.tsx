import { requirePlatformAdmin } from "@/lib/auth/access";
import { platformScope } from "@/lib/resources/scope";
import { getSkillCollection } from "@/lib/skills/queries";
import { SkillCollection } from "@/components/agents/skill-collection";
import { PageHeader } from "@/components/admin/page-header";
import {
  loadSkillCollectionAction,
  publishSkillAction,
  unpublishSkillAction,
  archiveSkillAction,
  restoreSkillAction,
  hardDeleteSkillAction,
  duplicateSkillAction,
} from "./actions";

export default async function PlatformSkillsPage() {
  await requirePlatformAdmin();

  const { skills } = await getSkillCollection(platformScope());

  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Skills Platform"
        description="Kelola package Skill milik platform yang tersedia untuk seluruh instansi."
      />
      <SkillCollection
        items={skills}
        skillsBasePath="/platform/skills"
        onReloadCollection={loadSkillCollectionAction}
        onPublish={publishSkillAction}
        onUnpublish={unpublishSkillAction}
        onArchive={archiveSkillAction}
        onRestore={restoreSkillAction}
        onHardDelete={hardDeleteSkillAction}
        onDuplicate={(skillId, lockVersion) => duplicateSkillAction(skillId, "", lockVersion)}
      />
    </div>
  );
}
