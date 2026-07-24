import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ConfigurationWizard } from "@/components/web-scraping/configuration-wizard";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { createConfigurationAction } from "../actions";

export default async function NewConfigurationPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);
  const agents: { id: string; name: string }[] = [];

  async function handleSubmit(input: Parameters<typeof createConfigurationAction>[1]): Promise<{ ok: true }> {
    "use server";
    await createConfigurationAction(institutionSlug, input);
    return { ok: true as const };
  }

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="configurations" />
    <ConfigurationWizard agents={agents} onSubmit={handleSubmit} />
  </div>;
}
